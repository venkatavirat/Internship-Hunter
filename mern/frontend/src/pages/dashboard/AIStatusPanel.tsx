import { ArrowsClockwise, CheckCircle, WarningCircle, XCircle } from '@phosphor-icons/react'
import { AuthRequiredGate, ErrorMsg, InfoMsg, PanelHeader } from '../../components/Ui'
import { formatDate } from '../../lib/format'

function statusBadge(state) {
  if (state === 'available') return { icon: CheckCircle, cls: 'ok', label: 'Available (verified)' }
  if (state === 'unconfigured') return { icon: XCircle, cls: 'bad', label: 'Not configured' }
  if (state === 'disabled') return { icon: WarningCircle, cls: 'warn', label: 'Disabled by policy' }
  if (state === 'rate_limited' || state === 'quota_exceeded' || state === 'circuit_open') return { icon: WarningCircle, cls: 'warn', label: state.replace('_', ' ') }
  return { icon: WarningCircle, cls: 'warn', label: 'Unverified / not yet used' }
}

export default function AIStatusPanel({ state }: any) {
  const {
    aiStatusDetail: data, aiStatusLoading, aiStatusErr, loadAiStatus,
    currentUser, authChecking, demoAvailable, authLoading, openAuthModal, onDemoLogin, setTab,
  } = state

  if (!authChecking && !currentUser) {
    return (
      <section className="dashboard-panel">
        <PanelHeader
          eyebrow="AI status"
          title="Free AI provider status"
          description="View non-secret provider availability, daily free-tier limits, and diagnostics."
        />
        <AuthRequiredGate
          title="Sign in to inspect AI provider diagnostics"
          description="Provider diagnostics and usage metrics are available once signed in. Public Job Discovery remains open without signing in."
          onSignIn={() => openAuthModal('Sign in to view AI provider configuration and usage status.')}
          onDemoLogin={onDemoLogin}
          demoAvailable={demoAvailable}
          onBrowseDiscover={() => setTab('discover')}
          authLoading={authLoading}
        />
      </section>
    )
  }
  const providers: any = data?.providers || {}
  const usage: any = data?.usage || {}

  return (
    <section className="dashboard-panel">
      <PanelHeader
        eyebrow="AI status"
        title="Free AI provider status"
        description="Shows non-secret provider status only. A provider is marked available only after a successful request; core workflows continue to work without provider credentials."
        action={<button className="btn btn-secondary btn-sm" type="button" onClick={loadAiStatus} disabled={aiStatusLoading}><ArrowsClockwise size={16}/>Refresh</button>}
      />
      <ErrorMsg error={aiStatusErr} />
      {data?.notes && <InfoMsg>{data.notes}</InfoMsg>}
      {data?.policy_error && <ErrorMsg error={`Policy: ${data.policy_error}`} />}

      <div className="stats" style={{marginBottom:16}}>
        <div className="stat"><p className="stat-value">{data?.primary_provider || 'none'}</p><p className="stat-label">Primary provider</p></div>
        <div className="stat"><p className="stat-value">{data?.fallback_provider || 'none'}</p><p className="stat-label">Fallback</p></div>
        <div className="stat"><p className="stat-value">{usage.requests ?? 0}</p><p className="stat-label">Requests today</p></div>
        <div className="stat"><p className="stat-value">₹0</p><p className="stat-label">Paid spend ceiling</p></div>
      </div>

      <div className="results" style={{marginBottom:16}}>
        {Object.entries(providers as Record<string, any>).map(([name, p]) => {
          const badge = statusBadge(p.state)
          const Icon = badge.icon
          return (
            <article key={name} className="job-card">
              <div className="job-card-head" style={{display:'flex',justifyContent:'space-between',gap:12,alignItems:'flex-start'}}>
                <div>
                  <h3 className="title-2" style={{ margin: 0, textTransform: 'capitalize' }}>{name}</h3>
                  <div className="btn-row" style={{ marginTop: 6, gap: 6 }}>
                    <span className={`pill ${p.configured ? 'ok' : 'pill-quiet'}`}>{p.configured ? 'Configured' : 'No key set'}</span>
                    <span className={`pill ${p.enabled ? 'info' : 'pill-quiet'}`}>{p.enabled ? 'Enabled' : 'Disabled'}</span>
                    <span className={`pill ${p.verified ? 'ok' : 'warn'}`}>{p.verified ? 'Verified working' : 'Not yet tested'}</span>
                  </div>
                </div>
                <span className={`pill ${badge.cls}`}><Icon size={14} aria-hidden="true"/> {badge.label}</span>
              </div>
              <div className="job-meta caption-3" style={{marginTop:8,display:'flex',flexWrap:'wrap',gap:12}}>
                <span>Local usage: {p.local_daily?.requests ?? 0}/{p.local_daily?.limit ?? 0} (remaining {p.local_daily?.remaining ?? 0})</span>
                <span>Provider quota: {p.provider_quota || 'not exposed'}</span>
              </div>
              {p.last_success_at && <p className="body-6" style={{marginTop:8}}>Last success: {p.last_success_model} · {p.last_success_task} · {formatDate(p.last_success_at)}</p>}
              {p.last_error && <p className="body-6 muted" style={{marginTop:6}}>Last error (sanitized): {p.last_error} {p.last_error_at ? `(${formatDate(p.last_error_at)})` : ''}</p>}
              {Array.isArray(p.models) && p.models.length > 0 && <p className="caption-3 muted" style={{marginTop:8}}>Allowlisted free models: {p.models.join(', ')}</p>}
            </article>
          )
        })}
        {Object.keys(providers).length === 0 && !aiStatusLoading && <p className="body-6 muted">No AI status loaded yet.</p>}
      </div>

      <div className="result-block">
        <p className="section-title">Recent failures / fallbacks (sanitized)</p>
        <div className="results">
          {(data?.recent_errors || []).slice(0,8).map((e: any, i: number) => (
            <div key={i} className="job-card"><p className="caption-3 muted">{formatDate(e.at)} · {e.provider} · {e.model} · {e.task} · {e.outcome}</p><p className="body-6">{e.detail || 'No detail'}</p></div>
          ))}
          {(!data?.recent_errors || data.recent_errors.length === 0) && <p className="body-6 muted">No recent failures recorded.</p>}
        </div>
      </div>
    </section>
  )
}
