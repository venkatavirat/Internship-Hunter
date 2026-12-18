import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import Brand from './Brand'

const SECTION_LINKS = [
  { label: 'Features', hash: '#features' },
  { label: 'How it works', hash: '#how-it-works' },
  { label: 'FAQ', hash: '#faq' },
]

export default function SiteHeader() {
  const [menuOpen, setMenuOpen] = useState(false)
  const location = useLocation()

  useEffect(() => {
    setMenuOpen(false)
  }, [location.pathname, location.hash])

  useEffect(() => {
    if (!menuOpen) return undefined
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [menuOpen])

  return (
    <header className="site-header">
      <div className="site-nav container" aria-label="Primary navigation">
        <Brand compact />

        <nav className="desktop-nav" aria-label="Page sections">
          {SECTION_LINKS.map((item) => (
            <Link
              key={item.hash}
              to={`/${item.hash}`}
              className={`nav-link title-4 ${location.hash === item.hash ? 'is-current' : ''}`}
              aria-current={location.hash === item.hash ? 'location' : undefined}
            >
              {item.label}
            </Link>
          ))}
          <Link
            to="/app"
            className={`nav-link title-4 ${location.pathname === '/app' ? 'is-current' : ''}`}
            aria-current={location.pathname === '/app' ? 'page' : undefined}
          >
            Workspace
          </Link>
        </nav>

        <Link className="btn btn-primary btn-sm nav-cta" to="/app">Open workspace</Link>

        <button
          type="button"
          className={`menu-toggle ${menuOpen ? 'is-open' : ''}`}
          aria-expanded={menuOpen}
          aria-controls="site-mobile-menu"
          aria-label={menuOpen ? 'Close menu' : 'Open menu'}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <span className="menu-toggle-lines" aria-hidden="true">
            <span />
            <span />
          </span>
        </button>
      </div>

      <div id="site-mobile-menu" className={`site-menu ${menuOpen ? 'is-open' : ''}`} aria-hidden={!menuOpen}>
        <nav className="site-menu-inner" aria-label="Mobile navigation">
          {SECTION_LINKS.map((item, index) => (
            <Link
              key={item.hash}
              to={`/${item.hash}`}
              className="site-menu-link heading-5"
              style={{ '--stagger': index } as React.CSSProperties}
              tabIndex={menuOpen ? 0 : -1}
              onClick={() => setMenuOpen(false)}
            >
              {item.label}
            </Link>
          ))}
          <Link
            to="/app"
            className="site-menu-link heading-5"
            style={{ '--stagger': SECTION_LINKS.length } as React.CSSProperties}
            tabIndex={menuOpen ? 0 : -1}
            onClick={() => setMenuOpen(false)}
          >
            Workspace
          </Link>
          <Link
            to="/app"
            className="btn btn-primary site-menu-cta"
            style={{ '--stagger': SECTION_LINKS.length + 1 } as React.CSSProperties}
            tabIndex={menuOpen ? 0 : -1}
            onClick={() => setMenuOpen(false)}
          >
            Open workspace
          </Link>
        </nav>
      </div>
    </header>
  )
}
