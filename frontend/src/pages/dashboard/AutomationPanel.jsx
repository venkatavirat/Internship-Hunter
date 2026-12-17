import { useState } from 'react'
import { ArrowsClockwise, CheckCircle, ListChecks, Pause, Play, Sparkle, Stop, XCircle } from '@phosphor-icons/react'
import { AuthRequiredGate, EmptyState, ErrorMsg, InfoMsg, PanelHeader, SuccessMsg } from '../../components/Ui.jsx'
import { formatDate } from '../../lib/format.js'

const FREQUENCY_OPTIONS = [
  { value: 'manual', label: 'Manual only (no scheduled runs)' },
  { value: 'every_6h', label: 'Every 6 hours' },
  { value: 'every_12h', label: 'Every 12 hours' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
]

const TIMEZONE_OPTIONS = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Kolkata',
  'Asia/Singapore',
]

function runStatusClass(status) {
  if (status === 'completed') return 'ok'
  if (status === 'failed' || status === 'stopped') return 'bad'
  return 'warn'
}

export default function AutomationPanel({ state }) {
  const {
    automation, automationSettings, setAutomationSettings, automationLoading, automationSaving, automationQueueActingId,
    automationErr, automationMsg, loadAutomation, onSaveAutomationSettings, onRunAutomation,
    onPauseAutomation, onResumeAutomation, onStopAutomation, onApproveAutomationItem, onDismissAutomationItem,
    currentUser, authChecking, demoAvailable, authLoading, openAuthModal, onDemoLogin, setTab,
  } = state

  const [runQueryOverride, setRunQueryOverride] = useState('')

  if (!authChecking && !currentUser) {
    return (
      <section className="dashboard-panel">
        <PanelHeader
          eyebrow="Automation"
          title="Automation control center"
          description="Configure safe discovery/evaluation automation for your account."
        />
        <AuthRequiredGate
          title="Sign in to manage personal automation"
          description="Automation settings, review queue, run history, and logs are scoped to your account."
          onSignIn={() => openAuthModal('Sign in to configure and run discovery automation.')}
          onDemoLogin={onDemoLogin}
          demoAvailable={demoAvailable}
          onBrowseDiscover={() => setTab('discover')}
          authLoading={authLoading}
        />
      </section>
    )
  }

  const s = automationSettings
  const counts = automation?.counts || {}
  const reviewQueue = automation?.review_queue || []
  const recentRuns = automation?.recent_runs || (automation?.last_run ? [automation.last_run] : [])
  const newCount = automation?.new_opportunities_count ?? 0
  const controlState = s.emergency_stop
    ? 'Emergency stop active'
    : s.paused
      ? 'Paused'
      : s.enabled
        ? `Enabled · ${FREQUENCY_OPTIONS.find((opt) => opt.value === s.schedule_frequency)?.label || s.schedule_frequency}`
        : 'Disabled'
  const canRun = s.enabled && !s.paused && !s.emergency_stop

  return (
    <section className="dashboard-panel">
      <PanelHeader
        eyebrow="Automation"
        title="Automation control center"
        description="Automated discovery scores matching internships against your profile and stages candidates for your review before adding to your tracker."
        action={<button className="btn btn-secondary btn-sm" type="button" onClick={loadAutomation} disabled={automationLoading}><ArrowsClockwise size={16} aria-hidden="true"/>Refresh</button>}
      />
      <ErrorMsg error={automationErr} />
      <SuccessMsg message={automationMsg} />
      {newCount > 0 && (
        <div className="automation-banner" role="status">
          <Sparkle size={18} aria-hidden="true" />
          <span>
            <strong>{newCount} new matched {newCount === 1 ? 'opportunity' : 'opportunities'}</strong> waiting in your review queue.
          </span>
        </div>
      )}
      <InfoMsg>{automation?.worker_note || 'Discovery & evaluation automation finds and scores opportunities against your profile. Human review is required before approving.'}</InfoMsg>

      <div className={`automation-status-card ${s.emergency_stop ? 'is-stopped' : s.paused ? 'is-paused' : s.enabled ? 'is-enabled' : ''}`}>
        <span className="automation-status-indicator" aria-hidden="true" />
        <div style={{ flex: 1 }}>
          <strong>{controlState}</strong>
          <p>
            Timezone: {s.schedule_timezone || 'UTC'} · Default query: “{s.default_query || 'software engineering intern'}”.
            No external application is ever submitted without your explicit approval.
          </p>
        </div>
      </div>

      <div className="stats" style={{ marginBottom: 16 }}>
        <div className="stat"><p className="stat-value">{counts.pending_review ?? reviewQueue.length}</p><p className="stat-label">Pending review</p></div>
        <div className="stat"><p className="stat-value">{counts.interested ?? 0}</p><p className="stat-label">Approved / Interested</p></div>
        <div className="stat"><p className="stat-value">{counts.queued ?? 0}</p><p className="stat-label">Queued</p></div>
        <div className="stat"><p className="stat-value">{counts.applied ?? 0}</p><p className="stat-label">Marked applied</p></div>
      </div>

      <div className="automation-run-bar">
        <label className="field" style={{ flex: 1, minWidth: 220 }}>
          <span className="label">Run discovery query</span>
          <input
            value={runQueryOverride}
            onChange={(e) => setRunQueryOverride(e.target.value)}
            placeholder={s.default_query || 'software engineering intern'}
            maxLength={100}
          />
        </label>
        <div className="btn-row" style={{ alignSelf: 'flex-end' }}>
          <button
            className="btn btn-primary"
            type="button"
            onClick={() => onRunAutomation(runQueryOverride)}
            disabled={automationSaving || !canRun}
            title={!canRun ? 'Enable and resume automation below to run discovery' : 'Run discovery now'}
          >
            <Play size={16} aria-hidden="true" />
            {automationSaving ? 'Running...' : 'Run now'}
          </button>
          <button className="btn btn-secondary" type="button" onClick={onPauseAutomation} disabled={automationSaving || s.paused}><Pause size={16} aria-hidden="true" />Pause</button>
          <button className="btn btn-secondary" type="button" onClick={onResumeAutomation} disabled={automationSaving || (!s.paused && !s.emergency_stop)}><Play size={16} aria-hidden="true" />Resume</button>
          <button className="btn btn-danger" type="button" onClick={onStopAutomation} disabled={automationSaving}><Stop size={16} aria-hidden="true" />Emergency stop</button>
        </div>
      </div>

      <div className="result-block" style={{ marginTop: 18 }}>
        <div className="automation-section-header">
          <div>
            <p className="section-title">Discovered opportunity review queue ({reviewQueue.length})</p>
            <p className="caption-3 muted">Approve promising roles to move them into your Application Tracker, or dismiss roles you do not want.</p>
          </div>
          <button className="btn btn-secondary btn-sm" type="button" onClick={() => setTab('tracker')}>
            Open tracker
          </button>
        </div>

        {reviewQueue.length === 0 ? (
          <EmptyState icon={ListChecks} title="No pending opportunities in queue">
            Enable automation, save your matching criteria, and click Run now to evaluate free-source internships against your profile.
          </EmptyState>
        ) : (
          <div className="automation-queue-list">
            {reviewQueue.map((item) => {
              const acting = automationQueueActingId === item.id
              return (
                <article key={item.id} className="job-card automation-queue-card">
                  <div className="automation-queue-top">
                    <div>
                      <h4 className="body-4" style={{ margin: 0 }}>{item.title}</h4>
                      <p className="caption-3 muted" style={{ margin: '4px 0 0' }}>
                        {item.company || 'Company listed in source'} · {item.location || 'Unspecified location'} · Source: {item.source || 'discovery'}
                      </p>
                    </div>
                    <div className="btn-row" style={{ gap: 6 }}>
                      {item.match_score !== null && item.match_score !== undefined && (
                        <span className={`pill ${item.match_score >= 70 ? 'ok' : item.match_score >= 45 ? 'info' : 'warn'}`}>
                          {item.match_score}/100 match
                        </span>
                      )}
                      <span className="pill">{item.analysis_mode === 'ai' ? 'AI + rules' : 'Rule-based'}</span>
                    </div>
                  </div>

                  {item.selection_reason && (
                    <p className="body-6" style={{ margin: '8px 0 6px' }}>
                      <strong>Why selected:</strong> {item.selection_reason}
                    </p>
                  )}

                  {(item.matched_skills?.length > 0 || item.missing_skills?.length > 0) && (
                    <div className="automation-skill-row">
                      {item.matched_skills?.slice(0, 5).map((sk) => (
                        <span key={`m-${sk}`} className="pill ok">+ {sk}</span>
                      ))}
                      {item.missing_skills?.slice(0, 3).map((sk) => (
                        <span key={`x-${sk}`} className="pill warn">Gap: {sk}</span>
                      ))}
                    </div>
                  )}

                  <div className="btn-row" style={{ marginTop: 10 }}>
                    <button
                      className="btn btn-primary btn-sm"
                      type="button"
                      disabled={acting}
                      onClick={() => onApproveAutomationItem(item.id, 'interested')}
                    >
                      <CheckCircle size={16} aria-hidden="true" />
                      {acting ? 'Working...' : 'Approve to Tracker'}
                    </button>
                    <button
                      className="btn btn-secondary btn-sm"
                      type="button"
                      disabled={acting}
                      onClick={() => onApproveAutomationItem(item.id, 'applied')}
                    >
                      Mark Applied
                    </button>
                    {item.url && (
                      <a
                        className="btn btn-secondary btn-sm"
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Open posting
                      </a>
                    )}
                    <button
                      className="btn btn-secondary btn-sm"
                      type="button"
                      disabled={acting}
                      onClick={() => onDismissAutomationItem(item.id)}
                    >
                      <XCircle size={16} aria-hidden="true" />
                      Dismiss
                    </button>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </div>

      <form onSubmit={onSaveAutomationSettings} className="profile-form" style={{ marginTop: 22 }}>
        <fieldset className="automation-section">
          <legend>Schedule &amp; discovery preferences</legend>
          <div className="grid-2">
            <label className="field">
              <span className="label">Default search query</span>
              <input
                value={s.default_query || ''}
                onChange={(e) => setAutomationSettings((v) => ({ ...v, default_query: e.target.value }))}
                placeholder="software engineering intern"
                maxLength={120}
              />
            </label>
            <label className="field">
              <span className="label">Schedule frequency</span>
              <select
                value={s.schedule_frequency || 'daily'}
                onChange={(e) => setAutomationSettings((v) => ({ ...v, schedule_frequency: e.target.value }))}
              >
                {FREQUENCY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="label">Schedule timezone</span>
              <select
                value={TIMEZONE_OPTIONS.includes(s.schedule_timezone) ? s.schedule_timezone : 'UTC'}
                onChange={(e) => setAutomationSettings((v) => ({ ...v, schedule_timezone: e.target.value }))}
              >
                {TIMEZONE_OPTIONS.map((tz) => (
                  <option key={tz} value={tz}>{tz}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="label">Daily discovery limit</span>
              <input
                type="number"
                min="1"
                max="50"
                value={s.daily_limit}
                onChange={(e) => setAutomationSettings((v) => ({ ...v, daily_limit: Number(e.target.value || 1) }))}
              />
            </label>
          </div>
        </fieldset>

        <fieldset className="automation-section">
          <legend>Matching criteria</legend>
          <div className="grid-2">
            <label className="field">
              <span className="label">Minimum match score (0–100)</span>
              <input
                type="number"
                min="0"
                max="100"
                value={s.min_match_score}
                onChange={(e) => setAutomationSettings((v) => ({ ...v, min_match_score: Number(e.target.value || 0) }))}
              />
            </label>
            <label className="field">
              <span className="label">Allowed locations</span>
              <input
                value={s.allowed_locations}
                onChange={(e) => setAutomationSettings((v) => ({ ...v, allowed_locations: e.target.value }))}
                placeholder="Remote, Bengaluru"
              />
              <span className="field-help">Comma-separated; blank allows any location.</span>
            </label>
            <label className="field">
              <span className="label">Allowed roles</span>
              <input
                value={s.allowed_roles}
                onChange={(e) => setAutomationSettings((v) => ({ ...v, allowed_roles: e.target.value }))}
                placeholder="intern, backend, data"
              />
              <span className="field-help">Comma-separated keywords; blank allows any matching role.</span>
            </label>
            <label className="field">
              <span className="label">Excluded companies</span>
              <input
                value={s.excluded_companies}
                onChange={(e) => setAutomationSettings((v) => ({ ...v, excluded_companies: e.target.value }))}
                placeholder="Company A, Company B"
              />
            </label>
          </div>
        </fieldset>

        <fieldset className="automation-section">
          <legend>Review &amp; safety</legend>
          <div className="grid-2">
            <label className="field">
              <span className="label">Run mode</span>
              <select value={s.mode} onChange={(e) => setAutomationSettings((v) => ({ ...v, mode: e.target.value }))}>
                <option value="manual_review_only">Manual review only (safe default)</option>
                <option value="mock">Mock/local automation only</option>
              </select>
            </label>
            <label className="automation-toggle">
              <input
                type="checkbox"
                checked={!!s.enabled}
                onChange={(e) => setAutomationSettings((v) => ({ ...v, enabled: e.target.checked }))}
              />
              <span>
                <strong>Enable automated discovery &amp; review staging</strong>
                <small>Stages matches in your review queue. Never auto-submits externally.</small>
              </span>
            </label>
          </div>
        </fieldset>

        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={automationSaving}>
            {automationSaving ? 'Saving...' : 'Save automation settings'}
          </button>
        </div>
      </form>

      <div className="result-block" style={{ marginTop: 20 }}>
        <p className="section-title">Run history</p>
        {recentRuns.length > 0 ? (
          <div className="results">
            {recentRuns.map((run) => (
              <div key={run.id} className="job-card automation-run-row">
                <div className="automation-queue-top">
                  <div className="btn-row" style={{ gap: 8 }}>
                    <span className={`pill ${runStatusClass(run.status)}`}>{run.status}</span>
                    <span className="caption-3 muted">Run #{run.id} · {run.kind}</span>
                  </div>
                  <span className="caption-3 muted">{formatDate(run.created_at)}</span>
                </div>
                <p className="body-6" style={{ margin: '6px 0 0' }}>
                  Discovered {run.discovered}, evaluated {run.evaluated}, queued {run.queued}, failed {run.failed}. {run.message}
                </p>
              </div>
            ))}
          </div>
        ) : (
          <p className="body-6 muted">No runs recorded yet.</p>
        )}
      </div>

      <div className="result-block" style={{ marginTop: 18 }}>
        <p className="section-title">Recent logs</p>
        <div className="results">
          {(automation?.recent_logs || []).slice(0, 12).map((log) => (
            <div key={log.id} className="job-card">
              <p className="caption-3 muted">{formatDate(log.created_at)} · {log.level} · {log.event}</p>
              <p className="body-6">{log.message}</p>
            </div>
          ))}
          {(!automation?.recent_logs || automation.recent_logs.length === 0) && (
            <p className="body-6 muted">No logs yet.</p>
          )}
        </div>
      </div>
    </section>
  )
}
