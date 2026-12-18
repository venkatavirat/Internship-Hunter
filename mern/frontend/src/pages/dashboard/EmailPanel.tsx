import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ArrowClockwise, CheckCircle, Envelope, Link, ShieldCheck, Trash, XCircle } from '@phosphor-icons/react'
import { AuthRequiredGate, EmptyState, ErrorMsg, InfoMsg, PanelHeader, SuccessMsg } from '../../components/Ui'
import { formatDate } from '../../lib/format'

const FREQUENCY_OPTIONS = [
  { value: 'manual', label: 'Manual only' },
  { value: 'every_6h', label: 'Every 6 hours' },
  { value: 'every_12h', label: 'Every 12 hours' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
]

const CLASSIFICATIONS = [
  { value: 'application_confirmation', label: 'Application confirmation' },
  { value: 'application_received', label: 'Application received' },
  { value: 'assessment_invitation', label: 'Assessment invitation' },
  { value: 'interview_invitation', label: 'Interview invitation' },
  { value: 'shortlisted', label: 'Shortlisted' },
  { value: 'offer', label: 'Offer' },
  { value: 'rejection', label: 'Rejection' },
  { value: 'information_request', label: 'Information request' },
  { value: 'application_update', label: 'Application update (review)' },
]

const STATUS_OPTIONS = [
  { value: '', label: 'Use status inferred from classification' },
  { value: 'interested', label: 'Interested' },
  { value: 'preparing', label: 'Preparing' },
  { value: 'applied', label: 'Applied' },
  { value: 'application_received', label: 'Application Received' },
  { value: 'assessment', label: 'Assessment' },
  { value: 'interview', label: 'Interview' },
  { value: 'shortlisted', label: 'Shortlisted' },
  { value: 'offer', label: 'Offer' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'withdrawn', label: 'Withdrawn' },
  { value: 'no_response', label: 'No Response' },
]

function classificationLabel(value) {
  return CLASSIFICATIONS.find((item) => item.value === value)?.label || String(value || 'unrelated').replaceAll('_', ' ')
}

function pillClassForStatus(status) {
  if (status === 'processed' || status === 'completed' || status === 'connected') return 'ok'
  if (status === 'failed' || status === 'error') return 'bad'
  if (status === 'needs_review' || status === 'skipped' || status === 'running') return 'warn'
  return 'info'
}

function reviewPayload(item, classification, overrideStatus, targetAppId) {
  const payload: any = {
    action: targetAppId ? 'reassign' : 'accept',
    apply_status: true,
  }
  if (targetAppId) payload.application_id = Number(targetAppId)
  if (classification && classification !== item.classification) payload.override_classification = classification
  if (overrideStatus) payload.override_status = overrideStatus
  return payload
}

function ReviewCard({ item, apps, busy, onAction }) {
  const extracted = item.extracted || {}
  const [classification, setClassification] = useState(item.classification || 'application_update')
  const [overrideStatus, setOverrideStatus] = useState('')
  const [targetAppId, setTargetAppId] = useState('')
  const acting = busy === `message:${item.id}`

  useEffect(() => {
    setClassification(item.classification || 'application_update')
  }, [item.id, item.classification])

  return (
    <article className="job-card email-review-card">
      <div className="email-review-top">
        <div>
          <p className="caption-3 muted">{formatDate(item.received_at)} · {item.provider} · {item.sender || 'Unknown sender'}</p>
          <h4 className="body-4" style={{ margin: '4px 0' }}>{item.subject || '(no subject)'}</h4>
          <p className="body-6 muted" style={{ margin: 0 }}>{item.reason}</p>
        </div>
        <div className="btn-row" style={{ gap: 6 }}>
          <span className={`pill ${item.confidence >= 0.8 ? 'ok' : 'warn'}`}>{Math.round((item.confidence || 0) * 100)}% confidence</span>
          <span className="pill">{classificationLabel(item.classification)}</span>
        </div>
      </div>

      {item.snippet && <p className="body-6 email-snippet">{item.snippet}</p>}

      <div className="grid-3" style={{ marginTop: 10 }}>
        <div className="field">
          <label htmlFor={`review-class-${item.id}`}>Classification</label>
          <select id={`review-class-${item.id}`} value={classification} onChange={(e) => setClassification(e.target.value)}>
            {CLASSIFICATIONS.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`review-status-${item.id}`}>Status override</label>
          <select id={`review-status-${item.id}`} value={overrideStatus} onChange={(e) => setOverrideStatus(e.target.value)}>
            {STATUS_OPTIONS.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`review-app-${item.id}`}>Link to application</label>
          <select id={`review-app-${item.id}`} value={targetAppId} onChange={(e) => setTargetAppId(e.target.value)}>
            <option value="">Auto-match or create new</option>
            {(apps || []).map((app) => (
              <option key={app.id} value={app.id}>
                #{app.id} · {app.title}{app.company ? ` — ${app.company}` : ''} ({app.status})
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="email-extracted-row">
        {extracted.company && <span className="pill info">Company: {extracted.company}</span>}
        {extracted.title && <span className="pill info">Role: {extracted.title}</span>}
        {extracted.platform && <span className="pill">Platform: {extracted.platform}</span>}
        {extracted.job_url && (
          <a className="pill text-link" href={extracted.job_url} target="_blank" rel="noopener noreferrer">Open job link</a>
        )}
      </div>

      <div className="btn-row" style={{ marginTop: 12 }}>
        <button
          className="btn btn-primary btn-sm"
          type="button"
          disabled={acting}
          onClick={() => onAction(item.id, reviewPayload(item, classification, overrideStatus, targetAppId))}
        >
          <CheckCircle size={16} aria-hidden="true" />
          {acting ? 'Applying...' : targetAppId ? 'Link to selected application' : 'Accept into tracker'}
        </button>
        <button
          className="btn btn-secondary btn-sm"
          type="button"
          disabled={acting}
          onClick={() => onAction(item.id, { action: 'dismiss' })}
        >
          <XCircle size={16} aria-hidden="true" />
          Dismiss
        </button>
      </div>
    </article>
  )
}

export default function EmailPanel({ state }: any) {
  const {
    emailOverview, emailLoading, emailErr, emailMsg, emailBusy, loadEmailOverview,
    onConnectEmail, onSyncEmailAccount, onSyncAllEmails, onDisconnectEmail, onEmailMessageAction, onSaveEmailSettings,
    apps, currentUser, authChecking, demoAvailable, authLoading, openAuthModal, onDemoLogin, setTab,
  } = state
  const [searchParams] = useSearchParams()
  const [pendingDisconnect, setPendingDisconnect] = useState(null)
  const [syncEnabled, setSyncEnabled] = useState(false)
  const [syncFrequency, setSyncFrequency] = useState('every_6h')

  const oauthConnected = searchParams.get('email_connected')
  const oauthError = searchParams.get('email_error')

  useEffect(() => {
    if (emailOverview) {
      setSyncEnabled(Boolean(emailOverview.email_sync_enabled))
      setSyncFrequency(emailOverview.email_sync_frequency || 'every_6h')
    }
  }, [emailOverview])

  const providers = emailOverview?.providers || []
  const accounts = emailOverview?.accounts || []
  const reviewQueue = emailOverview?.review_queue || []
  const recentMessages = emailOverview?.recent_messages || []
  const recentRuns = emailOverview?.recent_runs || []
  const connectedCount = accounts.filter((a) => a.status === 'connected').length

  if (!authChecking && !currentUser) {
    return (
      <section className="dashboard-panel">
        <PanelHeader
          eyebrow="Email sync"
          title="External application email sync"
          description="Connect read-only email access to bring external applications, assessments, interviews, and offers into your tracker."
        />
        <AuthRequiredGate
          title="Sign in to connect an email account"
          description="Connected accounts, OAuth tokens, synchronized messages, and the review queue are private to your account."
          onSignIn={() => openAuthModal('Sign in to connect a read-only email account.')}
          onDemoLogin={onDemoLogin}
          demoAvailable={demoAvailable}
          onBrowseDiscover={() => setTab('discover')}
          authLoading={authLoading}
        />
      </section>
    )
  }

  async function handleSettingsSubmit(event) {
    event.preventDefault()
    await onSaveEmailSettings(syncEnabled, syncFrequency)
  }

  return (
    <section className="dashboard-panel">
      <PanelHeader
        eyebrow="Email sync"
        title="External application email sync"
        description="Connect read-only Gmail or Outlook accounts. Deterministic parsing finds confirmations, assessments, interviews, offers, and rejections; medium-confidence messages wait for review."
        action={
          <div className="btn-row">
            <button className="btn btn-primary btn-sm" type="button" onClick={onSyncAllEmails} disabled={emailBusy === 'sync:all' || connectedCount === 0}>
              <ArrowClockwise size={16} aria-hidden="true" />
              {emailBusy === 'sync:all' ? 'Syncing...' : 'Sync all accounts'}
            </button>
            <button className="btn btn-secondary btn-sm" type="button" onClick={loadEmailOverview} disabled={emailLoading}>
              <ArrowClockwise size={16} aria-hidden="true" />
              {emailLoading ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>
        }
      />

      <ErrorMsg error={emailErr} />
      <SuccessMsg message={emailMsg} />
      {oauthConnected && <SuccessMsg message="Email account connected. Click Sync now to read recent application emails." />}
      {oauthError && <ErrorMsg error={`Email connection failed: ${oauthError}`} />}
      <InfoMsg>
        Read-only access is requested. Internship Hunter never requests your email password, never sends or deletes mail, encrypts OAuth tokens at rest, and treats email contents as untrusted data. No email content is sent to AI providers. Scheduled sync uses the external cron workflow because Vercel serverless functions do not keep an in-process scheduler alive.
      </InfoMsg>

      {emailLoading && !emailOverview && (
        <div className="skeleton-list" aria-hidden="true">
          {[0, 1, 2].map((index) => (
            <div className="skeleton-row" key={index}>
              <span className="skeleton-line skeleton-title" />
              <span className="skeleton-line skeleton-meta" />
            </div>
          ))}
        </div>
      )}

      {emailOverview && (
        <>
          <div className="email-provider-grid">
            {providers.map((provider) => {
              const connecting = emailBusy === `connect:${provider.provider}`
              return (
                <article className="result-card email-provider-card" key={provider.provider}>
                  <div className="automation-queue-top">
                    <div>
                      <h3 className="title-2" style={{ marginBottom: 4 }}>{provider.label}</h3>
                      <p className="caption-3 muted">OAuth 2.0 · Read-only · Multiple accounts supported</p>
                    </div>
                    <span className={`pill ${provider.configured ? 'ok' : 'warn'}`}>
                      {provider.configured ? 'Configured' : 'Not configured'}
                    </span>
                  </div>
                  <p className="body-6" style={{ margin: '10px 0' }}>{provider.permissions_explanation}</p>
                  <p className="caption-3 muted">Scopes: {provider.scopes.join(' · ')}</p>
                  {!provider.configured && <p className="field-help">{provider.setup_hint}</p>}
                  {provider.configured && !provider.encryption_ready && <p className="field-help">Set EMAIL_TOKEN_ENCRYPTION_KEY on the backend before connecting accounts.</p>}
                  <div className="btn-row" style={{ marginTop: 10 }}>
                    <button
                      className="btn btn-primary btn-sm"
                      type="button"
                      disabled={!provider.configured || !provider.encryption_ready || connecting}
                      onClick={() => onConnectEmail(provider.provider)}
                    >
                      <Link size={16} aria-hidden="true" />
                      {connecting ? 'Redirecting...' : `Connect ${provider.label}`}
                    </button>
                  </div>
                </article>
              )
            })}
          </div>

          <div className="result-block" style={{ marginTop: 20 }}>
            <p className="section-title">Connected accounts ({accounts.length})</p>
            {accounts.length === 0 ? (
              <EmptyState icon={Envelope} title="No email accounts connected">
                Configure a provider above, then connect Gmail or Outlook. Without OAuth client credentials, the connection stays disabled instead of faking a connection.
              </EmptyState>
            ) : (
              <div className="results">
                {accounts.map((account) => {
                  const busySync = emailBusy === `sync:${account.id}`
                  const busyDisconnect = emailBusy === `disconnect:${account.id}`
                  const confirming = pendingDisconnect === account.id
                  return (
                    <article className="job-card email-account-card" key={account.id}>
                      <div className="automation-queue-top">
                        <div>
                          <h4 className="body-4" style={{ margin: 0 }}>{account.email_address || 'Email account'}</h4>
                          <p className="caption-3 muted" style={{ margin: '4px 0 0' }}>
                            {account.provider === 'gmail' ? 'Gmail' : 'Outlook / Microsoft 365'} · Connected {formatDate(account.connected_at)}
                          </p>
                        </div>
                        <span className={`pill ${pillClassForStatus(account.status)}`}>{account.status}</span>
                      </div>
                      <p className="caption-3 muted" style={{ marginTop: 8 }}>
                        Last successful sync: {account.last_sync_at ? formatDate(account.last_sync_at) : 'Never'} · Last attempt: {account.last_attempt_at ? formatDate(account.last_attempt_at) : 'Never'}
                      </p>
                      {account.last_error && <p className="message error body-6" role="alert">{account.last_error}</p>}
                      <div className="btn-row" style={{ marginTop: 10 }}>
                        <button className="btn btn-primary btn-sm" type="button" disabled={busySync || account.status === 'disconnected'} onClick={() => onSyncEmailAccount(account.id)}>
                          <ArrowClockwise size={16} aria-hidden="true" />
                          {busySync ? 'Syncing...' : 'Sync now'}
                        </button>
                        {account.status !== 'disconnected' && (
                          confirming ? (
                            <>
                              <button className="btn btn-danger btn-sm" type="button" disabled={busyDisconnect} onClick={() => { setPendingDisconnect(null); onDisconnectEmail(account.id) }}>
                                <Trash size={16} aria-hidden="true" /> {busyDisconnect ? 'Disconnecting...' : 'Confirm disconnect'}
                              </button>
                              <button className="btn btn-quiet btn-sm" type="button" onClick={() => setPendingDisconnect(null)} disabled={busyDisconnect}>Cancel</button>
                            </>
                          ) : (
                            <button className="btn btn-secondary btn-sm" type="button" disabled={busyDisconnect} onClick={() => setPendingDisconnect(account.id)}>
                              <Trash size={16} aria-hidden="true" /> Disconnect
                            </button>
                          )
                        )}
                      </div>
                    </article>
                  )
                })}
              </div>
            )}
          </div>

          <form className="result-card email-settings-card" onSubmit={handleSettingsSubmit} style={{ marginTop: 18 }}>
            <h3 className="title-2" style={{ marginBottom: 8 }}>Scheduled email synchronization</h3>
            <p className="body-6 muted">Scheduled sync runs through the GitHub Actions cron workflow and only fetches accounts with automation enabled. Paused or emergency-stopped automation is respected.</p>
            <div className="grid-2" style={{ marginTop: 12 }}>
              <label className="automation-toggle">
                <input type="checkbox" checked={syncEnabled} onChange={(e) => setSyncEnabled(e.target.checked)} />
                <span>
                  <strong>Enable scheduled email sync</strong>
                  <small>Incremental sync with duplicate protection and retry handling.</small>
                </span>
              </label>
              <label className="field">
                <span className="label">Synchronization frequency</span>
                <select value={syncFrequency} onChange={(e) => setSyncFrequency(e.target.value)}>
                  {FREQUENCY_OPTIONS.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                </select>
              </label>
            </div>
            <div className="form-actions">
              <button className="btn btn-primary btn-sm" type="submit" disabled={emailBusy === 'settings'}>
                {emailBusy === 'settings' ? 'Saving...' : 'Save email sync settings'}
              </button>
            </div>
          </form>

          <div className="result-block" style={{ marginTop: 22 }}>
            <div className="automation-section-header">
              <div>
                <p className="section-title">Review queue ({reviewQueue.length})</p>
                <p className="caption-3 muted">Medium-confidence detections need your decision. Correct the classification, choose a status, or link to an existing application.</p>
              </div>
              <button className="btn btn-secondary btn-sm" type="button" onClick={() => setTab('tracker')}>Open tracker</button>
            </div>
            {reviewQueue.length === 0 ? (
              <EmptyState icon={ShieldCheck} title="Review queue is clear">
                Medium-confidence emails will appear here instead of creating or changing applications automatically.
              </EmptyState>
            ) : (
              <div className="results">
                {reviewQueue.map((item) => (
                  <ReviewCard key={item.id} item={item} apps={apps} busy={emailBusy} onAction={onEmailMessageAction} />
                ))}
              </div>
            )}
          </div>

          <div className="result-block" style={{ marginTop: 22 }}>
            <p className="section-title">Recent detected emails</p>
            {recentMessages.length === 0 ? (
              <p className="body-6 muted">No synchronized emails yet.</p>
            ) : (
              <div className="results">
                {recentMessages.slice(0, 15).map((item) => (
                  <article className="job-card email-message-row" key={item.id}>
                    <div className="automation-queue-top">
                      <div>
                        <p className="caption-3 muted">{formatDate(item.received_at)} · {item.sender || 'Unknown sender'}</p>
                        <h4 className="body-4" style={{ margin: '4px 0' }}>{item.subject || '(no subject)'}</h4>
                      </div>
                      <div className="btn-row" style={{ gap: 6 }}>
                        <span className={`pill ${item.status === 'processed' ? 'ok' : item.status === 'duplicate' ? 'info' : 'warn'}`}>{item.status.replaceAll('_', ' ')}</span>
                        <span className="pill">{classificationLabel(item.classification)}</span>
                        <span className="pill">{Math.round((item.confidence || 0) * 100)}%</span>
                      </div>
                    </div>
                    {item.application_id && <p className="caption-3 muted" style={{ marginTop: 6 }}>Linked to application #{item.application_id}</p>}
                    {item.duplicate_of_id && <p className="caption-3 muted" style={{ marginTop: 6 }}>Duplicate of message #{item.duplicate_of_id} — no new application created.</p>}
                  </article>
                ))}
              </div>
            )}
          </div>

          <div className="result-block" style={{ marginTop: 22 }}>
            <p className="section-title">Synchronization history</p>
            {recentRuns.length === 0 ? (
              <p className="body-6 muted">No sync runs recorded yet.</p>
            ) : (
              <div className="results">
                {recentRuns.map((run) => (
                  <article className="job-card email-run-row" key={run.id}>
                    <div className="automation-queue-top">
                      <div className="btn-row" style={{ gap: 8 }}>
                        <span className={`pill ${pillClassForStatus(run.status)}`}>{run.status}</span>
                        <span className="caption-3 muted">Run #{run.id} · {run.kind}</span>
                      </div>
                      <span className="caption-3 muted">{formatDate(run.created_at)}</span>
                    </div>
                    <p className="body-6" style={{ margin: '6px 0 0' }}>
                      Fetched {run.fetched}, created {run.created_apps}, updated {run.updated_apps}, review {run.review_items}, duplicates {run.duplicates}, ignored {run.ignored}, failed {run.failed}. {run.message}
                    </p>
                  </article>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  )
}
