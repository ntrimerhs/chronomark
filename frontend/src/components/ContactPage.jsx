import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import axios from 'axios'
import { ArrowRight, Check, Mail } from 'lucide-react'
import { API_BASE_URL } from '../config'
import PulseHeader from './PulseHeader.jsx'
import '../styles/contact.css'

/* Where a visitor writes to us.

   One job: get the message through, and tell the reader what happens next. It
   wears the landing page's own header, because a visitor arrives here from that
   page's footer and a page with a different bar looks like a different site.

   The form keeps what was typed when the network fails, validates on blur rather
   than on every keystroke, and replaces itself in place with the confirmation:
   a modal over a contact form hides the one thing the reader wants to re-read,
   which is what they wrote. */

// The landing page's orbs: the same seven, the same twelve second drift. The page
// is meant to feel like a room of the same building, and the colour behind the
// card is most of that.
const ORBS = [
  ['is-indigo'],
  ['is-cyan'],
  ['is-amber'],
  ['is-magenta'],
  ['is-emerald'],
  ['is-violet'],
  ['is-aqua'],
]

const TOPICS = [
  ['course', 'A course or lecture series'],
  ['team', 'A team plan'],
  ['support', 'Support with my account'],
  ['partnership', 'Partnership'],
  ['press', 'Press'],
  ['privacy', 'Privacy or a data request'],
]

const FAQ = [
  [
    'How fast do you reply?',
    'Within one working day, and usually the same day. Every message is read by a person on the team.',
  ],
  [
    'Can I delete my data?',
    'Yes. Ask from the address you signed up with and we remove the account, the recordings and what was read from them. The Privacy Policy explains exactly what is kept and for how long.',
  ],
  [
    'Do you offer plans for a whole department?',
    'We do. Tell us how many people, which courses, and whether the recordings live somewhere we can read them, and we will come back with a plan.',
  ],
  [
    'Do you support languages other than Greek and English?',
    'The reader answers in the language of the recording. Transcription and answers work for most European languages; writing in to check yours takes a minute.',
  ],
]

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

function problems(fields) {
  const found = {}
  if (fields.name.trim().length < 2) found.name = 'Tell us what to call you.'
  if (!EMAIL_RE.test(fields.email.trim())) found.email = 'That does not look like an email address.'
  if (fields.message.trim().length < 20) found.message = 'A sentence or two, so we can actually help.'
  if (!fields.consent) found.consent = 'We need your agreement before we can read the message.'
  return found
}

export default function ContactPage() {
  const [fields, setFields] = useState({
    name: '',
    email: '',
    company: '',
    topic: 'course',
    message: '',
    consent: false,
  })
  const [errors, setErrors] = useState({})
  const [status, setStatus] = useState('idle') // idle | sending | sent | failed
  const [notice, setNotice] = useState('')
  const [sentTo, setSentTo] = useState('')
  // When the form first appeared, so the endpoint can tell a typed paragraph
  // from a script that filled every field at once. Set once, on mount.
  const opened = useRef(0)

  useEffect(() => {
    opened.current = Date.now()
    document.title = 'Contact Β· ChronoMark'
    return () => {
      document.title = 'ChronoMark'
    }
  }, [])

  function update(key, value) {
    setFields((current) => ({ ...current, [key]: value }))
    if (errors[key]) {
      setErrors((current) => ({ ...current, [key]: undefined }))
    }
  }

  function blur(key) {
    const found = problems(fields)
    setErrors((current) => ({ ...current, [key]: found[key] }))
  }

  async function submit(event) {
    event.preventDefault()
    const found = problems(fields)
    setErrors(found)
    if (Object.keys(found).length) {
      const first = document.getElementById(`contact-${Object.keys(found)[0]}`)
      if (first) first.focus()
      return
    }

    setStatus('sending')
    setNotice('')
    try {
      await axios.post(`${API_BASE_URL}/api/contact/`, {
        name: fields.name.trim(),
        email: fields.email.trim(),
        company: fields.company.trim(),
        topic: fields.topic,
        message: fields.message.trim(),
        consent: fields.consent,
        sent_at: Date.now() / 1000,
        website: '',
        opened_at: opened.current / 1000,
      })
      setSentTo(fields.email.trim())
      setStatus('sent')
    } catch (error) {
      const detail =
        error?.response?.status === 429
          ? 'That is several messages in a short time. Give it a minute, or write to the address on the right.'
          : error?.response?.data?.detail ||
            error?.response?.data?.error ||
            'The message did not go through.'
      setNotice(detail)
      setStatus('failed')
    }
  }

  const busy = status === 'sending'

  return (
    <div className="cm-contact">
      <div className="cm-orbits" aria-hidden="true">
        <div className="cm-flare" />
        {ORBS.map(([colour]) => (
          <div key={colour} className={`cm-orb ${colour}`} />
        ))}
        <div className="cm-veil" />
      </div>
      <PulseHeader inline />
      <main className="cm-contact-main">
        <section className="cm-contact-hero">
          <h1>Talk to the people who build ChronoMark.</h1>
          <p className="cm-contact-lead">
            Questions about a course, a lecture series or a team plan? Tell us what you are
            working with and we will answer within one working day.
          </p>
        </section>

        <section className="cm-contact-grid">
          <div className="cm-contact-card">
            {status === 'sent' ? (
              <div className="cm-contact-done" role="status" aria-live="polite">
                <span className="cm-contact-done-mark" aria-hidden="true">
                  <Check size={20} />
                </span>
                <h2>Message sent</h2>
                <p>
                  We have it, and we will reply to <strong>{sentTo}</strong> within one
                  working day. If it is urgent, write to the address below and mention this
                  message.
                </p>
                <div className="cm-contact-done-actions">
                  <button
                    type="button"
                    className="cm-contact-link-button"
                    onClick={() => {
                      setFields({
                        name: '',
                        email: '',
                        company: '',
                        topic: 'course',
                        message: '',
                        consent: false,
                      })
                      setStatus('idle')
                      opened.current = Date.now()
                    }}
                  >
                    Send another message
                  </button>
                  <Link to="/" className="cm-contact-link-button">
                    Back to ChronoMark
                  </Link>
                </div>
              </div>
            ) : (
              <form className="cm-contact-form" onSubmit={submit} noValidate aria-busy={busy}>
                <div className="cm-contact-row">
                  <div className="cm-contact-field">
                    <label htmlFor="contact-name">Full name</label>
                    <input
                      id="contact-name"
                      name="name"
                      type="text"
                      autoComplete="name"
                      value={fields.name}
                      onChange={(event) => update('name', event.target.value)}
                      onBlur={() => blur('name')}
                      aria-invalid={Boolean(errors.name)}
                      aria-describedby={errors.name ? 'contact-name-error' : undefined}
                      placeholder="Anna Papadopoulou"
                    />
                    {errors.name && (
                      <p className="cm-contact-error" id="contact-name-error">
                        {errors.name}
                      </p>
                    )}
                  </div>

                  <div className="cm-contact-field">
                    <label htmlFor="contact-email">Work email</label>
                    <input
                      id="contact-email"
                      name="email"
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      value={fields.email}
                      onChange={(event) => update('email', event.target.value)}
                      onBlur={() => blur('email')}
                      aria-invalid={Boolean(errors.email)}
                      aria-describedby={errors.email ? 'contact-email-error' : undefined}
                      placeholder="anna@university.edu"
                    />
                    {errors.email && (
                      <p className="cm-contact-error" id="contact-email-error">
                        {errors.email}
                      </p>
                    )}
                  </div>
                </div>

                <div className="cm-contact-row">
                  <div className="cm-contact-field">
                    <label htmlFor="contact-company">
                      Company or institution <span className="cm-contact-optional">optional</span>
                    </label>
                    <input
                      id="contact-company"
                      name="company"
                      type="text"
                      autoComplete="organization"
                      value={fields.company}
                      onChange={(event) => update('company', event.target.value)}
                      placeholder="University of Athens"
                    />
                  </div>

                  <div className="cm-contact-field">
                    <label htmlFor="contact-topic">What is this about?</label>
                    <select
                      id="contact-topic"
                      name="topic"
                      value={fields.topic}
                      onChange={(event) => update('topic', event.target.value)}
                    >
                      {TOPICS.map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="cm-contact-field">
                  <label htmlFor="contact-message">Message</label>
                  <textarea
                    id="contact-message"
                    name="message"
                    rows={6}
                    maxLength={1200}
                    value={fields.message}
                    onChange={(event) => update('message', event.target.value)}
                    onBlur={() => blur('message')}
                    aria-invalid={Boolean(errors.message)}
                    aria-describedby={errors.message ? 'contact-message-error' : undefined}
                    placeholder="Which course, how many students, and what would you like ChronoMark to do with the recordings?"
                  />
                  <div className="cm-contact-meta">
                    {errors.message ? (
                      <p className="cm-contact-error" id="contact-message-error">
                        {errors.message}
                      </p>
                    ) : (
                      <span />
                    )}
                    <span className="cm-contact-count">{fields.message.length}/1200</span>
                  </div>
                </div>

                <div className="cm-contact-consent">
                  <input
                    id="contact-consent"
                    name="consent"
                    type="checkbox"
                    checked={fields.consent}
                    onChange={(event) => update('consent', event.target.checked)}
                    aria-invalid={Boolean(errors.consent)}
                    aria-describedby={errors.consent ? 'contact-consent-error' : undefined}
                  />
                  <label htmlFor="contact-consent">
                    I agree that ChronoMark may use this email to answer me, as described in the{' '}
                    <Link to="/privacy">Privacy Policy</Link>.
                  </label>
                </div>
                {errors.consent && (
                  <p className="cm-contact-error" id="contact-consent-error">
                    {errors.consent}
                  </p>
                )}

                {/* Bots fill what they can see. A person never sees this field. */}
                <div className="cm-contact-honeypot" aria-hidden="true">
                  <label htmlFor="contact-website">Website</label>
                  <input id="contact-website" name="website" type="text" tabIndex={-1} autoComplete="off" />
                </div>

                <div className="cm-contact-actions">
                  <button type="submit" className="cm-contact-submit" disabled={busy}>
                    {busy ? 'Sendingβ€¦' : 'Send message'}
                    {!busy && <ArrowRight size={16} aria-hidden="true" />}
                  </button>
                  <p className="cm-contact-small">
                    We use your email only to answer this message.
                  </p>
                </div>

                <p className="cm-contact-status" role="status" aria-live="polite">
                  {status === 'failed' ? notice : ''}
                </p>
              </form>
            )}
          </div>

          <aside className="cm-contact-aside">
            <div className="cm-contact-aside-block">
              <h2>Prefer email?</h2>
              <a className="cm-contact-mail" href="mailto:hello@chronomark.0digital.xyz">
                <Mail size={16} aria-hidden="true" />
                hello@chronomark.0digital.xyz
              </a>
              <p className="cm-contact-muted">
                Weekdays, 09:00 to 18:00 Athens time. Anything that arrives after hours is read the
                next morning.
              </p>
            </div>

            <div className="cm-contact-aside-block">
              <h2>What we can help with</h2>
              <ul className="cm-contact-help">
                <li>Course and lecture workflows</li>
                <li>Team plans and seats</li>
                <li>Privacy and data deletion</li>
                <li>Integrations and the API</li>
              </ul>
            </div>

            <div className="cm-contact-promise">
              Every message is read by a human on the team, not a queue.
            </div>
          </aside>
        </section>

        <section className="cm-contact-faq">
          <h2>Questions we get a lot</h2>
          {FAQ.map(([question, answer]) => (
            <details key={question}>
              <summary>{question}</summary>
              <p>{answer}</p>
            </details>
          ))}
        </section>

        <section className="cm-contact-close">
          <p>
            Want to see what it does first? <Link to="/">Start from the beginning</Link>, or read
            the <Link to="/terms">Terms of Service</Link>.
          </p>
        </section>
      </main>
    </div>
  )
}

