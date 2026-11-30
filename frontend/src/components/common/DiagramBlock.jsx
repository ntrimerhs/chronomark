/* A diagram in an answer.

   The model writes Graphviz DOT; `dot` on the server lays it out; the page shows
   the SVG. The rendering is an <img data:…> rather than injected markup, which
   means the SVG cannot run a script even if one found its way into it -- and
   the answer is model output derived from a stranger's PDF.

   Until the block is complete (a streamed answer arrives a token at a time) the
   source is shown as code: half a graph is not a graph, and a request for every
   partial brace would be a request per keystroke. */

import { useEffect, useState } from 'react'
import axios from 'axios'
import { API_BASE_URL } from '../../config'

// One entry per distinct diagram, so scrolling an old answer does not redraw it.
const cache = new Map()

function balanced(source) {
  const opens = (source.match(/\{/g) || []).length
  const closes = (source.match(/\}/g) || []).length
  return opens > 0 && opens === closes
}

function dataUrl(svg) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

export default function DiagramBlock({ source }) {
  const dot = String(source ?? '').trim()
  const ready = balanced(dot)
  const [state, setState] = useState(() => (ready ? cache.get(dot) : null) || { status: 'idle' })

  useEffect(() => {
    if (!ready) {
      setState({ status: 'idle' })
      return undefined
    }
    const hit = cache.get(dot)
    if (hit) {
      setState(hit)
      return undefined
    }
    let alive = true
    setState({ status: 'loading' })
    axios
      .post(`${API_BASE_URL}/api/diagram`, { dot }, { timeout: 20000 })
      .then(({ data }) => {
        const next = data?.svg ? { status: 'ready', svg: data.svg } : { status: 'failed' }
        cache.set(dot, next)
        if (alive) setState(next)
      })
      .catch(() => {
        const next = { status: 'failed' }
        cache.set(dot, next)
        if (alive) setState(next)
      })
    return () => {
      alive = false
    }
  }, [dot, ready])

  if (state.status === 'ready') {
    return (
      <figure className="ch-diagram">
        <img src={dataUrl(state.svg)} alt="Diagram from the document" loading="lazy" />
      </figure>
    )
  }

  return (
    <pre className="ch-diagram-source">
      <code className="language-dot">{dot}</code>
    </pre>
  )
}
