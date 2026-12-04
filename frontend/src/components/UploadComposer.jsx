import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import '../styles/composer.css'

/* The landing page's one action.

   It used to be two cards, one per kind of material, which asked the visitor to
   know in advance which door their file belonged behind. This is one box: type
   what you want, attach what you have, send. The work itself happens in the
   workspaces, so both paths lead there. */

const ACCEPT = '.mp4,.mov,.pdf,.pptx,.docx'

export default function UploadComposer() {
  const [text, setText] = useState('')
  const [file, setFile] = useState(null)
  const input = useRef(null)
  const navigate = useNavigate()

  const go = (event) => {
    event.preventDefault()
    // The composer is a doorway, not an uploader: the file is picked up again in
    // the workspace, where the progress and the analysis live.
    navigate('/workspaces')
  }

  return (
    <div className="cm-composer-wrap">
      <form className="cm-composer" onSubmit={go}>
        <textarea
          className="cm-composer-input"
          rows={2}
          value={text}
          onChange={(event) => setText(event.target.value)}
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
