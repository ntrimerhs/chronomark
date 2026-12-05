import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Link } from 'react-router-dom'
import '../styles/legal.css'

/* The shell both legal pages live in.

   The reference is a terminal: one narrow column, one monospace family, a back
   link that is a line rather than a button, headings that carry the weight and
   body text that stays quiet. Same shape here, in this site's nine colours. */

export default function LegalPage({ markdown }) {
  return (
    <div className="legal">
      <main className="legal-wrap">
        <Link to="/" className="legal-back">
          ← ChronoMark
        </Link>
        <article className="legal-doc">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{markdown}</ReactMarkdown>
        </article>
      </main>
    </div>
  )
}
