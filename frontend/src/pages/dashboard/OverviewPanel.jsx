import { Briefcase, ListChecks, MagnifyingGlass, Target, UserCircle } from '@phosphor-icons/react'
import { AuthRequiredGate, PanelHeader } from '../../components/Ui.jsx'

function profileCompleteness(profile) {
  const fields = [
    profile.name,
    profile.email,
    profile.location,
    profile.education,
    profile.skills,
    profile.interests,
    profile.resume_text,
  ]
  const completed = fields.filter((value) => String(value || '').trim()).length
  return Math.round((completed / fields.length) * 100)
}

export default function OverviewPanel({ state }) {
  const {
    profile, apps, jobs, matchResults, aiStatus, setTab,
    currentUser, authChecking, demoAvailable, authLoading, openAuthModal, onDemoLogin,
  } = state
  const scoreCount = Object.values(matchResults || {}).filter((match) => match?.overall_score !== undefined).length
  const completeness = profileCompleteness(profile)
  const activeApps = (apps || []).filter((app) => !['rejected', 'failed'].includes(app.status)).length
  const highMatches = Object.values(matchResults || {}).filter((match) => (match.overall_score || 0) >= 70).length

  return (
    <section className="dashboard-panel overview-panel">
      <PanelHeader
        eyebrow="Overview"
        title={currentUser ? `Welcome back` : 'Internship Hunter workspace'}
        description={currentUser
          ? `Signed in as ${currentUser.email}. Keep your profile, discovery, matches, and application activity moving in one workspace.`
          : 'Browse public internships in Discover right away, or sign in to unlock Job Fit analysis, your saved profile, resume tailoring, and application tracking.'}
      />

      {!authChecking && !currentUser && (
        <AuthRequiredGate
          title="Sign in to unlock your personal workspace"
          description="Job Discovery works without an account. Sign in, create an account, or use the local dev demo account to save your profile, run Job Fit analysis, and track applications."
          onSignIn={() => openAuthModal()}
          onDemoLogin={onDemoLogin}
          demoAvailable={demoAvailable}
          onBrowseDiscover={() => setTab('discover')}
          authLoading={authLoading}
        />
      )}

      <div className="stats overview-stats">
        <button className="stat overview-stat" type="button" onClick={() => setTab('profile')}>
          <span className="overview-stat-icon"><UserCircle size={20} aria-hidden="true" /></span>
          <span><strong>{completeness}%</strong><small>Profile complete</small></span>
        </button>
        <button className="stat overview-stat" type="button" onClick={() => setTab('discover')}>
          <span className="overview-stat-icon"><MagnifyingGlass size={20} aria-hidden="true" /></span>
          <span><strong>{jobs?.length || 0}</strong><small>Visible opportunities</small></span>
        </button>
        <button className="stat overview-stat" type="button" onClick={() => setTab('analyze')}>
          <span className="overview-stat-icon"><Target size={20} aria-hidden="true" /></span>
          <span><strong>{scoreCount}</strong><small>Matches viewed</small></span>
        </button>
        <button className="stat overview-stat" type="button" onClick={() => setTab('tracker')}>
          <span className="overview-stat-icon"><ListChecks size={20} aria-hidden="true" /></span>
          <span><strong>{activeApps}</strong><small>Active applications</small></span>
        </button>
      </div>

      <div className="overview-grid">
        <article className="overview-card">
          <div className="overview-card-heading">
            <div><p className="eyebrow">Next actions</p><h3>Build a stronger search</h3></div>
            <Briefcase size={22} aria-hidden="true" />
          </div>
          <ul className="overview-action-list">
            <li>
              <span><strong>Profile evidence</strong><small>{completeness < 100 ? 'Complete the fields used by matching and downloads.' : 'Your saved profile is ready for matching.'}</small></span>
              <button className="btn btn-secondary btn-sm" type="button" onClick={() => setTab('profile')}>Review</button>
            </li>
            <li>
              <span><strong>Discovery</strong><small>Search a role, skill, location, or custom keyword.</small></span>
              <button className="btn btn-primary btn-sm" type="button" onClick={() => setTab('discover')}>Explore</button>
            </li>
            <li>
              <span><strong>Applications</strong><small>{activeApps ? `${activeApps} active record${activeApps === 1 ? '' : 's'} need attention.` : 'Save a role to begin your tracker.'}</small></span>
              <button className="btn btn-secondary btn-sm" type="button" onClick={() => setTab('tracker')}>Open tracker</button>
            </li>
          </ul>
        </article>

        <article className="overview-card">
          <div className="overview-card-heading">
            <div><p className="eyebrow">Workspace status</p><h3>Current readiness</h3></div>
            <Target size={22} aria-hidden="true" />
          </div>
          <div className="overview-readiness">
            <div className="readiness-row"><span>AI provider</span><strong>{aiStatus?.label || 'Checking backend'}</strong></div>
            <div className="readiness-row"><span>Strong matches viewed</span><strong>{highMatches}</strong></div>
            <div className="readiness-row"><span>Tracked applications</span><strong>{apps?.length || 0}</strong></div>
            <div className="readiness-row"><span>Visible listings</span><strong>{jobs?.length || 0}</strong></div>
          </div>
        </article>
      </div>
    </section>
  )
}
