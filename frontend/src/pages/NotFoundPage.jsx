import { ArrowLeft, ArrowRight, MagnifyingGlass } from '@phosphor-icons/react'
import { Link } from 'react-router-dom'
import SiteFooter from '../components/SiteFooter.jsx'
import SiteHeader from '../components/SiteHeader.jsx'

export default function NotFoundPage() {
  return (
    <>
      <a className="skip-link" href="#main-content">Skip to content</a>
      <SiteHeader />
      <main id="main-content" className="not-found container">
        <div className="not-found-card">
          <span className="not-found-icon" aria-hidden="true"><MagnifyingGlass size={32} /></span>
          <p className="eyebrow caption-3">404</p>
          <h1 className="heading-2">This page is not here.</h1>
          <p className="body-3">
            The link may be out of date. You can return to the overview or open the workspace directly.
          </p>
          <div className="not-found-actions">
            <Link className="btn btn-primary" to="/">
              <ArrowLeft size={20} aria-hidden="true" /> Back to overview
            </Link>
            <Link className="btn btn-secondary" to="/app">
              Open workspace <ArrowRight size={20} aria-hidden="true" />
            </Link>
          </div>
        </div>
      </main>
      <SiteFooter />
    </>
  )
}
