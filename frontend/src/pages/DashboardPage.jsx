import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, FileText, ListChecks, MagnifyingGlass, Robot, ShieldCheck, Target, UserCircle } from '@phosphor-icons/react'
import AuthModal from '../components/AuthModal.jsx'
import Brand from '../components/Brand.jsx'
import { ErrorMsg } from '../components/Ui.jsx'
import { useDashboardState } from '../hooks/useDashboardState.js'
import AnalyzePanel from './dashboard/AnalyzePanel.jsx'
import DiscoverPanel from './dashboard/DiscoverPanel.jsx'
import ProfilePanel from './dashboard/ProfilePanel.jsx'
import ResumePanel from './dashboard/ResumePanel.jsx'
import TrackerPanel from './dashboard/TrackerPanel.jsx'
import AutomationPanel from './dashboard/AutomationPanel.jsx'
import AIStatusPanel from './dashboard/AIStatusPanel.jsx'

const TABS = [
  { id: 'discover', label: 'Discover', icon: MagnifyingGlass },
  { id: 'analyze', label: 'Analyze Match', icon: Target },
  { id: 'resume', label: 'Resume Assist', icon: FileText },
  { id: 'tracker', label: 'Tracker', icon: ListChecks },
  { id: 'automation', label: 'Automation', icon: Robot },
  { id: 'ai', label: 'AI Status', icon: ShieldCheck },
  { id: 'profile', label: 'Profile', icon: UserCircle },
]

export default function DashboardPage() {
  const [tab, setTab] = useState('discover')
  const state = useDashboardState(setTab)

  return (
    <>
      <a className="skip-link" href="#main-content">Skip to content</a>
      <div className="dashboard-shell">
        <header className="dashboard-topbar">
          <div className="container topbar-inner">
            <div className="topbar-identity">
              <Brand compact to="/app" />
              <span className="topbar-divider" aria-hidden="true" />
              <h1 className="heading-6 topbar-title">AI Internship Hunter</h1>
            </div>
            <div className="topbar-status">
              <span className={`pill ${state.aiStatus.cls}`}>
                <span className="dot" aria-hidden="true" />
                {state.aiStatus.label}
              </span>
              {state.health?.env && <span className="pill pill-quiet">env: {state.health.env}</span>}
              <Link className="btn btn-quiet btn-sm" to="/">
                <ArrowLeft size={16} aria-hidden="true" /> Back to site
              </Link>
            </div>
          </div>
        </header>

        <div className="container dashboard-body">
          <aside className="dashboard-sidebar">
            <p className="caption-3 sidebar-label">Workspace</p>
            <nav className="tab-nav" aria-label="Workspace sections">
              {TABS.map((item) => {
                const Icon = item.icon
                const active = tab === item.id
                return (
                  <button key={item.id} className={`tab ${active ? 'active' : ''}`} type="button" aria-current={active ? 'page' : undefined} onClick={() => setTab(item.id)}>
                    <Icon size={20} aria-hidden="true" />
                    {item.label}
                  </button>
                )
              })}
            </nav>
            <div className="sidebar-note">
              <ShieldCheck size={20} aria-hidden="true" />
              <p className="caption-3">Credentials stay in this tab. Provider keys stay on the backend.</p>
            </div>
          </aside>

          <main className="dashboard-main" id="main-content">
            {state.healthError && <ErrorMsg error={`Could not reach the backend API. Details: ${state.healthError}`} />}
            {tab === 'discover' && <DiscoverPanel state={state} />}
            {tab === 'analyze' && <AnalyzePanel state={state} />}
            {tab === 'resume' && <ResumePanel state={state} />}
            {tab === 'tracker' && <TrackerPanel state={state} />}
            {tab === 'automation' && <AutomationPanel state={state} />}
            {tab === 'ai' && <AIStatusPanel state={state} />}
            {tab === 'profile' && <ProfilePanel state={state} />}
          </main>
        </div>

        <footer className="dashboard-footer container">
          <p className="caption-3">AI suggestions are advisory. Verify all claims before applying.</p>
          <nav className="footer-links" aria-label="Footer navigation">
            <Link className="caption-3" to="/privacy">Privacy</Link>
            <Link className="caption-3" to="/terms">Terms</Link>
          </nav>
        </footer>
      </div>

      {state.authRequired && (
        <AuthModal authUser={state.authUser} setAuthUser={state.setAuthUser} authPass={state.authPass} setAuthPass={state.setAuthPass} authError={state.authError} authLoading={state.authLoading} onSubmitAuth={state.onSubmitAuth} />
      )}
    </>
  )
}
