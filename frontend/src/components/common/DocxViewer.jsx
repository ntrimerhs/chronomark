/* A Word file shown as the document it is.

   Extract the text and the reader gets a wall of paragraphs: the headings lose
   their size, the tables lose their cells, the page loses its page. docx-preview
   renders the original OOXML in the browser, so the pane shows the handout the
   way Word would print it, with the styling the author chose.

   It reads the file from the same signed URL the PDF viewer uses, and it never
   runs anything from the document: the renderer builds DOM from the OOXML. */

import { useEffect, useRef, useState } from 'react'
import axios from 'axios'
import { renderAsync } from 'docx-preview'

export default function DocxViewer({ url, fallback = null }) {
  const containerRef = useRef(null)
  const [status, setStatus] = useState('loading')

  useEffect(() => {
    if (!url) return undefined
    let alive = true
    setStatus('loading')
    const container = containerRef.current

    axios
      .get(url, { responseType: 'arraybuffer', timeout: 60000 })
      .then(({ data }) => {
        if (!alive || !container) return null
        container.innerHTML = ''
        return renderAsync(data, container, container, {
          className: 'docx',
          inWrapper: true,
          breakPages: true,
          ignoreWidth: false,
          ignoreHeight: false,
          renderHeaders: true,
          renderFootnotes: true,
        }).then(() => {
          if (alive) setStatus('ready')
        })
      })
      .catch(() => {
        if (alive) setStatus('failed')
      })

    return () => {
      alive = false
    }
  }, [url])

  // A file the renderer cannot read (a password, a format Word itself would
  // call damaged) is not a reason to leave an empty pane: the text that was
  // extracted for the answer is still the document's content.
  if (status === 'failed' && fallback) return fallback

  return (
    <div className="ch-docx-wrap">
      {status !== 'ready' ? (
        <p className="ch-docx-note">
          {status === 'failed' ? 'Could not draw this Word file.' : 'Opening the document...'}
        </p>
      ) : null}
      <div className="ch-docx" ref={containerRef} />
    </div>
  )
}
