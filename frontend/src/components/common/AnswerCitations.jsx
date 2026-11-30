/* How an answer becomes checkable.

   A cited page and a cited moment are the same promise: the claim should be one
   press away from the thing it came from. Both are drawn as the same pill, and
   this module is the one place that decides what in an answer counts as a
   citation. It lives apart from the chat so it can be rendered on its own: the
   difference between "04:12 is text" and "04:12 is a button" is the whole point
   of the feature, and it is not visible from a screenshot of a page. */

import { BookOpen, Clock } from 'lucide-react'
import { parseTimestamp, textBlockComponents } from '../../lib/textTimestamps.jsx'
import { looksLikeAsciiArt } from '../../lib/asciiArt.js'
import DiagramBlock from './DiagramBlock.jsx'

// "p. 12", "[p. 12]", "(p. 12)" and the same with a trailing bracket.
const PAGE_RE = /^[[(]?\s*p\.\s*(\d{1,4})\s*[\])]?$/i
const DIAGRAM_LANGUAGES = new Set(['dot', 'graphviz', 'diagram'])
const PLAIN_LANGUAGES = new Set(['', 'text', 'txt', 'ascii', 'plain'])

function TimeCitation({ seconds, label, onSeek }) {
  return (
    <button
      type="button"
      className="citation"
      title={`Jump to ${label}`}
      onClick={() => onSeek?.(seconds)}
    >
      <Clock size={11} />
      {label}
    </button>
  )
}

/* A recording has the same bargain as a document. The answer cites the moment it
   is describing as `04:12` (inline code) or, in a summary, as `[00:04:12]` inside
   the sentence itself, so both the code renderer and the text walker are wired
   here. With no recording open there is nothing to seek to, and a time of day
   stays the prose it was. */
export function citationComponents({ onPage, onSeek }) {
  const renderTime = (seconds, label, index) => (
    <TimeCitation key={`t-${index}-${seconds}`} seconds={seconds} label={label} onSeek={onSeek} />
  )

  function Code({ children, className }) {
    const raw = String(children)
    const language =
      typeof className === 'string' && className.startsWith('language-')
        ? className.slice('language-'.length).toLowerCase()
        : ''
    if (DIAGRAM_LANGUAGES.has(language)) return <DiagramBlock source={raw} />
    // Raw SVG, for the structures Graphviz cannot draw well: gates, stacks,
    // queues, linked lists, memory maps. It is shown through <img>, so it is a
    // picture and never a script.
    if (language === 'svg') return <DiagramBlock source={raw} mode="svg" />
    // A structure the model drew with pipes: the reader asked for a picture, so
    // the block is redrawn rather than shown as ASCII art.
    if (PLAIN_LANGUAGES.has(language) && looksLikeAsciiArt(raw)) {
      return <DiagramBlock source={raw} mode="ascii" />
    }
    const fenced = Boolean(language)
    if (!fenced) {
      const match = PAGE_RE.exec(raw.trim())
      if (match) {
        const page = Number(match[1])
        return (
          <button type="button" className="citation" onClick={() => onPage?.(page)}>
            <BookOpen size={11} />
            Page {page}
          </button>
        )
      }
      if (onSeek) {
        const moment = parseTimestamp(raw)
        if (moment) return renderTime(moment.seconds, moment.label, 'code')
      }
    }
    return <code className={className}>{children}</code>
  }

  // A fenced block reaches us wrapped in <pre>. A diagram is not code, so the
  // wrapper is dropped rather than nested around a figure.
  function Pre({ children }) {
    const only = Array.isArray(children) ? children[0] : children
    if (only && only.type === DiagramBlock) return only
    return <pre>{children}</pre>
  }

  const components = { code: Code, pre: Pre }
  return onSeek ? { ...components, ...textBlockComponents(renderTime) } : components
}

export default citationComponents
