/* A moment written into the prose, and the node walker that makes it a button.

   Answers normally cite as inline code (`04:12`), but a summary writes the time
   into the sentence itself: "η πρώτη ενότητα [00:04:12], η δεύτερη 00:09:30".
   That is plain text to react-markdown, so nothing made it clickable.

   Shapes recognised: [hh:mm:ss] [mm:ss] hh:mm:ss mm:ss, with or without the
   brackets. Kept out of the component so the pattern can be tested on its own:
   a bare mm:ss is also how a ratio reads, and it was wrong once. */

import { cloneElement, createElement, isValidElement } from 'react'

const TIMESTAMP_RE = /\[?(\d{1,2}):([0-5]\d)(?::([0-5]\d))?\]?/g
const INLINE_TIMESTAMP_RE = /^\[?(\d{1,2}):([0-5]\d)(?::([0-5]\d))?\]?$/

function momentOf(hours, minutes, seconds) {
  // 99:75 is not a moment: minutes that run past 59 in an hh:mm:ss form are a
  // typo, not a citation, and turning that into a seek would jump at random.
  if (hours !== null && hours !== undefined && minutes > 59) return null
  return (hours || 0) * 3600 + minutes * 60 + seconds
}

/* `04:12` and `[00:04:12]` as inline code. Returns null for anything else, so
   the caller can fall through to real code. */
export function parseTimestamp(text) {
  const raw = String(text ?? '').trim()
  const match = INLINE_TIMESTAMP_RE.exec(raw)
  if (!match) return null
  const [, first, second, third] = match
  const hours = third === undefined ? null : Number(first)
  const minutes = third === undefined ? Number(first) : Number(second)
  const seconds = third === undefined ? Number(second) : Number(third)
  const total = momentOf(hours, minutes, seconds)
  if (total === null) return null
  return { seconds: total, label: raw.replace(/^\[|\]$/g, '') }
}

/* Every moment in a run of text, as alternating strings and
   {seconds, label} objects. Returns null when the text has none. */
export function splitTextTimestamps(text) {
  const source = String(text ?? '')
  const pieces = []
  let cursor = 0

  TIMESTAMP_RE.lastIndex = 0

  let match
  while ((match = TIMESTAMP_RE.exec(source)) !== null) {
    const [whole, first, second, third] = match
    const start = match.index
    const before = start > 0 ? source[start - 1] : ''
    const after = source[start + whole.length] || ''
    const hours = third === undefined ? null : Number(first)
    const minutes = third === undefined ? Number(first) : Number(second)
    const seconds = third === undefined ? Number(second) : Number(third)

    // Part of a longer number ("1234:56") or glued to a word is not a moment.
    const glued = /[\w:]/.test(before) || /\d/.test(after)
    const total = glued ? null : momentOf(hours, minutes, seconds)
    if (total === null) continue

    if (start > cursor) pieces.push(source.slice(cursor, start))
    pieces.push({ seconds: total, label: whole.replace(/^\[|\]$/g, '') })
    cursor = start + whole.length
  }

  if (!pieces.length) return null
  if (cursor < source.length) pieces.push(source.slice(cursor))
  return pieces
}

// Code, links and buttons keep their text exactly as written: a time inside a
// snippet is not a citation, and a button cannot nest in a link.
const RAW_TEXT_TAGS = new Set(['code', 'pre', 'a', 'button', 'script', 'style'])
// KaTeX renders a formula as a deep tree of spans. A "12:30" in the middle of
// one is notation, not a moment, and walking it every frame costs for nothing.
const MATH_CLASS_RE = /(^|\s)(katex|math)(\s|$)/

export function decorateTimestamps(node, renderTime) {
  if (typeof node === 'string') {
    const pieces = splitTextTimestamps(node)
    if (!pieces) return node
    return pieces.map((piece, index) =>
      typeof piece === 'string' ? piece : renderTime(piece.seconds, piece.label, index),
    )
  }

  if (Array.isArray(node)) {
    return node.map((child) => decorateTimestamps(child, renderTime))
  }

  if (isValidElement(node)) {
    // Only plain HTML tags are walked. A custom component (the code renderer,
    // for one) is handed its children as written: rewriting them would turn
    // `05:00` into an element that the code renderer stringifies to
    // "[object Object]" and prints inside a snippet.
    if (typeof node.type !== 'string') return node
    if (RAW_TEXT_TAGS.has(node.type)) return node
    const className = node.props?.className
    if (typeof className === 'string' && MATH_CLASS_RE.test(className)) return node
    const { children } = node.props || {}
    if (children == null) return node
    return cloneElement(node, undefined, decorateTimestamps(children, renderTime))
  }

  return node
}

const TEXT_TAGS = ['p', 'li', 'td', 'th', 'dd', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote']

/* react-markdown only replaces the elements it is given a component for, so the
   prose lives inside p / li / td / headings. Each one is wrapped, and the walker
   reaches the inline elements inside it. Only `className` and `style` are
   forwarded: react-markdown also hands over its AST handle (`node`), which would
   land in the DOM as an unknown attribute. */
export function textBlockComponents(renderTime) {
  const components = {}
  for (const tag of TEXT_TAGS) {
    components[tag] = function TimestampedText({ children, className, style }) {
      return createElement(
        tag,
        className || style ? { className, style } : undefined,
        decorateTimestamps(children, renderTime),
      )
    }
  }
  return components
}
