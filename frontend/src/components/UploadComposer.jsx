import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import useAuth from '../hooks/useAuth'
import { setPendingFile, setPendingPrompt } from '../lib/pendingUpload.js'
import '../styles/composer.css'

/* The landing page's one action.

   It used to be two cards, one per kind of material, which asked the visitor to
   know in advance which door their file belonged behind. This is one box: type
   what you want, attach what you have, send.

   A picked file travels with the visitor: the workspace is handed the file and
   starts reading it on arrival. There is no second upload pipeline here, and
   pretending this page analyses anything would be a lie the reader discovers one
   screen later. */

const ACCEPT = '.mp4,.mov,.pdf,.pptx,.docx'

export default function UploadComposer() {
  const [text, setText] = useState('')
  const [file, setFile] = useState(null)
  const input = useRef(null)
  const navigate = useNavigate()
  const { session } = useAuth()

  // Signed in: the file goes with us and the workspace starts on it.
  // Signed out: the workspace is behind the sign-in anyway, so the file is left
  // behind rather than carried through a login it cannot survive.
  const handOver = (picked) => {
    if (session) {
      if (picked) setPendingFile(picked)
      if (text.trim()) setPendingPrompt(text.trim())
    }
    navigate('/workspaces')
  }

  return (
    <div className="cm-composer-wrap">
      <form
        className="cm-composer"
        onSubmit={(event) => {
          event.preventDefault()
          handOver(file)
        }}
      >
        <textarea
          className="cm-composer-input"
          rows={2}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // Enter sends, like the arrow. Shift+Enter is the newline, for a
            // question that needs two lines.
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              handOver(file)
            }
          }}
          placeholder="Upload a Video or Document to ChronoMark..."
          aria-label="What would you like ChronoMark to read?"
        />

        <div className="cm-composer-bar">
          <div className="cm-composer-left">
            <button
              type="button"
              className="cm-composer-attach"
              onClick={() => input.current?.click()}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                attach_file
              </span>
              <span>{file ? file.name : 'Attach file'}</span>
            </button>
            <input
              ref={input}
              type="file"
              accept={ACCEPT}
              className="cm-composer-file"
              onChange={(event) => {
                const picked = event.target.files?.[0]
                if (!picked) return
                setFile(picked)
                handOver(picked)
              }}
            />
            <span className="cm-composer-types">MP4 · PDF · PPTX</span>
          </div>

          <button type="submit" className="cm-composer-submit" aria-label="Submit">
            <span className="material-symbols-outlined" aria-hidden="true">
              arrow_upward
            </span>
          </button>
        </div>
      </form>
    </div>
  )
}
