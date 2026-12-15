import { Link } from 'react-router-dom'
import Brand from './Brand.jsx'

const REPOSITORY = 'https://github.com/venkatavirat/Internship-Hunter'

export default function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="container footer-inner">
        <div className="footer-top">
          <Brand compact />
          <p className="caption-2 footer-note-text">AI suggestions are advisory. Verify every claim before applying.</p>
        </div>
        <nav className="footer-links" aria-label="Footer navigation">
          <Link className="caption-2" to="/privacy">Privacy</Link>
          <Link className="caption-2" to="/terms">Terms</Link>
          <a className="caption-2" href={REPOSITORY} target="_blank" rel="noreferrer">Source code</a>
          <Link className="caption-2" to="/app">Workspace</Link>
        </nav>
        <p className="caption-3 footer-copyright">© {new Date().getFullYear()} Internship Hunter</p>
      </div>
    </footer>
  )
}
