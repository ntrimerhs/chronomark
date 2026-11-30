/* A diagram in an answer.

   Two ways a picture arrives:
   - `dot`: the model wrote Graphviz DOT and `dot` on the server lays it out;
   - `ascii`: the model drew the structure with pipes and slashes, and it is sent
     to the redraw endpoint instead of being shown as a drawing made of bars.

   Either way the result is an <img data:…> rather than injected markup, so the
   SVG cannot run a script even if one found its way into it: the answer is model
   output derived from a stranger's PDF.

   Until the block is complete (a streamed answer arrives a token at a time) the
   source is shown as code: half a graph is not a graph, and a request for every
   partial brace would be a request per keystroke. */

import { useEffect, useState } from 'react'
import axios from 'axios'
import { API_BASE_URL } from '../../config'
import { cleanSvg, svgDataUrl } from '../../lib/svgBlock.js'

// One entry per distinct diagram, so scrolling an old answer does not redraw it.
const cache = new Map()

function balanced(source) {
  const opens = (source.match(/\{/g) || []).length
  const closes = (source.match(/\}/g) || []).length
  return opens > 0 && opens === closes
}

function dataUrl(svg) {
  return svgDataUrl(svg)
}

export default function DiagramBlock({ source, mode = 'dot' }) {
  const text = String(source ?? '').trim()
  // A half-written DOT graph is not worth a request; an ASCII drawing is whole
  // as soon as it closes, and an SVG block is rendered as it is.
  const ready = mode !== 'dot' || balanced(text)
  const key = `${mode}:${text}`
  const [state, setState] = useState(() => {
    if (mode === 'svg') {
      const clean = cleanSvg(text)
      return clean ? { status: 'ready', svg: clean } : { status: 'failed' }
    }
    return (ready && cache.get(key)) || { status: 'idle' }
  })

  useEffect(() => {
    if (mode === 'svg') {
      const clean = cleanSvg(text)
      setState(clean ? { status: 'ready', svg: clean } : { status: 'failed' })
      return undefined
    }
    if (!ready) {
      setState({ status: 'idle' })
      return undefined
    }
    const hit = cache.get(key)
    if (hit) {
      setState(hit)
      return undefined
    }
    let alive = true
    setState({ status: 'loading' })
    const request =
      mode === 'ascii'
        ? axios.post(`${API_BASE_URL}/api/diagram/from-ascii`, { text }, { timeout: 40000 })
        : axios.post(`${API_BASE_URL}/api/diagram`, { dot: text }, { timeout: 20000 })
    request
      .then(({ data }) => {
        const next = data?.svg ? { status: 'ready', svg: data.svg } : { status: 'failed' }
        cache.set(key, next)
        if (alive) setState(next)
      })
      .catch(() => {
        const next = { status: 'failed' }
        cache.set(key, next)
        if (alive) setState(next)
      })
    return () => {
      alive = false
    }
  }, [key, mode, ready, text])

  if (state.status === 'ready') {
    return (
      <figure className="ch-diagram">
        <img src={dataUrl(state.svg)} alt="Diagram from the document" loading="lazy" />
      </figure>
    )
  }

  return (
    <pre className="ch-diagram-source">
      <code className={mode === 'ascii' ? 'language-text' : `language-${mode}`}>{text}</code>
    </pre>
  )
}
