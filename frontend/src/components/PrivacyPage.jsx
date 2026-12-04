import policy from '../content/privacy.en.md?raw'
import LegalPage from './LegalPage.jsx'

/* The privacy policy, in the shared legal shell. */

export default function PrivacyPage() {
  return <LegalPage markdown={policy} />
}
