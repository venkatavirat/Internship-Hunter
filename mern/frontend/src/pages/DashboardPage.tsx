import { useCallback, useEffect, useRef } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Envelope, FileText, ListChecks, MagnifyingGlass, Robot, ShieldCheck, SignIn, SignOut, SquaresFour, Target, UserCircle } from '@phosphor-icons/react'
import AuthModal from '../components/AuthModal'
import Brand from '../components/Brand'
import { ErrorMsg } from '../components/Ui'
import { useDashboardState } from '../hooks/useDashboardState'
import { useRealtime } from '../hooks/useRealtime'
import AnalyzePanel from './dashboard/AnalyzePanel'
import DiscoverPanel from './dashboard/DiscoverPanel'
import ProfilePanel from './dashboard/ProfilePanel'
import ResumePanel from './dashboard/ResumePanel'
import TrackerPanel from './dashboard/TrackerPanel'
import AutomationPanel from './dashboard/AutomationPanel'
import EmailPanel from './dashboard/EmailPanel'
import AIStatusPanel from './dashboard/AIStatusPanel'
import OverviewPanel from './dashboard/OverviewPanel'

const NAV_GROUPS = [
  {
    label: 'Overview',
    items: [
      { id: 'overview', label: 'Dashboard', icon: SquaresFour },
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
      { id: 'emails', label: 'Email sync', icon: Envelope },
      { id: 'automation', label: 'Automation', icon: Robot },
      { id: 'ai', label: 'AI & providers', icon: ShieldCheck },
    ],
  },
]

const VALID_TABS = new Set(NAV_GROUPS.flatMap((group) => group.items.map((item) => item.id)))

export default function DashboardPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const rawTab = searchParams.get('tab') || 'overview'
  const tab = VALID_TABS.has(rawTab) ? rawTab : 'overview'
  const mainRef = useRef(null)

  const setTab = useCallback((nextTab) => {
    const resolved = VALID_TABS.has(nextTab) ? nextTab : 'overview'
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      if (resolved === 'overview') next.delete('tab')
      else next.set('tab', resolved)
      return next
    }, { replace: false })
  }, [setSearchParams])

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' })
  }, [tab])

  const state = useDashboardState(setTab)
  useRealtime(Boolean(state.currentUser), {
    'application:created': () => { void state.loadApps({ silent: true }) },
    'application:updated': () => { void state.loadApps({ silent: true }) },
    'application:deleted': () => { void state.loadApps({ silent: true }) },
    'applications:imported': () => { void state.loadApps({ silent: true }) },
    'automation:started': () => { void state.loadAutomation() },
    'automation:completed': () => { void state.loadAutomation(); void state.loadApps({ silent: true }) },
    'automation:failed': () => { void state.loadAutomation() },
    'email:sync_completed': () => { void state.loadEmailOverview(); void state.loadApps({ silent: true }); void state.loadAutomation() },
  })
  const pendingReviewCount = state.automation?.pending_review_count ?? 0
  const emailReviewCount = state.emailOverview?.needs_review_count ?? 0
  const activeAppsCount = (state.apps || []).filter((a) => !['rejected', 'withdrawn', 'failed'].includes(a.status)).length

  function navBadge(id) {
    if (id === 'automation' && pendingReviewCount > 0) return pendingReviewCount
    if (id === 'emails' && emailReviewCount > 0) return emailReviewCount
    if (id === 'tracker' && activeAppsCount > 0) return activeAppsCount
    return 0
  }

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
                  <span className="pill topbar-user-pill" title={state.currentUser.email}>
                    <UserCircle size={14} aria-hidden="true" />
                    <span className="topbar-user-email">{state.currentUser.email}</span>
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
                    const badge = navBadge(item.id)
                    return (
                      <button key={item.id} className={`tab ${active ? 'active' : ''}`} type="button" aria-current={active ? 'page' : undefined} onClick={() => setTab(item.id)}>
                        <Icon size={19} aria-hidden="true" />
                        <span className="tab-label">{item.label}</span>
                        {badge > 0 && <span className="sidebar-badge" aria-label={`${badge} items`}>{badge}</span>}
                      </button>
                    )
                  })}
                </div>
              ))}
            </nav>
            <div className="sidebar-note">
              <ShieldCheck size={20} aria-hidden="true" />
              <p className="caption-3">Provider keys remain on the backend. Automation stages roles for your review.</p>
            </div>
          </aside>

          <main className="dashboard-main" id="main-content" ref={mainRef}>
            {state.healthError && <ErrorMsg error={`Could not reach the backend API. Details: ${state.healthError}`} />}
            {tab === 'discover' && <DiscoverPanel state={state} />}
            {tab === 'overview' && <OverviewPanel state={state} />}
            {tab === 'analyze' && <AnalyzePanel state={state} />}
            {tab === 'resume' && <ResumePanel state={state} />}
            {tab === 'tracker' && <TrackerPanel state={state} />}
            {tab === 'emails' && <EmailPanel state={state} />}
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
