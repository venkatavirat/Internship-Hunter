import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, FileText, ListChecks, MagnifyingGlass, Robot, ShieldCheck, SignIn, SignOut, Target, UserCircle } from '@phosphor-icons/react'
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
import OverviewPanel from './dashboard/OverviewPanel.jsx'

const NAV_GROUPS = [
  {
    label: 'Overview',
    items: [
      { id: 'overview', label: 'Dashboard', icon: Target },
    ],
  },
  {
    label: 'Find opportunities',
    items: [
      { id: 'discover', label: 'Discover jobs', icon: MagnifyingGlass },
      { id: 'analyze', label: 'Match analysis', icon: Target },
    ],
  },
  {
    label: 'Your workspace',
    items: [
      { id: 'tracker', label: 'Applications', icon: ListChecks },
      { id: 'resume', label: 'Resume', icon: FileText },
      { id: 'profile', label: 'Career profile', icon: UserCircle },
    ],
  },
  {
    label: 'Preferences',
    items: [
      { id: 'automation', label: 'Automation', icon: Robot },
      { id: 'ai', label: 'AI & providers', icon: ShieldCheck },
    ],
  },
]

export default function DashboardPage() {
  const [tab, setTab] = useState('overview')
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
              <span className="topbar-title">Career workspace</span>
            </div>
            <div className="topbar-status">
              <span className={`pill ${state.aiStatus.cls}`}>
                <span className="dot" aria-hidden="true" />
                {state.aiStatus.label}
              </span>
              {state.health?.env && <span className="pill pill-quiet">env: {state.health.env}</span>}
              <span className="pill pill-quiet">Free-first</span>
              {state.currentUser ? (
                <>
                  <span className="pill" title={state.currentUser.email}>
                    <UserCircle size={14} aria-hidden="true" />
                    {state.currentUser.email}
                  </span>
                  <button
                    className="btn btn-quiet btn-sm"
                    type="button"
                    onClick={state.onLogout}
                    disabled={state.authLoading}
                  >
                    <SignOut size={16} aria-hidden="true" /> Sign out
                  </button>
                </>
              ) : (
                !state.authChecking && (
                  <button
                    className="btn btn-primary btn-sm"
                    type="button"
                    onClick={() => state.openAuthModal()}
                  >
                    <SignIn size={16} aria-hidden="true" /> Sign in
                  </button>
                )
              )}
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
              {NAV_GROUPS.map((group) => (
                <div className="nav-group" key={group.label}>
                  <p className="nav-group-label">{group.label}</p>
                  {group.items.map((item) => {
                    const Icon = item.icon
                    const active = tab === item.id
                    return (
                      <button key={item.id} className={`tab ${active ? 'active' : ''}`} type="button" aria-current={active ? 'page' : undefined} onClick={() => setTab(item.id)}>
                        <Icon size={19} aria-hidden="true" />
                        <span>{item.label}</span>
                      </button>
                    )
                  })}
                </div>
              ))}
            </nav>
            <div className="sidebar-note">
              <ShieldCheck size={20} aria-hidden="true" />
              <p className="caption-3">Provider keys remain on the backend. Automation queues jobs for your review.</p>
            </div>
          </aside>

          <main className="dashboard-main" id="main-content">
            {state.healthError && <ErrorMsg error={`Could not reach the backend API. Details: ${state.healthError}`} />}
            {tab === 'discover' && <DiscoverPanel state={state} />}
            {tab === 'overview' && <OverviewPanel state={state} />}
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

      {state.authModalOpen && (
        <AuthModal
          authMode={state.authMode}
          setAuthMode={state.setAuthMode}
          authEmail={state.authEmail}
          setAuthEmail={state.setAuthEmail}
          authPass={state.authPass}
          setAuthPass={state.setAuthPass}
          authError={state.authError}
          authPrompt={state.authPrompt}
          authLoading={state.authLoading}
          demoAvailable={state.demoAvailable}
          onSubmitAuth={state.onSubmitAuth}
          onDemoLogin={state.onDemoLogin}
          onClose={state.closeAuthModal}
        />
      )}
    </>
  )
}
