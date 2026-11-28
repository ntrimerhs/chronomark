import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight, Check, X } from 'lucide-react'
import { supabase } from '../../lib/supabaseClient'

/* The account's own panel.

   The menu in the sidebar is a list of names; this is where a name becomes
   something. Four of the five have a real screen behind them and the two that
   do not say so in one sentence instead of showing a dead form. It sits in a
   portal and repeats the `.docs-app` wrapper so it inherits the workspace's
   tokens without being clipped by the sidebar's overflow. */

const TITLES = {
  upgrade: 'Upgrade plan',
  personalization: 'Personalization',
  profile: 'Profile',
  settings: 'Settings',
  help: 'Help',
}

export default function AccountDialog({ panel, account, prefs, onPref, onClose }) {
  const boxRef = useRef(null)
  // One name, saved deliberately. The field is a draft until the reader keeps
  // it, so a half-typed name never reaches the sidebar or the account.
  const [draft, setDraft] = useState(account?.name || '')
  const [saveState, setSaveState] = useState('idle')

  useEffect(() => {
    setDraft(account?.name || '')
    setSaveState('idle')
  }, [panel, account?.name])

  useEffect(() => {
    if (!panel) return undefined
    const node = boxRef.current
    node?.focus()
    const onKey = (event) => {
      if (event.key === 'Escape') {
        onClose()
        return
      }
      // Tab stays in the panel: it is the only thing on the screen while it is
      // open, and a tab that lands behind the scrim is a dead end.
      if (event.key !== 'Tab' || !node) return
      const stops = node.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )
      if (!stops.length) return
      const first = stops[0]
      const last = stops[stops.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [panel, onClose])

  if (!panel) return null

  const keepName = async () => {
    const next = draft.trim()
    if (!next || next === account?.name) return
    setSaveState('saving')
    const { error } = await supabase.auth.updateUser({ data: { full_name: next } })
    if (error) {
      setSaveState('error')
      return
    }
    setSaveState('saved')
  }

  const dirty = draft.trim() && draft.trim() !== account?.name

  return createPortal(
    <div className="docs-app dark cm-portal">
      <div className="account-scrim" onClick={onClose} aria-hidden="true" />
      <div
        className="account-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-panel-title"
        ref={boxRef}
        tabIndex={-1}
      >
        <div className="account-panel-head">
          <h2 id="account-panel-title">{TITLES[panel] || 'Account'}</h2>
          <button
            type="button"
            className="account-panel-close"
            onClick={onClose}
            aria-label="Close"
            title="Close"
          >
            <X size={16} />
          </button>
        </div>

        <div className="account-panel-body">
          {panel === 'profile' ? (
            <>
              <div className="account-identity">
                <span className="account-identity-avatar" aria-hidden="true">
                  {account?.initials || '?'}
                </span>
                <span className="account-identity-text">
                  <strong>{account?.name || 'Account'}</strong>
                  <small>{account?.email || ''}</small>
                </span>
              </div>

              <label className="account-field">
                <span>Display name</span>
                <input
                  value={draft}
                  maxLength={60}
                  placeholder="Your name"
                  onChange={(event) => {
                    setDraft(event.target.value)
                    setSaveState('idle')
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      keepName()
                    }
                  }}
                />
              </label>
              <p className="account-hint">
                This is the name at the foot of the sidebar. Your email is the one you sign in
                with, and it does not change here.
              </p>

              <div className="account-actions">
                <button
                  type="button"
                  className="account-save"
                  disabled={!dirty || saveState === 'saving'}
                  onClick={keepName}
                >
                  {saveState === 'saved' ? <Check size={14} /> : null}
                  {saveState === 'saving' ? 'Saving' : saveState === 'saved' ? 'Saved' : 'Save'}
                </button>
                {saveState === 'error' ? (
                  <span className="account-error">That did not save. Try again.</span>
                ) : null}
              </div>
            </>
          ) : null}

          {panel === 'settings' ? (
            <>
              <div className="account-setting">
                <div className="account-setting-text">
                  <strong>Pages and answer</strong>
                  <small>
                    How much of the window the document or the recording gets. The rest is the
                    conversation.
                  </small>
                </div>
                <div className="account-setting-slider">
                  <input
                    type="range"
                    min="25"
                    max="80"
                    step="1"
                    value={prefs?.split ?? 50}
                    aria-label="Pages and answer width"
                    onChange={(event) => onPref?.('split', Number(event.target.value))}
                  />
                  <output>{prefs?.split ?? 50}%</output>
                </div>
              </div>

              <div className="account-setting is-switch">
                <div className="account-setting-text">
                  <strong>Timestamps move the player</strong>
                  <small>
                    A time in an answer is a link to that moment. Turn this off to read without
                    the recording jumping.
                  </small>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(prefs?.seek)}
                  aria-label="Timestamps move the player"
                  className={`account-switch${prefs?.seek ? ' is-on' : ''}`}
                  onClick={() => onPref?.('seek', !prefs?.seek)}
                >
                  <span aria-hidden="true" />
                </button>
              </div>

              <p className="account-hint">Kept in this browser, on this device.</p>
            </>
          ) : null}

          {panel === 'help' ? (
            <>
              <p className="account-lead">
                ChronoMark reads the file you give it, then answers from it. Everything else
                follows from that one sentence.
              </p>
              <ul className="account-list">
                <li>
                  <strong>Send a document or a recording.</strong> It is read, indexed and then
                  taken out of storage after a few hours. The pages and the conversation stay.
                </li>
                <li>
                  <strong>Ask in your own words.</strong> Every claim carries the page or the
                  moment it came from, so you can check it instead of trusting it.
                </li>
                <li>
                  <strong>A question about the whole thing gets the whole thing.</strong> Ask for
                  a summary and it reads every page, not the first chapter.
                </li>
              </ul>
              <div className="account-links">
                <a href="/privacy">
                  Privacy <ArrowUpRight size={13} />
                </a>
                <a href="/terms">
                  Terms <ArrowUpRight size={13} />
                </a>
              </div>
            </>
          ) : null}

          {panel === 'upgrade' ? (
            <>
              <p className="account-lead">Paid plans are not open yet.</p>
              <p className="account-hint">
                Everything ChronoMark does today is free, so there is nothing to buy and no card
                to add. When plans open, this is where they will live: more material per account,
                and it stays longer.
              </p>
            </>
          ) : null}

          {panel === 'personalization' ? (
            <>
              <p className="account-lead">Not built yet.</p>
              <p className="account-hint">
                Answers take their shape from your file, not from a personality you set here.
                Custom instructions, the tone of a summary, how much detail an answer carries:
                those are the things this will hold, and none of them exist yet.
              </p>
            </>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  )
}
