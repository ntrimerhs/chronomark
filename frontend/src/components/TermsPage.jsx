import terms from '../content/terms.en.md?raw'
import LegalPage from './LegalPage.jsx'

/* The terms, in the shared legal shell. */

export default function TermsPage() {
  return <LegalPage markdown={terms} />
}
