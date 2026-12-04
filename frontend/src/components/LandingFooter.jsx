import '../styles/landingFooter.css'

/* The footer the landing page ends with, shared.

   It was written inside PulseLanding, which meant any second page that wanted it
   had to copy it, and a copy is the thing that drifts. Same markup, same links,
   one place. */

export default function LandingFooter() {
  return (
    <footer className="lv-foot">
      <div className="lv-foot-top">
        <div className="lv-foot-brand">
          <div className="lv-foot-mark">
            <img src="/cm-c-192.png" alt="" width="28" height="28" />
            <span>CHRONOMARK</span>
          </div>
          <p className="lv-foot-tagline">Find the moments that matter.</p>
          <p className="lv-foot-desc">
            Upload a paper, a deck or a lecture recording. ChronoMark reads all of it and shows you
            which page, slide or second an answer comes from.
          </p>
        </div>

        <nav className="lv-foot-cols" aria-label="Footer">
          <div className="lv-foot-col">
            <h4>Platform</h4>
            <a href="/workspaces">Video Analysis</a>
            <a href="/workspaces">Document Analysis</a>
            <a href="/workspaces">Workspace</a>
          </div>
          <div className="lv-foot-col">
            <h4>Company</h4>
            <a href="/#technology">About</a>
            <a href="/contact">Contact</a>
          </div>
          <div className="lv-foot-col">
            <h4>Legal</h4>
            <a href="/privacy">Privacy Policy</a>
            <a href="/terms">Terms of Service</a>
          </div>
        </nav>
      </div>

      <div className="lv-foot-base">
        <span>© 2026 Chronomark. All rights reserved.</span>
      </div>
    </footer>
  )
}
