import { Briefcase, ListChecks, MagnifyingGlass, Target, UserCircle } from '@phosphor-icons/react'
import { AuthRequiredGate, PanelHeader } from '../../components/Ui'
import { formatDate } from '../../lib/format'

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

export default function OverviewPanel({ state }: any) {
  const {
    profile, apps, jobs, matchResults, aiStatus, automation, setTab,
    currentUser, authChecking, demoAvailable, authLoading, openAuthModal, onDemoLogin,
  } = state
  const pendingReview = automation?.pending_review_count ?? 0
  const matchValues: any[] = Object.values(matchResults || {})
  const scoreCount = matchValues.filter((match) => match?.overall_score !== undefined).length
  const completeness = profileCompleteness(profile)
  const list = apps || []
  const activeApps = list.filter((app) => !['rejected', 'withdrawn', 'failed'].includes(app.status)).length
  const interviews = list.filter((app) => app.status === 'interview').length
  const offers = list.filter((app) => app.status === 'offer').length
  const submitted = list.filter((app) => ['applied', 'assessment', 'interview', 'offer', 'rejected', 'withdrawn'].includes(app.status)).length
  const responded = list.filter((app) => ['assessment', 'interview', 'offer', 'rejected'].includes(app.status)).length
  const responseRate = submitted > 0 ? `${Math.round((responded / submitted) * 100)}%` : '—'
  const highMatches = matchValues.filter((match) => (match.overall_score || 0) >= 70).length
  const recentApps = list.slice(0, 3)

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
        <button className="stat overview-stat" type="button" onClick={() => setTab('tracker')}>
          <span className="overview-stat-icon"><ListChecks size={20} aria-hidden="true" /></span>
          <span><strong>{list.length}</strong><small>Total tracked ({activeApps} active)</small></span>
        </button>
        <button className="stat overview-stat" type="button" onClick={() => setTab('tracker')}>
          <span className="overview-stat-icon"><Target size={20} aria-hidden="true" /></span>
          <span><strong>{interviews} / {offers}</strong><small>Interviews / Offers</small></span>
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
              <span><strong>Applications</strong><small>{activeApps ? `${activeApps} active record${activeApps === 1 ? '' : 's'} in your pipeline.` : 'Save a role to begin your tracker.'}</small></span>
              <button className="btn btn-secondary btn-sm" type="button" onClick={() => setTab('tracker')}>Open tracker</button>
            </li>
            <li>
              <span><strong>Automation queue</strong><small>{pendingReview > 0 ? `${pendingReview} matched opportunity waiting for review.` : 'Schedule discovery runs with human approval.'}</small></span>
              <button className="btn btn-secondary btn-sm" type="button" onClick={() => setTab('automation')}>Review</button>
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
            <div className="readiness-row"><span>Matches viewed (≥70)</span><strong>{scoreCount} ({highMatches} strong)</strong></div>
            <div className="readiness-row"><span>Response rate</span><strong>{responseRate}</strong></div>
            <div className="readiness-row"><span>Active applications</span><strong>{activeApps}</strong></div>
            <div className="readiness-row"><span>Pending review queue</span><strong>{pendingReview}</strong></div>
          </div>
          {recentApps.length > 0 && (
            <div className="overview-recent-list">
              <p className="caption-3 muted" style={{ marginTop: 12, marginBottom: 6 }}>Recent applications</p>
              {recentApps.map((app) => (
                <div className="readiness-row" key={app.id}>
                  <span>{app.title}{app.company ? ` · ${app.company}` : ''}</span>
                  <strong>{app.status.replaceAll('_', ' ')} · {formatDate(app.updated_at)}</strong>
                </div>
              ))}
            </div>
          )}
        </article>
      </div>
    </section>
  )
}
