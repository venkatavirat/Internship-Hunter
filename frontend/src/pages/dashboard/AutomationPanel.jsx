import { Play, Pause, Stop, ArrowsClockwise } from '@phosphor-icons/react'
import { AuthRequiredGate, ErrorMsg, InfoMsg, PanelHeader, SuccessMsg } from '../../components/Ui.jsx'
import { formatDate } from '../../lib/format.js'

export default function AutomationPanel({ state }) {
  const {
    automation, automationSettings, setAutomationSettings, automationLoading, automationSaving,
    automationErr, automationMsg, loadAutomation, onSaveAutomationSettings, onRunAutomation,
    onPauseAutomation, onResumeAutomation, onStopAutomation,
    currentUser, authChecking, demoAvailable, authLoading, openAuthModal, onDemoLogin, setTab,
  } = state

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
          description="Automation settings, run history, and logs are scoped to your account."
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
  const controlState = s.emergency_stop
    ? 'Emergency stop active'
    : s.paused
      ? 'Paused'
      : s.enabled
        ? 'Enabled · human review'
        : 'Disabled'
  const canRun = s.enabled && !s.paused && !s.emergency_stop

  return (
    <section className="dashboard-panel">
      <PanelHeader
        eyebrow="Automation"
        title="Automation control center"
        description="Configure safe discovery/evaluation automation. Real external auto-submit is restricted to permitted flows; this build never bypasses CAPTCHA/OTP/anti-bot or submits unverified applications."
        action={<button className="btn btn-secondary btn-sm" type="button" onClick={loadAutomation} disabled={automationLoading}><ArrowsClockwise size={16}/>Refresh</button>}
      />
      <ErrorMsg error={automationErr} />
      <SuccessMsg message={automationMsg} />
      <InfoMsg>{automation?.worker_note || 'Cloud-safe discovery/evaluation runs are available. Browser auto-submit requires a local permitted/mock flow and explicit verification.'}</InfoMsg>

      <div className={`automation-status-card ${s.emergency_stop ? 'is-stopped' : s.paused ? 'is-paused' : s.enabled ? 'is-enabled' : ''}`}>
        <span className="automation-status-indicator" aria-hidden="true" />
        <div>
          <strong>{controlState}</strong>
          <p>Runs discover and evaluate opportunities for your review. This workspace does not submit applications.</p>
        </div>
      </div>

      <div className="stats" style={{marginBottom:16}}>
        <div className="stat"><p className="stat-value">{counts.saved ?? 0}</p><p className="stat-label">Saved</p></div>
        <div className="stat"><p className="stat-value">{counts.queued ?? 0}</p><p className="stat-label">Queued</p></div>
        <div className="stat"><p className="stat-value">{counts.manual_review ?? 0}</p><p className="stat-label">Manual review</p></div>
        <div className="stat"><p className="stat-value">{counts.applied ?? 0}</p><p className="stat-label">Marked applied</p></div>
      </div>

      <form onSubmit={onSaveAutomationSettings} className="profile-form">
        <fieldset className="automation-section">
          <legend>Matching criteria</legend>
          <div className="grid-2">
            <label className="field"><span className="label">Daily discovery limit</span><input type="number" min="1" max="50" value={s.daily_limit} onChange={e=>setAutomationSettings(v=>({...v,daily_limit:Number(e.target.value||1)}))} /></label>
            <label className="field"><span className="label">Minimum match score</span><input type="number" min="0" max="100" value={s.min_match_score} onChange={e=>setAutomationSettings(v=>({...v,min_match_score:Number(e.target.value||0)}))} /></label>
            <label className="field"><span className="label">Allowed locations</span><input value={s.allowed_locations} onChange={e=>setAutomationSettings(v=>({...v,allowed_locations:e.target.value}))} placeholder="Remote, Bengaluru" /><span className="field-help">Separate values with commas.</span></label>
            <label className="field"><span className="label">Allowed roles</span><input value={s.allowed_roles} onChange={e=>setAutomationSettings(v=>({...v,allowed_roles:e.target.value}))} placeholder="intern, backend, data" /><span className="field-help">Separate values with commas.</span></label>
            <label className="field full-width"><span className="label">Excluded companies</span><input value={s.excluded_companies} onChange={e=>setAutomationSettings(v=>({...v,excluded_companies:e.target.value}))} placeholder="Company A" /></label>
          </div>
        </fieldset>
        <fieldset className="automation-section">
          <legend>Review and safety</legend>
          <div className="grid-2">
            <label className="field"><span className="label">Run mode</span>
              <select value={s.mode} onChange={e=>setAutomationSettings(v=>({...v,mode:e.target.value}))}>
                <option value="manual_review_only">Manual review only (safe default)</option>
                <option value="mock">Mock/local automation only</option>
              </select>
            </label>
            <label className="automation-toggle">
              <input type="checkbox" checked={!!s.enabled} onChange={e=>setAutomationSettings(v=>({...v,enabled:e.target.checked}))} />
              <span><strong>Enable scheduled discovery</strong><small>Does not authorize application submission.</small></span>
            </label>
          </div>
        </fieldset>
        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={automationSaving}>{automationSaving?'Saving...':'Save settings'}</button>
          <button className="btn btn-secondary" type="button" onClick={onRunAutomation} disabled={automationSaving || !canRun}><Play size={16}/>Run discovery/evaluation</button>
          <button className="btn btn-secondary" type="button" onClick={onPauseAutomation} disabled={automationSaving}><Pause size={16}/>Pause</button>
          <button className="btn btn-secondary" type="button" onClick={onResumeAutomation} disabled={automationSaving}><Play size={16}/>Resume</button>
          <button className="btn btn-danger" type="button" onClick={onStopAutomation} disabled={automationSaving}><Stop size={16}/>Emergency stop</button>
        </div>
      </form>

      <div className="result-block" style={{marginTop:16}}>
        <p className="section-title">Last run</p>
        {automation?.last_run ? (
          <p className="body-6">#{automation.last_run.id} {automation.last_run.status} — discovered {automation.last_run.discovered}, evaluated {automation.last_run.evaluated}, queued {automation.last_run.queued}, failed {automation.last_run.failed}. {automation.last_run.message} ({formatDate(automation.last_run.created_at)})</p>
        ) : <p className="body-6 muted">No runs yet.</p>}
      </div>

      <div className="result-block">
        <p className="section-title">Recent logs</p>
        <div className="results">
          {(automation?.recent_logs||[]).slice(0,10).map(log => (
            <div key={log.id} className="job-card"><p className="caption-3 muted">{formatDate(log.created_at)} · {log.level} · {log.event}</p><p className="body-6">{log.message}</p></div>
          ))}
          {(!automation?.recent_logs || automation.recent_logs.length===0) && <p className="body-6 muted">No logs yet.</p>}
        </div>
      </div>
    </section>
  )
}
