import { useEffect, useState } from 'react'
import CommandPalette from './CommandPalette'
import AuthDialog from './AuthDialog'
import useAuth from '../hooks/useAuth'
import './../styles/pulseHeader.css'
import './../styles/authDialog.css'

/* The bar from the landing page, shared.

   The mark on the left with its search underneath the same hairline, the section
   pills in the middle, Sign in and the filled Sign up action on the right.

   Two modes: `fixed` floats over the plate (the landing page), `inline` takes a
   76px band in normal flow, which is exactly the height the upload and documents
   screens already reserve, so their viewport maths still add up.

   The filled action is the sign-up: it is the only thing a visitor who has just
   read the page needs. Once there is a session the same slot opens the
   workspaces instead, because signing up twice is not a thing.

   The account controls are the real ones: the dialog signs in against Supabase
   and the chip is that session, so the header and the workspaces cannot disagree
   about who is using the product. */

const NAV = [
  ['Platform', 'platform'],
  ['Technology', 'technology'],
  ['Pricing', 'pricing'],
]

// Pills that are pages, not sections of this one. They are anchors in the same
// bar so the row reads as one list, and they navigate instead of scrolling.
const NAV_PAGES = [['Contact', '/contact']]

/* Where the reading position counts as "at" a section: just under the floating
   bar, so a pill lights up when its heading reaches the top of the sheet rather
   than when the section merely appears at the bottom edge. */
const READING_LINE = 160

export default function PulseHeader({ inline = false, reloadOnBrand = false }) {
  const { session, enabled } = useAuth()
  const [dialog, setDialog] = useState(null)
  const [current, setCurrent] = useState('platform')
  // The bar gets out of the way on the way down and comes back on the way up: a
  // fixed bar over a long page otherwise sits on top of the words the reader is
  // following. The inline bar (contact, legal pages) stays put, it is in flow.
  const [hidden, setHidden] = useState(false)
  // Which page the bar is on, so the pill for that page can light up.
  const pathname = typeof window === 'undefined' ? '' : window.location.pathname

  /* Arriving from /register or /login (both are redirects now): the landing can
     be asked to open the dialog on the way in, so the address the visitor typed
     still lands them where they meant to go. */
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('auth')
    if (wanted === 'signup' || wanted === 'signin') setDialog(wanted)
  }, [])

  /* The pills follow the page, not the click: the section whose heading last
     passed the reading line is the one lit. #root is the app's scroll container,
     so the listener goes there as well as on the window. */
  useEffect(() => {
    const root = document.getElementById('root')

    const read = () => {
      // No landing sections here (the contact page, the legal pages): nothing in
      // the bar is a section, so nothing is lit. `NAV[0][1]` used to be the
      // default, which lit Platform on every page that was not the landing.
      if (!document.getElementById(NAV[0][1])) {
        setCurrent('')
        return
      }

      let found = NAV[0][1]
      NAV.forEach(([, id]) => {
        const element = document.getElementById(id)
        if (element && element.getBoundingClientRect().top <= READING_LINE) found = id
      })
      setCurrent(found)
    }

    read()
    // Capture on the document: whichever element scrolls, the pills follow it.
    document.addEventListener('scroll', read, { capture: true, passive: true })
    window.addEventListener('scroll', read, { passive: true })
    window.addEventListener('resize', read)
    root?.addEventListener('scroll', read, { passive: true })

    return () => {
      document.removeEventListener('scroll', read, { capture: true })
      window.removeEventListener('scroll', read)
      window.removeEventListener('resize', read)
      root?.removeEventListener('scroll', read)
    }
  }, [inline])

  useEffect(() => {
    if (inline) return undefined

    /* Whichever element actually scrolls. Reading one container was wrong twice:
       the app's #root, the document, and the page wrapper have each been the
       scroller at some point in this layout's life. */
    const position = (target) => {
      const candidates = [
        window.scrollY || 0,
        document.documentElement ? document.documentElement.scrollTop : 0,
        document.body ? document.body.scrollTop : 0,
      ]
      const root = document.getElementById('root')
      if (root) candidates.push(root.scrollTop)
      const page = document.querySelector('.lv')
      if (page) candidates.push(page.scrollTop)
      if (target && target !== document && typeof target.scrollTop === 'number') {
        candidates.push(target.scrollTop)
      }
      return Math.max(...candidates)
    }

    let last = position()
    let frame = 0

    const read = (target) => {
      frame = 0
      const now = position(target)
      const delta = now - last
      if (now < 80) setHidden(false)
      else if (delta > 6) setHidden(true)
      else if (delta < -6) setHidden(false)
      last = now
    }

    const onScroll = (event) => {
      const target = event.target
      if (!frame) frame = window.requestAnimationFrame(() => read(target))
    }

    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      document.removeEventListener('scroll', onScroll, { capture: true })
      window.removeEventListener('scroll', onScroll)
    }
  }, [inline])

  const goTo = (event, id) => {
    const target = document.getElementById(id)
    // A section only exists on the landing page; from another page the pill has
    // to travel there first.
    if (!target) {
      window.location.assign(`/#${id}`)
      return
    }

    event.preventDefault()
    setCurrent(id)
    window.history.replaceState(null, '', `#${id}`)

    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
  }

  return (
    <>
      <header className={`ph${inline ? ' is-inline' : ''}${hidden && !inline ? ' is-hidden' : ''}`}>
        <div className="ph-inner">
          <div className="ph-brand-wrap">
            <a
              className="ph-brand"
              href="/"
              aria-label="Chronomark"
              onClick={
                reloadOnBrand
                  ? (event) => {
                      event.preventDefault()
                      window.location.reload()
                    }
                  : undefined
              }
            >
              <span className="ph-brand-label">CHRONOMARK</span>
            </a>
            <span className="ph-brand-divider" aria-hidden="true" />
            <div className="ph-search-slot">
              <CommandPalette />
            </div>
          </div>

          <nav className="ph-nav" aria-label="Sections">
            {NAV.map(([label, id]) => (
              <a
                key={id}
                href={`#${id}`}
                className={current === id ? 'is-current' : undefined}
                aria-current={current === id ? 'true' : undefined}
                onClick={(event) => goTo(event, id)}
              >
                {label}
              </a>
            ))}
            {NAV_PAGES.map(([label, to]) => (
              <a
                key={to}
                href={to}
                className={pathname === to ? 'is-current' : undefined}
                aria-current={pathname === to ? 'page' : undefined}
              >
                {label}
              </a>
            ))}
          </nav>

          <div className="ph-actions">
            {enabled && !session && (
              <button type="button" className="ph-signin" onClick={() => setDialog('signin')}>
                Sign in
              </button>
            )}

            {/* No account chip up here. A name and a way out belong next to the
                work, at the foot of the sidebar in the workspaces, not floating
                over a landing page that is about the product. */}

            {session ? (
              <a className="ph-start" href="/workspaces">
                <span>Workspaces</span>
                <span className="material-symbols-outlined">arrow_forward</span>
              </a>
            ) : (
              <button
                type="button"
                className="ph-start ph-start-button"
                onClick={() => setDialog('signup')}
              >
                <span>Get Started</span>
                <span className="material-symbols-outlined">arrow_forward</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <AuthDialog
        open={dialog !== null}
        mode={dialog || 'signin'}
        onClose={() => setDialog(null)}
        onModeChange={setDialog}
      />
    </>
  )
}

