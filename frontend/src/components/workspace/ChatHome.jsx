import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import axios from 'axios'
import {
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  FileText,
  MessageSquare,
  PanelLeft,
  PanelLeftClose,
  Paperclip,
  Pause,
  Plus,
  Sparkles,
  Square,
  Video,
} from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { API_BASE_URL } from '../../config'
import { needsChunkedUpload, uploadVideoInParts } from '../../lib/chunkedUpload.js'
import { needsDirectUpload, uploadVideoDirect } from '../../lib/directUpload.js'
import { takePending } from '../../lib/pendingUpload.js'
import AppSidebar from '../common/AppSidebar.jsx'
import AccountDialog from '../common/AccountDialog.jsx'
import DocxViewer from '../common/DocxViewer.jsx'
import { citationComponents } from '../common/AnswerCitations.jsx'
import useAuth from '../../hooks/useAuth.js'
import { displayNameOf } from '../../lib/supabaseClient.js'
import { protectCurrency } from '../../lib/markdownText.js'
import { PREF_KEYS, readFlag, readNumber, writePref } from '../../lib/preferences.js'
import useLibrary from '../../hooks/useLibrary.js'
import '../../styles/workspaces.css'
import '../../styles/documentsReference.css'

/* One page, one shape, from the first question to the last answer.

   There is no separate analysis page any more: the file you bring, the pages it
   becomes and the conversation about it all live here. The middle of the window
   changes -- a document on the left of the thread, a recording in the same place
   -- but nothing navigates, the sidebar never reloads, and the composer is
   always the same composer. Switching from one chat to another is a click in
   the list, not a page load.

   The file decides what it becomes: PDF/PPTX/DOCX is read as pages, anything
   with sound or pictures is transcribed as audio and frames. */

const DOCUMENT_SUFFIXES = ['.pdf', '.pptx', '.ppt', '.docx', '.doc', '.txt']
const AUDIOVISUAL_SUFFIXES = [
  '.mp4', '.mkv', '.mov', '.webm', '.avi', '.m4v',
  '.mp3', '.m4a', '.wav', '.aac', '.ogg', '.flac', '.opus',
]
const MAX_DOCUMENT_BYTES = 40 * 1024 * 1024
const POLL_MS = 2000

function suffixOf(name) {
  const dot = String(name || '').lastIndexOf('.')
  return dot === -1 ? '' : name.slice(dot).toLowerCase()
}

function kindOf(name) {
  const suffix = suffixOf(name)
  if (DOCUMENT_SUFFIXES.includes(suffix)) return 'document'
  if (AUDIOVISUAL_SUFFIXES.includes(suffix)) return 'video'
  return null
}

const YOUTUBE_RE =
  /(?:https?:\/\/)?(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?[^\s]*|shorts\/[^\s]*|live\/[^\s]*)|youtu\.be\/[^\s]+)/i

function youtubeLinkIn(text) {
  const match = String(text || '').match(YOUTUBE_RE)
  if (!match) return null
  const link = match[0]
  return link.startsWith('http') ? link : `https://${link}`
}

/* The stage the job reports is a machine word ("downloading_audio"); this is
   what the reader is told instead. */
const STAGE_LABELS = {
  queued: 'Queued',
  uploading: 'Uploading',
  parsing: 'Reading the document',
  reading_figures: 'Reading the figures',
  embedding: 'Indexing the pages',
  embedding_text: 'Indexing',
  finalizing: 'Finishing',
  completed: 'Ready',
  reading_metadata: 'Reading metadata',
  downloading: 'Downloading',
  downloading_video: 'Downloading video',
  downloading_audio: 'Downloading audio',
  muxing: 'Muxing the streams',
  extracting_audio: 'Extracting audio',
  processing_audio_and_frames: 'Reading audio and frames',
  transcribing: 'Transcribing',
  transcribing_audio: 'Transcribing the audio',
  importing: 'Importing from YouTube',
}

function stageLabel(stage) {
  if (!stage) return 'Thinking'
  const key = String(stage).trim().toLowerCase()
  if (STAGE_LABELS[key]) return STAGE_LABELS[key]
  const words = key.replace(/_/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function elapsedLabel(seconds) {
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return `${minutes}m ${String(rest).padStart(2, '0')}s`
}

function prettyBytes(bytes) {
  if (!bytes) return '0 MB'
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

const REMARK_PLUGINS = [remarkGfm, remarkMath]
const REHYPE_PLUGINS = [rehypeKatex]

/* The empty page greets like a person would: it types the one sentence it has
   to say, lets it sit for a moment, deletes it letter by letter as if hitting
   backspace, and types it again. Only on an empty chat. */
const GREETING = 'Hi. How can I help?'
const GREETING_MS = 42
const GREETING_ERASE_MS = 22
const GREETING_HOLD_MS = 5000
const GREETING_REST_MS = 260

function turnsFromChat(chat) {
  return (chat?.messages || []).map((message, index) => ({
    id: `${message.role}-${index}-${message.at || index}`,
    role: message.role === 'user' ? 'user' : 'assistant',
    text: message.content || '',
  }))
}

export default function ChatHome() {
  const library = useLibrary()
  const auth = useAuth()
  const readerName = displayNameOf(auth.session)
  // Which panel of the account is open, if any. The sidebar owns the menu; the
  // panels are this page's, because the preferences in them are this page's.
  const [accountPanel, setAccountPanel] = useState(null)
  const account = auth.session
    ? {
        name: readerName || 'Account',
        email: auth.session.user?.email || '',
        initials: (readerName || auth.session.user?.email || '?').trim().slice(0, 2),
        onSignOut: auth.signOut,
        onAction: (key) => setAccountPanel(key),
      }
    : null

  const [matter, setMatter] = useState(null)
  const [messages, setMessages] = useState([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [status, setStatus] = useState('')
  const [dragging, setDragging] = useState(false)
  // How much of the window the analysis gets. Remembered, because a reader who
  // widens the pages once means it for every document after that.
  const [split, setSplit] = useState(() => readNumber(PREF_KEYS.split, 50, 25, 80))
  // Whether the document pane is showing at all. A reader comparing two answers
  // wants the width for the words, and the pane comes back where they left it.
  const [paneOpen, setPaneOpen] = useState(() => readFlag(PREF_KEYS.pane, true))
  // Whether a time in an answer moves the player. On by default: a timestamp
  // that does nothing is a number, and a timestamp that seeks is a citation.
  const [seekOnClick, setSeekOnClick] = useState(() => readFlag(PREF_KEYS.seek, true))
  const [resizing, setResizing] = useState(false)
  // How long the reader has been waiting. A percentage said how much of some
  // unknown total was done; a clock says the one thing they can act on.
  const [elapsed, setElapsed] = useState(0)
  // The conversation that has no file behind it, if that is what is open.
  const [conversationId, setConversationId] = useState(null)
  // True from the moment an answer starts arriving until the last character has
  // been written out, which is later than the request finishing.
  const [typing, setTyping] = useState(false)
  // What the pill under the composer offers next: the chapter after the one
  // just read, or exercises once the document has no more.
  const [nextChapter, setNextChapter] = useState(null)
  const [atEnd, setAtEnd] = useState(false)
  // What the empty page has managed to say so far, and what it is doing with it.
  const [greeting, setGreeting] = useState('')
  const [greetingPhase, setGreetingPhase] = useState('typing')
  const [collapsed, setCollapsed] = useState(false)
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(1)

  const fileRef = useRef(null)
  const startedRef = useRef(0)
  // The request that is in flight, so the stop button can end it.
  const abortRef = useRef(null)
  const jobRejectRef = useRef(null)
  const typeRef = useRef(null)
  const pollRef = useRef(null)
  const threadRef = useRef(null)
  const splitRef = useRef(null)
  const chatRef = useRef(null)
  // The player a cited moment seeks. Held here rather than in the analysis pane
  // because the citation is clicked in the thread, on the other side of the seam.
  const videoRef = useRef(null)
  /* The thread belongs to the conversation, not to the window. An answer that
     is still being written when the reader clicks another chat has to be found
     again, mid-sentence, when they come back to it. */
  const threadsRef = useRef(new Map())
  const threadKeyRef = useRef('draft')
  // The conversation the page is in, kept as a ref as well as state. State is a
  // render behind: a link that turns into a recording, or a file that arrives
  // while the question is still being sent, called ensureConversation again with
  // the old (null) value and got a second, empty chat. The file landed in that
  // one, the reader kept looking at the first, and the sidebar grew a chat they
  // never opened.
  const conversationRef = useRef(null)
  const creatingRef = useRef(null)
  // Whether the thread follows the end of the answer while it is being written.
  // True until the reader scrolls up, and true again when they scroll back down.
  const pinnedRef = useRef(true)

  const commit = useCallback((updater) => {
    const key = threadKeyRef.current
    const list = threadsRef.current.get(key) || []
    const next = typeof updater === 'function' ? updater(list) : updater
    threadsRef.current.set(key, next)
    setMessages(next)
  }, [])

  /* A cited moment, in the player. Setting currentTime is the jump; starting
     playback is what makes it feel like a jump rather than a rewind of a paused
     picture, and a browser that refuses to start it (no one has pressed play
     yet) is not an error the reader needs to see. */
  const seekTo = useCallback((seconds) => {
    const player = videoRef.current
    if (!player) return
    player.currentTime = Math.max(0, Number(seconds) || 0)
    const started = player.play?.()
    if (started?.catch) started.catch(() => {})
    player.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
  }, [])

  /* Which thread the window is showing. A stored one wins: it may be an answer
     the server does not have yet, because it is still arriving. */
  const showThread = useCallback((key, seed) => {
    threadKeyRef.current = key
    // A thread opens at its end: the reader arrives to read the last thing said,
    // not wherever the previous conversation happened to be scrolled.
    pinnedRef.current = true
    const stored = threadsRef.current.get(key)
    if (stored) {
      setMessages(stored)
      return stored
    }
    const fresh = seed || []
    threadsRef.current.set(key, fresh)
    setMessages(fresh)
    return fresh
  }, [])

  useEffect(() => () => {
    if (pollRef.current) window.clearInterval(pollRef.current)
  }, [])

  useEffect(() => {
    if (!busy && !typing) return undefined
    setElapsed(0)
    const timer = window.setInterval(() => {
      setElapsed(Math.max(0, Math.floor((Date.now() - startedRef.current) / 1000)))
    }, 250)
    return () => window.clearInterval(timer)
  }, [busy, typing])

  useEffect(() => {
    const node = threadRef.current
    if (node && pinnedRef.current) node.scrollTop = node.scrollHeight
  }, [messages, busy])

  /* Reading beats following. An answer is written faster than anyone reads it, so
     the thread follows the end only while the reader is at the end: scrolling up
     during a streaming answer holds the line where it is instead of yanking it
     back down on the next token, and scrolling back to the bottom picks the
     stream up again. */
  const followEnd = useCallback(() => {
    const node = threadRef.current
    if (!node) return
    const fromBottom = node.scrollHeight - node.scrollTop - node.clientHeight
    pinnedRef.current = fromBottom < 72
  }, [])

  /* The greeting types itself out on an empty chat, sits for five seconds, is
     erased backwards letter by letter, and starts again. One character changes
     at a time in both directions, so the movement reads as someone writing. */
  useEffect(() => {
    if (messages.length || matter || busy) return undefined
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
    if (reduced) {
      setGreeting(GREETING)
      setGreetingPhase('hold')
      return undefined
    }

    let cancelled = false
    let timer = 0
    const wait = (ms) =>
      new Promise((resolve) => {
        timer = window.setTimeout(resolve, ms)
      })

    const run = async () => {
      while (!cancelled) {
        setGreetingPhase('typing')
        for (let shown = 1; shown <= GREETING.length && !cancelled; shown += 1) {
          setGreeting(GREETING.slice(0, shown))
          await wait(GREETING_MS)
        }
        if (cancelled) return
        setGreetingPhase('hold')
        await wait(GREETING_HOLD_MS)
        if (cancelled) return
        setGreetingPhase('erasing')
        for (let shown = GREETING.length - 1; shown >= 0 && !cancelled; shown -= 1) {
          setGreeting(GREETING.slice(0, shown))
          await wait(GREETING_ERASE_MS)
        }
        if (cancelled) return
        await wait(GREETING_REST_MS)
      }
    }
    run()

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [messages.length, matter, busy])

  const say = useCallback((role, text) => {
    commit((list) => [
      ...list,
      { id: `${role}-${list.length}-${Date.now()}`, role, text },
    ])
  }, [commit])

  /* Answers arrive faster than anyone wants to read them. This drains the
     incoming text on requestAnimationFrame -- one batch per frame, so the paint
     is tied to the display instead of to a timer -- and the batch grows with
     what is still queued. A short answer types like a person; a long one does
     not crawl, and neither one jumps. */
  const beginStream = useCallback(() => {
    const id = `assistant-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    // The thread this answer belongs to, captured now: the reader may switch
    // chat before the last character is written.
    const key = threadKeyRef.current
    commit((list) => [...list, { id, role: 'assistant', text: '', streaming: true }])
    const state = {
      id,
      key,
      shown: '',
      pending: '',
      carry: 0,
      last: performance.now(),
      raf: 0,
      done: false,
      resolve: null,
    }
    const finished = new Promise((resolve) => {
      state.resolve = resolve
    })

    /* Painting goes to the stored thread first, and only reaches the screen
       when that thread is the one on it. */
    const patch = (fields) => {
      const thread = (threadsRef.current.get(key) || []).map((message) =>
        message.id === id ? { ...message, ...fields } : message,
      )
      threadsRef.current.set(key, thread)
      if (threadKeyRef.current === key) setMessages(thread)
    }

    const pump = () => {
      const now = performance.now()
      // A tab that slept should not dump half an answer in one frame.
      const dt = Math.min(0.05, (now - state.last) / 1000)
      state.last = now

      if (state.pending) {
        const speed = Math.max(26, Math.min(220, 70 + state.pending.length * 2.2))
        state.carry += dt * speed
        const take = Math.floor(state.carry)
        if (take > 0) {
          state.shown += state.pending.slice(0, take)
          state.pending = state.pending.slice(take)
          state.carry -= take
          patch({ text: state.shown })
        }
      } else if (state.done) {
        patch({ streaming: false })
        state.resolve?.()
        return
      }
      state.raf = requestAnimationFrame(pump)
    }
    state.raf = requestAnimationFrame(pump)

    typeRef.current = {
      push(chunk) {
        if (chunk) state.pending += chunk
      },
      finish() {
        state.done = true
      },
      /* Halt where the eye is: whatever had not been typed yet is thrown away,
         so pressing stop does not start a race between the button and the
         typewriter that is already holding a paragraph. */
      stop() {
        state.pending = ''
        state.done = true
      },
      /* The finished answer, whole. A video summary comes back streamed and then
         arrives again with the record's code blocks placed inside it, so the last
         frame is not the streamed text plus a tail: it replaces it. Setting it in
         one go is honest -- the text was already on screen, this is the same
         answer with the code where it belongs. */
      replace(text) {
        if (typeof text !== 'string') return
        state.pending = ''
        state.shown = text
        patch({ text })
      },
      finished,
    }
    return typeRef.current
  }, [commit])

  /* The document answers are already streamed token by token; this reads that
     stream and hands each delta to the typewriter, so the two smooth each other
     out instead of one fighting the other. */
  const readStream = useCallback(async (path, body, onDelta, signal) => {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
    if (!response.ok || !response.body) {
      let detail = `HTTP ${response.status}`
      try {
        const data = await response.json()
        detail = data.detail || detail
      } catch {
        /* the status is the message */
      }
      throw new Error(detail)
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let finalPayload = null

    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let split = buffer.indexOf('\n\n')
      while (split !== -1) {
        const frame = buffer.slice(0, split)
        buffer = buffer.slice(split + 2)
        split = buffer.indexOf('\n\n')

        let event = 'message'
        let data = ''
        frame.split('\n').forEach((line) => {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) data += line.slice(5).trim()
        })
        if (!data) continue

        let payload = null
        try {
          payload = JSON.parse(data)
        } catch {
          continue
        }
        if (event === 'delta') onDelta(payload.text || '')
        else if (event === 'final') finalPayload = payload
        else if (event === 'error') throw new Error(payload.message || 'The answer failed.')
      }
    }
    return finalPayload
  }, [])

  /* A conversation remembers the file it is about. Opening it again must put
     that file back beside the thread: an answer about a PDF with the PDF gone
     is a claim the reader cannot check. */
  const showMatterFor = useCallback(async (chat) => {
    if (!chat) {
      setMatter(null)
      return
    }
    try {
      if (chat.document_id) {
        const { data } = await axios.get(`${API_BASE_URL}/api/document/${chat.document_id}`, {
          timeout: 30000,
        })
        setMatter({ kind: 'document', id: chat.document_id, document: data })
        return
      }
      if (chat.video_id) {
        const { data } = await axios.get(`${API_BASE_URL}/api/videos`, { timeout: 30000 })
        const found = (data.videos || []).find((item) => item.video_id === chat.video_id)
        if (found) {
          setMatter({ kind: 'video', id: chat.video_id, video: found })
          return
        }
        // The recording left the library (retention, or a failed stream): the chat
        // is still the chat, so show it as missing rather than as empty.
        setMatter({ kind: 'video', id: chat.video_id, missing: true })
        return
      }
      setMatter(null)
    } catch (error) {
      const status = error?.response?.status
      console.error('[Chat] could not reopen the file of this chat', error)
      // 410 is a file deleted after the retention window, 404 is one whose
      // metadata is already gone. Neither means the conversation is gone: the
      // reader keeps their history, and the pane says why the pages are missing
      // instead of the page pretending nothing was ever uploaded.
      if ((status === 404 || status === 410) && chat.document_id) {
        setMatter({ kind: 'document', id: chat.document_id, missing: true })
      } else if ((status === 404 || status === 410) && chat.video_id) {
        setMatter({ kind: 'video', id: chat.video_id, missing: true })
      } else {
        setMatter(null)
      }
    }
  }, [])

  const openConversation = useCallback(async (chatId) => {
    try {
      const { data } = await axios.get(`${API_BASE_URL}/api/conversations/${chatId}`, {
        timeout: 30000,
      })
      chatRef.current = null
      conversationRef.current = data.chat_id
      setConversationId(data.chat_id)
      // The file first, so the pane and the thread arrive together.
      await showMatterFor(data)
      setNextChapter(null)
      setAtEnd(false)
      // A thread already in memory may still be receiving an answer that the
      // server has not stored yet: it wins over what the server sends back.
      showThread(data.chat_id, turnsFromChat(data))
      setPage(1)
    } catch (error) {
      const gone = error?.response?.status === 404
      if (gone) {
        // A cached row for a conversation the server no longer has: refresh so
        // the list stops offering it, and open a fresh thread rather than
        // leaving the previous chat on screen.
        setMatter(null)
        conversationRef.current = null
        setConversationId(null)
        showThread('draft', [])
        await library.refresh()
        say('assistant', 'That conversation is no longer here — I have started a new one.')
        return
      }
      say('assistant', `I could not open that conversation: ${error?.message}`)
    }
  }, [library, say, showMatterFor, showThread])

  /* What is already on screen -- the sentence that was typed, the file that was
     dropped -- belongs to the conversation that has just been created, not to
     the empty page it was written on. */
  const bindThread = useCallback((chatId) => {
    if (!chatId || threadKeyRef.current === chatId) return
    if (threadKeyRef.current === 'draft' && threadsRef.current.has('draft')) {
      threadsRef.current.set(chatId, threadsRef.current.get('draft'))
      // The draft is spent: its turns now belong to this conversation. Leaving
      // the entry behind meant the next "New analysis" reopened them.
      threadsRef.current.delete('draft')
    }
    threadKeyRef.current = chatId
  }, [])

  /* An upload happens inside a conversation: the one that is open, or a new
     one. It never opens a second chat -- the file is bound to the conversation
     that is already there.

     One creation, not one per caller: whoever asks while a creation is in flight
     waits for that same conversation instead of starting another. */
  const ensureConversation = useCallback(async (force = false) => {
    if (!force) {
      if (conversationRef.current) return conversationRef.current
      if (creatingRef.current) return creatingRef.current
    }
    const create = (async () => {
      const { data } = await axios.post(`${API_BASE_URL}/api/conversations`, {}, { timeout: 30000 })
      const created = data.chat_id
      if (force) {
        // The chat that was open is not in the store any more. What is on screen
        // moves to the new id intact: the reader keeps their thread.
        threadsRef.current.set(created, threadsRef.current.get(threadKeyRef.current) || [])
        threadKeyRef.current = created
      } else {
        bindThread(created)
      }
      conversationRef.current = created
      setConversationId(created)
      return created
    })()
    if (!force) creatingRef.current = create
    try {
      return await create
    } finally {
      if (creatingRef.current === create) creatingRef.current = null
    }
  }, [bindThread])

  const pinConversation = useCallback(async (chatId, pinned) => {
    try {
      await axios.patch(
        `${API_BASE_URL}/api/conversations/${chatId}`,
        { pinned },
        { timeout: 20000 },
      )
      await library.refresh()
    } catch (error) {
      console.error('[Chat] pin failed', error)
    }
  }, [library])

  /* The conversation takes the name of what it is about: the first pages of a
     document, the first lines of a transcript. The backend skips this if the
     reader has named the chat themselves. */
  const nameFromMaterial = useCallback(async (chatId, material) => {
    if (!chatId) return
    try {
      await axios.post(
        `${API_BASE_URL}/api/conversations/${chatId}/auto-title`,
        material,
        { timeout: 60000 },
      )
      await library.refresh()
    } catch (error) {
      console.error('[Chat] could not name the chat after its file', error)
    }
  }, [library])

  const renameConversation = useCallback(async (chatId, title) => {
    try {
      await axios.patch(`${API_BASE_URL}/api/conversations/${chatId}`, { title }, { timeout: 20000 })
      await library.refresh()
    } catch (error) {
      console.error('[Chat] rename failed', error)
    }
  }, [library])

  const deleteConversation = useCallback(async (chatId) => {
    try {
      await axios.delete(`${API_BASE_URL}/api/conversations/${chatId}`, { timeout: 20000 })
      threadsRef.current.delete(chatId)
      if ((conversationRef.current || conversationId) === chatId) {
        conversationRef.current = null
        setConversationId(null)
        setMatter(null)
        showThread('draft', [])
      }
      await library.refresh()
    } catch (error) {
      console.error('[Chat] delete failed', error)
    }
  }, [conversationId, library, showThread])

  const reset = useCallback(() => {
    setMatter(null)
    conversationRef.current = null
    creatingRef.current = null
    setConversationId(null)
    // New analysis means an empty thread. The 'draft' entry is a cache like any
    // other, and it held the turns of the chat that was just bound to a real id:
    // showThread would have found them and opened the previous conversation's
    // messages (the file you uploaded, the answer under it) under a new chat.
    threadsRef.current.delete('draft')
    showThread('draft', [])
    setNextChapter(null)
    setAtEnd(false)
    setPage(1)
    chatRef.current = null
    setDraft('')
    if (fileRef.current) fileRef.current.value = ''
  }, [showThread])

  const openDocument = useCallback(async (docId, options = {}) => {
    setBusy(true)
    setStatus('opening')
    try {
      const [docResponse, chatsResponse] = await Promise.all([
        axios.get(`${API_BASE_URL}/api/document/${docId}`, { timeout: 30000 }),
        axios.get(`${API_BASE_URL}/api/document/${docId}/chats`, { timeout: 30000 }),
      ])
      const latest = (chatsResponse.data?.chats || [])[0]
      let turns = []
      chatRef.current = null
      if (latest) {
        const { data } = await axios.get(
          `${API_BASE_URL}/api/document/${docId}/chats/${latest.id}`,
          { timeout: 30000 },
        )
        chatRef.current = latest.id
        turns = turnsFromChat(data)
      }
      setMatter({ kind: 'document', id: docId, document: docResponse.data })
      // A different document is a different walkthrough: the pill starts again
      // from its first chapter.
      setNextChapter(null)
      setAtEnd(false)
      // The conversation is the unit. A file that arrives inside a chat joins
      // that chat: the sentence before it stays where it was, and the thread is
      // not swapped for the document's own (usually empty) one. Only a fresh
      // visit loads what was stored.
      const current = conversationRef.current || conversationId
      if (!options.keepThread) showThread(current || docId, turns)
      else if (!threadsRef.current.has(threadKeyRef.current)) showThread(current || docId)
      setPage(1)
    } catch (error) {
      say('assistant', `I could not open that document: ${error?.response?.data?.detail || error.message}`)
    } finally {
      setBusy(false)
      setStatus('')
    }
  }, [conversationId, say, showThread])

  const openVideo = useCallback(async (videoId, options = {}) => {
    try {
      const { data } = await axios.get(`${API_BASE_URL}/api/videos`, { timeout: 30000 })
      const found = (data.videos || []).find((item) => item.video_id === videoId)
      if (!found) {
        say('assistant', 'That recording is not in your library any more.')
        return
      }
      setMatter({ kind: 'video', id: videoId, video: found })
      // Same rule as a document: the recording joins the chat it was dropped
      // into, it does not replace it.
      const current = conversationRef.current || conversationId
      if (!options.keepThread) showThread(current || videoId, [])
      else if (!threadsRef.current.has(threadKeyRef.current)) showThread(current || videoId)
      setPage(1)
    } catch (error) {
      say('assistant', `I could not open that recording: ${error?.response?.data?.detail || error.message}`)
    }
  }, [conversationId, say, showThread])

  // A ?doc= or ?video= in the address is read once, on arrival: it opens that
  // chat in this same page. After that the address is left alone.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const docId = params.get('doc')
    const videoId = params.get('video')
    if (docId) openDocument(docId)
    else if (videoId) openVideo(videoId)
  }, [openDocument, openVideo])

  const waitForJob = useCallback(
    (jobId) =>
      new Promise((resolve, reject) => {
        // Kept so Pause can end the wait: the interval only settled on completed
        // or failed, so a run the reader stopped went on saying "Thinking".
        jobRejectRef.current = (reason) => {
          if (pollRef.current) {
            window.clearInterval(pollRef.current)
            pollRef.current = null
          }
          reject(reason || new Error('cancelled'))
        }
        pollRef.current = window.setInterval(async () => {
          try {
            const { data } = await axios.get(`${API_BASE_URL}/upload-status/${jobId}`, {
              timeout: 20000,
            })
            if (data.progress) setProgress(Math.max(15, Math.min(99, data.progress)))
            if (data.stage) setStatus(String(data.stage).replace(/_/g, ' '))
            if (data.status === 'completed') {
              window.clearInterval(pollRef.current)
              pollRef.current = null
              jobRejectRef.current = null
              resolve(data)
            } else if (data.status === 'failed') {
              window.clearInterval(pollRef.current)
              pollRef.current = null
              jobRejectRef.current = null
              reject(new Error(data.error || 'Processing failed.'))
            }
          } catch (pollError) {
            console.error('[Chat] status poll failed', pollError)
          }
        }, POLL_MS)
      }),
    [],
  )

  const takeFile = useCallback(
    async (file) => {
      if (!file || busy) return
      const kind = kindOf(file.name)

      if (!kind) {
        say(
          'assistant',
          'That file I cannot read. Text arrives as PDF, PPTX or DOCX; sound or ' +
            `pictures as MP4, MKV, MOV, WEBM, MP3, M4A or WAV. “${file.name}” is neither.`,
        )
        return
      }
      if (kind === 'document' && file.size > MAX_DOCUMENT_BYTES) {
        say('assistant', `That document is ${prettyBytes(file.size)}; the limit is 40 MB.`)
        return
      }

      // No line about the file in the thread: the reader picked it, the pane
      // already shows it, and its name in the transcript was noise that pushed
      // the actual conversation down. What belongs in the thread is the file's
      // content, not its filename.
      let chatId = conversationRef.current || conversationId
      try {
        chatId = await ensureConversation()
      } catch (error) {
        console.error('[Chat] could not open a conversation for this upload', error)
      }
      startedRef.current = Date.now()
      setBusy(true)
      setProgress(0)
      setStatus('uploading')

      try {
        const form = new FormData()
        form.append('file_upload', file, file.name)
        const onUploadProgress = (event) => {
          if (!event.total) return
          setProgress(Math.min(12, Math.round((event.loaded / event.total) * 12)))
        }

        if (kind === 'document') {
          const { data } = await axios.post(`${API_BASE_URL}/api/upload-document`, form, {
            timeout: 300000,
            onUploadProgress,
          })
          if (data.duplicate) {
            // Keep what was said before the file arrived: the duplicate answer
            // used to replace the whole thread with one line.
            await openDocument(data.doc_id, { keepThread: true })
            say('assistant', 'That document is already open — I had it from a moment ago.')
            return
          }
          setStatus('parsing')
          await waitForJob(data.job_id)
          setProgress(100)
          if (chatId) {
            await axios.patch(
              `${API_BASE_URL}/api/conversations/${chatId}`,
              { document_id: data.doc_id },
              { timeout: 20000 },
            )
          }
          await openDocument(data.doc_id, { keepThread: true })
          await nameFromMaterial(chatId, { doc_id: data.doc_id })
          await library.refresh()
          return
        }

        // A lecture is bigger than one request should be. Best case it goes
        // straight from this browser to the bucket, four parts at a time, and
        // the server only signs URLs. If the bucket refuses the browser -- an
        // origin missing from the CORS rule, a proxy that blocks the PUT -- the
        // proxied path still carries it, more slowly but to the same place.
        let data
        if (needsDirectUpload(file)) {
          try {
            data = await uploadVideoDirect({ file, onProgress: setProgress })
          } catch (directError) {
            console.warn('[Upload] direct to R2 failed, going through the server', directError)
            setProgress(0)
            data = await uploadVideoInParts({ file, onProgress: setProgress })
          }
        } else if (needsChunkedUpload(file)) {
          data = await uploadVideoInParts({ file, onProgress: setProgress })
        } else {
          data = (
            await axios.post(`${API_BASE_URL}/uploadfile/`, form, {
              timeout: 3600000,
              onUploadProgress,
            })
          ).data
        }
        setStatus('transcribing')
        await waitForJob(data.job_id)
        setProgress(100)
        if (chatId) {
          await axios.patch(
            `${API_BASE_URL}/api/conversations/${chatId}`,
            { video_id: data.video_id },
            { timeout: 20000 },
          )
        }
        await openVideo(data.video_id, { keepThread: true })
        await nameFromMaterial(chatId, { video_id: data.video_id })
        await library.refresh()
      } catch (error) {
        const detail =
          error?.response?.data?.detail || error?.message || 'The upload did not go through.'
        say('assistant', `The upload stopped: ${detail}`)
      } finally {
        if (pollRef.current) window.clearInterval(pollRef.current)
        pollRef.current = null
        setBusy(false)
        setProgress(0)
        setStatus('')
        if (fileRef.current) fileRef.current.value = ''
      }
    },
    [busy, library, openDocument, openVideo, say, waitForJob],
  )

  // A file picked on the landing page arrives here, and the analysis starts by
  // itself: the visitor pressed attach, not attach and then submit again.
  const tookPending = useRef(false)
  useEffect(() => {
    if (tookPending.current) return
    tookPending.current = true
    const pending = takePending()
    if (pending.file) {
      // The file is read first, then the sentence that came with it is asked:
      // a question about a recording cannot be answered before it arrives.
      takeFile(pending.file).then(() => {
        if (pending.prompt) ask(pending.prompt)
      })
    } else if (pending.prompt) {
      ask(pending.prompt)
    }
  }, [takeFile])

  /* Stop: the socket is aborted, the typewriter is told there is no more to
     come, and whatever has already arrived stays on screen. */
  const stop = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    // A job in the background (a YouTube import, an upload being read) is not
    // reachable by the abort signal: it is a poll, and it has to be told.
    jobRejectRef.current?.(new Error('cancelled'))
    jobRejectRef.current = null
    typeRef.current?.stop?.()
    setBusy(false)
    setProgress(0)
    setStatus('')
  }, [])

  /* An abort is not an error: the reader asked for it. */
  function wasStopped(error) {
    return (
      error?.code === 'ERR_CANCELED' ||
      error?.name === 'CanceledError' ||
      error?.name === 'AbortError' ||
      error?.message === 'cancelled'
    )
  }

  const ask = useCallback(async (override) => {
    const requested = typeof override === 'string' ? override : draft
    const text = requested.trim()
    if (!text || busy) return
    // A message the reader sends is a message the reader wants to watch: follow
    // the answer from the start even if the last one had been scrolled up.
    pinnedRef.current = true
    say('user', text)
    if (typeof override !== 'string') setDraft('')
    startedRef.current = Date.now()
    // A new question starts from nothing: the stage and the percentage of the
    // previous upload were still on screen, so the line said "Ready (99%)" while
    // the model was actually thinking.
    setStatus('')
    setProgress(0)
    const controller = new AbortController()
    abortRef.current = controller
    setBusy(true)

    /* One conversation from the first word. If a file joins the chat later, it
       joins this one: a "hi" typed a minute earlier must not end up in a
       different chat from the PDF it was about. */
    let chatId = conversationRef.current || conversationId
    if (!chatId) {
      try {
        chatId = await ensureConversation()
        if (chatId && matter) {
          // A chat opened from a file belongs to that file: choosing it again in
          // the list has to bring the file back with it.
          const field =
            matter.kind === 'document' ? { document_id: matter.id } : { video_id: matter.id }
          axios
            .patch(`${API_BASE_URL}/api/conversations/${chatId}`, field, { timeout: 20000 })
            .catch((error) => console.error('[Chat] could not bind the file to this chat', error))
        }
      } catch (error) {
        console.error('[Chat] could not open a conversation for this message', error)
      }
    }

    const stream = beginStream()
    setTyping(true)
    let pushed = 0
    const push = (chunk) => {
      if (!chunk) return
      pushed += chunk.length
      stream.push(chunk)
    }

    try {
      const link = youtubeLinkIn(text)
      if (link) {
        // A link is not a question: it is a recording to fetch. yt-dlp does the
        // work on the server, straight into R2, and the player opens on it --
        // the same path a dropped file takes, just with someone else's copy.
        setStatus('reading metadata')
        const { data } = await axios.post(
          `${API_BASE_URL}/download-youtube/`,
          { url: link },
          { timeout: 60000 },
        )
        setStatus('importing')
        const job = await waitForJob(data.job_id)
        const imported = job?.result?.video_id
        if (imported) {
          let boundId = conversationRef.current || conversationId
          try {
            boundId = await ensureConversation()
            await axios.patch(
              `${API_BASE_URL}/api/conversations/${boundId}`,
              { video_id: imported },
              { timeout: 20000 },
            )
          } catch (attachError) {
            console.error('[Chat] could not bind the recording to this chat', attachError)
          }
          await openVideo(imported, { keepThread: true })
          // The chat is named after what was imported, exactly as a dropped file
          // names its own: the opening lines of the transcript, or the
          // recording's own title when it barely speaks. A link that turned into
          // a lecture used to leave the chat called "New conversation" forever,
          // while the same lecture dragged in as a file was named properly.
          await nameFromMaterial(boundId, { video_id: imported })
          await library.refresh()
          say('assistant', 'The recording is imported. Ask me anything about it.')
        } else {
          await library.refresh()
          say('assistant', 'The import finished but I could not find the recording. Reload and check the library.')
        }
        return
      }

      if (!matter || matter.missing) {
        // Nothing to read: the model answers the message anyway, so it can
        // respond to what was actually said instead of printing one sentence.
        // A chat whose file has left the bucket lands here too: the conversation
        // is still a conversation, and its turn belongs in it, not in a new chat.
        const history = messages.map((message) => ({
          role: message.role,
          content: message.text,
        }))
        const sendChat = (chat) =>
          axios.post(
            `${API_BASE_URL}/api/chat`,
            { question: text, history, chat_id: chat },
            { timeout: 120000, signal: controller.signal },
          )

        let data
        try {
          ;({ data } = await sendChat(chatId))
        } catch (chatError) {
          if (chatError?.response?.status !== 404) throw chatError
          // The conversation is not in the store any more (deleted, or purged
          // with the account). Left alone, this message and every one after it
          // would fail the same way, so the thread continues in a new
          // conversation: said out loud, never by teleporting the reader.
          const fresh = await ensureConversation(true)
          ;({ data } = await sendChat(fresh))
          push(
            'This conversation is no longer stored, so this answer continues in a new ' +
              'one, with what you can see here kept.\n\n',
          )
        }
        if (data.chat_id && data.chat_id !== chatId) {
          bindThread(data.chat_id)
          conversationRef.current = data.chat_id
          setConversationId(data.chat_id)
        }
        push(data.answer || '')
        library.refresh()
      } else if (matter.kind === 'document') {
        // The turn belongs to the conversation, not to a separate per-document
        // chat: that id is what carries the history of the chapters already read.
        const finalPayload = await readStream(
          '/api/document/ask/stream',
          { doc_id: matter.id, question: text, conversation_id: chatId },
          push,
          controller.signal,
        )
        // The final frame carries the tidied answer: anything the deltas did
        // not include (a repaired citation, for instance) is appended here.
        if (finalPayload?.answer && finalPayload.answer.length > pushed) {
          push(finalPayload.answer.slice(pushed))
        }
        // The document says what comes after the chapter just read, so the pill
        // stops repeating "Summarize" as if nothing had happened.
        if (finalPayload) {
          if (finalPayload.next_chapter) {
            setNextChapter(finalPayload.next_chapter)
            setAtEnd(false)
          } else if (finalPayload.at_end) {
            setNextChapter(null)
            setAtEnd(true)
          }
        }
        library.refresh()
      } else {
        const history = messages.map((message) => ({
          role: message.role,
          content: message.text,
        }))
        // A recording is streamed like a document: the answer is read as it is
        // written, instead of a "Thinking..." line that lasts as long as the
        // reply. The last frame carries the answer as it was stored, with the
        // record's code placed inside it, and replaces what was streamed.
        const finalPayload = await readStream(
          '/ask/stream',
          { question: text, video_id: matter.id, history, conversation_id: chatId },
          push,
          controller.signal,
        )
        if (finalPayload?.answer) {
          stream.replace(finalPayload.answer)
        }
      }
    } catch (error) {
      if (wasStopped(error)) {
        // Nothing to say: the reader pulled the plug on purpose.
      } else {
        const detail = error?.response?.data?.detail || error?.message || 'The answer failed.'
        push(`I could not answer that: ${detail}`)
      }
    } finally {
      stream.finish()
      abortRef.current = null
      setBusy(false)
      // The request is over, the answer is not: the line goes when the last
      // character has been written, not when the socket closed.
      stream.finished.then(() => setTyping(false))
    }
  }, [beginStream, bindThread, busy, draft, ensureConversation, library, matter, messages, openVideo, readStream, say, waitForJob])

  useEffect(() => {
    writePref(PREF_KEYS.split, Math.round(split))
  }, [split])

  useEffect(() => {
    writePref(PREF_KEYS.seek, seekOnClick ? '1' : '0')
  }, [seekOnClick])

  useEffect(() => {
    writePref(PREF_KEYS.pane, paneOpen ? '1' : '0')
  }, [paneOpen])

  /* Dragging the divider. Pointer events so a trackpad, a pen and a finger all
     work; the listeners live on the window so the drag survives leaving the
     handle, and the body cursor is pinned so it does not flicker. */
  const startResize = useCallback((event) => {
    event.preventDefault()
    const container = splitRef.current
    if (!container) return
    setResizing(true)
    const previousCursor = document.body.style.cursor
    const previousSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'

    const move = (moveEvent) => {
      const rect = container.getBoundingClientRect()
      if (!rect.width) return
      const percent = ((moveEvent.clientX - rect.left) / rect.width) * 100
      setSplit(Math.min(80, Math.max(25, percent)))
    }
    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      document.body.style.cursor = previousCursor
      document.body.style.userSelect = previousSelect
      setResizing(false)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
  }, [])

  const onDrop = (event) => {
    event.preventDefault()
    setDragging(false)
    const file = event.dataTransfer?.files?.[0]
    if (file) takeFile(file)
  }

  /* One history, not two. The row is the conversation; the document or the
     recording it is about is what the row opens when you click it, so uploading
     a file never adds a second entry to keep in step with the first. */
  const items = library.conversations.map((chat) => ({
    id: chat.chat_id,
    title: chat.title || 'Conversation',
    updated_at: chat.updated_at,
    icon: chat.video_id ? Video : chat.document_id ? FileText : MessageSquare,
    active: conversationId === chat.chat_id,
    renamable: true,
    deletable: true,
    pinned: Boolean(chat.pinned),
    // The heading exists only while something is in it: no pins, no group.
    group: chat.pinned ? 'Pinned chats' : undefined,
  }))

  const totalPages =
    (matter?.document?.preview_pages || 0) || matter?.document?.page_count || 1
  const fileUrl = matter?.document?.file_url ? `${API_BASE_URL}${matter.document.file_url}` : ''
  const currentPage = (matter?.document?.pages || []).find(
    (row) => Number(row.page) === Number(page),
  )
  const currentPageText = (currentPage?.text || '').replace(/^##\s*/gm, '').trim()
  // The browser renders a PDF in an iframe. A .docx, .pptx, .doc, .ppt or .txt
  // arrives as a download instead, so those are shown from the text the
  // extraction already stored.
  // A PDF is framed by the browser, and so is the PDF that LibreOffice makes
  // from a Word file or a deck: that is what "looks like the file" means.
  // Without a preview, a .docx still has docx-preview, and everything else
  // falls back to the text that was extracted.
  const hasPreview = Boolean(matter?.document?.preview_pdf)
  const framableFile =
    Boolean(fileUrl) &&
    (String(matter?.document?.kind || '').toLowerCase() === 'pdf' || hasPreview)
  const docxFile =
    Boolean(fileUrl) &&
    !hasPreview &&
    ['docx', 'doc'].includes(String(matter?.document?.kind || '').toLowerCase())
  // The player cannot send an Authorization header, so the URL it loads is the
  // one the API signed for this account, with a clock on it. Building it here
  // from the key is what made a leaked key a permanent link.
  const videoUrl =
    matter?.kind === 'video' && matter.video?.stream_url && !matter.video.file_expired
      ? `${API_BASE_URL}${matter.video.stream_url}`
      : ''
  // Built once per file, not once per render: a new component identity remounts
  // the whole answer, and the citations under the cursor lose their hover state
  // while the elapsed clock ticks.
  const canSeek = matter?.kind === 'video'
  const markdownComponents = useMemo(
    () => citationComponents({ onPage: setPage, onSeek: canSeek && seekOnClick ? seekTo : null }),
    [canSeek, seekOnClick, seekTo],
  )

  return (
    <div className="docs-app dark">
      <div className="app-layout">
        <AppSidebar
          collapsed={collapsed}
          open={open}
          onToggle={() => setCollapsed((value) => !value)}
          onClose={() => setOpen(false)}
          actions={[
            {
              key: 'new',
              icon: Plus,
              label: 'New analysis',
              title: 'Start an empty conversation',
              primary: true,
              // A new chat opens empty and waits. The picker used to appear on
              // its own, which turned "new chat" into a question you had to
              // answer before you could type -- the paperclip is there for when
              // a file is what you actually want.
              onClick: () => {
                reset()
                setOpen(false)
              },
            },
          ]}
          items={items}
          onSelectItem={(id) => {
            const key = String(id || '')
            if (key.startsWith('doc_')) openDocument(key)
            else if (key.startsWith('cv_')) openConversation(key)
            else openVideo(key)
            setOpen(false)
          }}
          onDeleteItem={deleteConversation}
          onRenameItem={renameConversation}
          onPinItem={pinConversation}
          search={{ placeholder: 'Search your library', label: 'Search your library' }}
          emptyText="Nothing analysed yet. Send a file to begin."
          account={account}
        />

        <main
          className={`ch-main${dragging ? ' is-dragging' : ''}`}
          onDragOver={(event) => {
            event.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <input
            ref={fileRef}
            className="ch-file"
            type="file"
            accept={`${DOCUMENT_SUFFIXES.join(',')},${AUDIOVISUAL_SUFFIXES.join(',')}`}
            onChange={(event) => takeFile(event.target.files?.[0])}
          />

          <div
            className={`ch-split${matter && paneOpen ? ' has-analysis' : ''}${resizing ? ' is-resizing' : ''}`}
            ref={splitRef}
          >
            {matter && paneOpen ? (
              <section
                className={`ch-analysis${matter.kind === 'video' ? ' is-video' : ''}`}
                style={{ flex: `0 0 calc(${split}% - 14px)` }}
              >
                <div className="ch-analysis-head">
                  <span className="ch-analysis-title" title={matter.document?.file_name || matter.video?.title}>
                    {matter.kind === 'document'
                      ? matter.document?.file_name || 'Document'
                      : matter.video?.title || 'Recording'}
                  </span>
                  {/* A Word file is one continuous rendering, so there is no
                      page to turn; the pager belongs to what has pages. */}
                  {matter.kind === 'document' && !matter.missing && matter.document?.file_url && !docxFile ? (
                    <div className="ch-pager">
                      <button
                        type="button"
                        onClick={() => setPage((value) => Math.max(1, value - 1))}
                        disabled={page <= 1}
                        title="Previous page"
                      >
                        <ChevronLeft size={14} />
                      </button>
                      <span>
                        {page} / {totalPages}
                      </span>
                      <button
                        type="button"
                        onClick={() => setPage((value) => Math.min(totalPages, value + 1))}
                        disabled={page >= totalPages}
                        title="Next page"
                      >
                        <ChevronRight size={14} />
                      </button>
                    </div>
                  ) : null}
                </div>

                {matter.missing ? (
                  <div className="ch-expired">
                    <strong>
                      {matter.kind === 'document'
                        ? 'The document is no longer in storage'
                        : 'The recording is no longer in storage'}
                    </strong>
                    <p>
                      It was deleted after the retention period. The conversation stays, and you
                      can keep asking about what was already read.
                    </p>
                  </div>
                ) : matter.kind === 'document' ? (
                  // A PDF is framed by the browser. A Word file is rendered by
                  // the pane itself, so the reader sees the document and not a
                  // transcription of it. Everything else (a deck, a legacy .doc,
                  // a text file) shows the text that was read from it, page by
                  // page, beside the same pager.
                  framableFile ? (
                    <iframe
                      key={`${fileUrl}-${page}`}
                      className="ch-page"
                      title={matter.document?.file_name || 'document'}
                      src={`${fileUrl.split('#')[0]}#page=${page}&toolbar=0&navpanes=0&view=FitH`}
                    />
                  ) : docxFile ? (
                    <DocxViewer
                      url={fileUrl}
                      fallback={
                        currentPageText ? (
                          <article className="ch-textpage">
                            <h3>{currentPage?.heading || matter.document?.file_name || 'Document'}</h3>
                            <pre>{currentPageText}</pre>
                          </article>
                        ) : null
                      }
                    />
                  ) : currentPageText ? (
                    <article className="ch-textpage">
                      <h3>{currentPage?.heading || matter.document?.file_name || 'Document'}</h3>
                      <pre>{currentPageText}</pre>
                    </article>
                  ) : (
                    <div className="ch-expired">
                      <strong>The uploaded file has been removed</strong>
                      <p>
                        The pages stay, and you can keep asking about them. Only the
                        original file is gone.
                      </p>
                    </div>
                  )
                ) : videoUrl ? (
                  <video
                    className="ch-video"
                    src={videoUrl}
                    controls
                    playsInline
                    ref={videoRef}
                    // The server said the file was there and it is not: a black
                    // frame at 0:00 is the least useful thing a player can show,
                    // so it is replaced by the sentence that explains it.
                    onError={() =>
                      setMatter((current) =>
                        current?.kind === 'video'
                          ? { ...current, video: { ...current.video, file_expired: true } }
                          : current,
                      )
                    }
                  />
                ) : (
                  <div className="ch-expired">
                    <strong>The recording is not in storage any more</strong>
                    <p>
                      A recording is removed once nobody has watched it for a while. The
                      transcript and this conversation stay, so the questions still work.
                    </p>
                  </div>
                )}
              </section>
            ) : null}

            {matter && paneOpen ? (
              <div
                className={`ch-splitter${resizing ? ' is-active' : ''}`}
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize the analysis"
                aria-valuenow={Math.round(split)}
                aria-valuemin={25}
                aria-valuemax={80}
                tabIndex={0}
                onPointerDown={startResize}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowLeft') setSplit((value) => Math.max(25, value - 4))
                  if (event.key === 'ArrowRight') setSplit((value) => Math.min(80, value + 4))
                }}
              />
            ) : null}

            <section
              className={`ch-conversation${messages.length === 0 && !matter && !busy ? ' is-empty' : ''}`}
            >
              <div
                className="ch-thread"
                ref={threadRef}
                onScroll={followEnd}
                key={conversationId || matter?.id || 'empty'}
              >
                {messages.length === 0 && !busy ? (
                  <div className="ch-empty">
                    <h1>
                      {greeting}
                      {greetingPhase === 'typing' || greetingPhase === 'erasing' ? (
                        <span className="ch-caret" aria-hidden="true" />
                      ) : null}
                    </h1>
                  </div>
                ) : (
                  messages
                    .filter((message) => !(message.streaming && !message.text))
                    .map((message) => (
                    <div key={message.id} className={`ch-turn ch-turn-${message.role}`}>
                      {/* Only the reader speaks in a bubble. The answer is
                          plain text on the page, as it always was: a cited
                          paragraph inside a grey box reads as a quotation, and
                          it is not one. */}
                      {message.role === 'assistant' ? (
                        <div className="ch-markdown">
                          {/* Rendered while it is being written, not after: a
                              heading that appears as "###" until the last token
                              arrives reads as a bug, and the maths never got to
                              look like maths at all. */}
                          <ReactMarkdown
                            remarkPlugins={REMARK_PLUGINS}
                            rehypePlugins={REHYPE_PLUGINS}
                            components={markdownComponents}
                          >
                            {protectCurrency(message.text)}
                          </ReactMarkdown>
                          {message.streaming ? (
                            <span className="ch-caret" aria-hidden="true" />
                          ) : null}
                        </div>
                      ) : (
                        <div className="ch-bubble">
                          <p>{message.text}</p>
                        </div>
                      )}
                    </div>
                    ))
                )}

                {/* Under the words, not over them: the line belongs to the
                    answer being written, and a spinner parked above the first
                    character pushed the text out of place when it arrived. */}
                {busy || typing ? (
                  <div className="ch-thinking">
                    <span className="ch-thinking-label">
                      {/* A stage with a known total shows how far along it is;
                          the model thinking does not have a total, so it gets
                          no number at all. */}
                      {busy && status
                        ? `${stageLabel(status)} (${Math.min(99, Math.round(progress || 0))}%)`
                        : 'Thinking...'}
                    </span>
                    <span className="ch-thinking-timer">{elapsedLabel(elapsed)}</span>
                  </div>
                ) : null}
              </div>

              {matter ? (
                <div className="ch-tools">
                  {!matter.missing ? (
                  <button
                    type="button"
                    className={`ch-tool${nextChapter ? ' is-next' : ''}`}
                    onClick={() =>
                      ask(
                        atEnd
                          ? 'Give me exercises on everything this document covered.'
                          : nextChapter
                            ? `Continue with the next section: ${nextChapter}`
                            : matter.kind === 'document'
                              ? 'Analyze this document: every section, explained in plain words.'
                              : 'Summarize this recording.',
                      )
                    }
                    disabled={busy}
                    title={
                      atEnd
                        ? 'Practise what was covered'
                        : nextChapter
                          ? `Next section: ${nextChapter}`
                          : 'Explain the whole document'
                    }
                  >
                    <Sparkles size={14} />
                    <span>
                      {atEnd
                        ? 'Exercises'
                        : nextChapter
                          ? 'Next section'
                          : 'Analyze document'}
                    </span>
                  </button>
                  ) : null}
                </div>
              ) : null}

              <div className="ch-composer">
                <textarea
                  className="ch-input"
                  rows={1}
                  placeholder={
                    messages.length ? 'Reply' : 'Upload a Video or Document to ChronoMark'
                  }
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault()
                      ask()
                    }
                  }}
                  disabled={busy}
                />
                <div className="ch-composer-bar">
                  {/* The pane lives next to the paperclip: both are about the
                      thing behind the conversation, and neither is worth a row
                      of its own. */}
                  {matter ? (
                    <button
                      type="button"
                      className={`ch-attach${paneOpen ? ' is-on' : ''}`}
                      title={paneOpen ? 'Hide the document' : 'Show the document'}
                      aria-label={paneOpen ? 'Hide the document' : 'Show the document'}
                      aria-pressed={!paneOpen}
                      onClick={() => setPaneOpen((open) => !open)}
                    >
                      {paneOpen ? <PanelLeftClose size={17} /> : <PanelLeft size={17} />}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="ch-attach"
                    title="Attach a document or a recording"
                    onClick={() => fileRef.current?.click()}
                    disabled={busy}
                  >
                    <Paperclip size={17} />
                  </button>
                  {/* The run is not over when the socket closes: the words are
                      still being written out. Stop stays where it was until the
                      last one is on screen, instead of turning into Send while
                      the answer is still moving. */}
                  {busy || typing ? (
                    /* A run is in flight: the same button, holding the answer
                       still. Two bars say "pause" the way a media player does,
                       which is what a reader means when they reach for it. */
                    <button
                      type="button"
                      className="ch-send is-stop"
                      onClick={stop}
                      title="Pause the answer"
                      aria-label="Pause the answer"
                    >
                      <Pause size={15} fill="currentColor" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="ch-send"
                      onClick={ask}
                      disabled={!draft.trim()}
                      title="Send"
                      aria-label="Send"
                    >
                      <ArrowUp size={17} />
                    </button>
                  )}
                </div>
              </div>
            </section>
          </div>

          {dragging ? <div className="ch-drop">Let go to analyse it</div> : null}
        </main>
      </div>

      {/* The account's own panels. They belong to the page rather than to the
          sidebar because the two preferences in them are the page's: the width
          of the panes and whether a cited time moves the player. */}
      {accountPanel && account ? (
        <AccountDialog
          panel={accountPanel}
          account={account}
          prefs={{ split: Math.round(split), seek: seekOnClick }}
          onPref={(key, value) => {
            if (key === 'split') setSplit(value)
            if (key === 'seek') setSeekOnClick(Boolean(value))
          }}
          onClose={() => setAccountPanel(null)}
        />
      ) : null}
    </div>
  )
}
