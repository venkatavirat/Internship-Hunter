import { ArrowsClockwise, CheckCircle, ListChecks, Plus, Trash, X } from '@phosphor-icons/react'
import { useEffect, useMemo, useState } from 'react'
import { api } from '../../api.js'
import { AuthRequiredGate, EmptyState, ErrorMsg, PanelHeader, SuccessMsg } from '../../components/Ui.jsx'
import { formatDate } from '../../lib/format.js'

const PRIMARY_STATUSES = [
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

const LEGACY_STATUSES = [
  { value: 'saved', label: 'Saved (legacy)' },
  { value: 'queued', label: 'Queued (legacy)' },
  { value: 'manual_review', label: 'Manual review (legacy)' },
  { value: 'failed', label: 'Failed (legacy)' },
]

const ALL_STATUSES = [...PRIMARY_STATUSES, ...LEGACY_STATUSES]
const STATUS_MAP = new Map(ALL_STATUSES.map((s) => [s.value, s.label]))
const INACTIVE_STATUSES = new Set(['rejected', 'withdrawn', 'failed'])
const PAGE_SIZE = 10

function statusLabel(value) {
  return STATUS_MAP.get(value) || String(value || '').replaceAll('_', ' ')
}

function statusPillClass(value) {
  if (value === 'offer') return 'ok'
  if (['interview', 'assessment', 'applied', 'application_received', 'shortlisted'].includes(value)) return 'info'
  if (['rejected', 'failed'].includes(value)) return 'bad'
  return 'warn'
}

function normalizeStage(value) {
  if (value === 'saved' || value === 'queued' || value === 'manual_review') return 'interested'
  if (value === 'failed') return 'rejected'
  return value || 'interested'
}

function todayIso() {
  const now = new Date()
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, 10)
}

const emptyManualForm = {
  title: '',
  company: '',
  location: '',
  url: '',
  status: 'interested',
  source: '',
  applied_date: '',
  deadline_date: '',
  follow_up_date: '',
  next_action: '',
  employment_type: '',
  salary_text: '',
  resume_used: '',
  recruiter_name: '',
  recruiter_email: '',
  interview_date: '',
  assessment_deadline: '',
  cover_letter: '',
  notes: '',
}

const EDITABLE_FIELDS = [
  'title', 'company', 'location', 'url', 'status', 'source', 'applied_date', 'deadline_date',
  'follow_up_date', 'follow_up_done', 'next_action', 'employment_type', 'salary_text',
  'resume_used', 'recruiter_name', 'recruiter_email', 'interview_date', 'assessment_deadline',
  'match_score', 'cover_letter', 'notes', 'job_description',
]

function toDetailForm(app) {
  const form = {}
  for (const field of EDITABLE_FIELDS) {
    const value = app?.[field]
    form[field] = value === null || value === undefined ? (field === 'follow_up_done' ? false : field === 'match_score' ? '' : '') : value
  }
  return form
}

function buildDetailPatch(form, original) {
  const patch = {}
  for (const field of EDITABLE_FIELDS) {
    let next = form[field]
    const prev = original?.[field]
    if (field === 'match_score') {
      next = next === '' || next === null || next === undefined ? null : Number(next)
      const prevValue = prev === null || prev === undefined ? null : Number(prev)
      if (next !== prevValue) patch[field] = next
    } else if (field === 'follow_up_done') {
      if (Boolean(next) !== Boolean(prev)) patch[field] = Boolean(next)
    } else if (String(next ?? '') !== String(prev ?? '')) {
      patch[field] = next ?? ''
    }
  }
  return patch
}

function StatusSelect({ value, onChange, disabled, label }) {
  return (
    <select className="status-select body-6" value={value} onChange={onChange} disabled={disabled} aria-label={label}>
      <optgroup label="Application stages">
        {PRIMARY_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
      </optgroup>
      <optgroup label="Legacy stages">
        {LEGACY_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
      </optgroup>
    </select>
  )
}

function ImportPanel({ onClose, onImported, currentUser }) {
  const [file, setFile] = useState(null)
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  async function runImport(dryRun) {
    if (!file) {
      setError('Choose a CSV file first.')
      return
    }
    setBusy(dryRun ? 'preview' : 'commit')
    setError('')
    setMessage('')
    try {
      const data = await api.importApplicationsCsv(file, dryRun)
      setPreview(data)
      if (dryRun) {
        setMessage(`Preview ready: ${data.valid_rows} valid, ${data.skipped_duplicates} duplicate, ${data.error_rows} invalid of ${data.total_rows} rows. Nothing was saved yet.`)
      } else {
        setMessage(`Import complete: ${data.created} created, ${data.skipped_duplicates} duplicates skipped, ${data.error_rows} invalid rows.`)
        await onImported()
      }
    } catch (err) {
      setError(err.message || 'CSV import failed.')
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="result-card tracker-import-card">
      <div className="automation-section-header">
        <div>
          <h3 className="title-2" style={{ marginBottom: 4 }}>Import external applications from CSV</h3>
          <p className="body-6 muted">Supported columns: title (required), company, location, url, status, source, applied_date, deadline_date, follow_up_date, next_action, employment_type, salary_text, resume_used, cover_letter, recruiter_name, recruiter_email, interview_date, assessment_deadline, match_score, notes, job_description. Dates use YYYY-MM-DD. Maximum 1,000 rows / 1 MB.</p>
        </div>
        <button className="btn btn-quiet btn-sm" type="button" onClick={onClose}>Close</button>
      </div>
      {!currentUser && <p className="body-6 muted">Sign in to import applications.</p>}
      <div className="tracker-import-controls">
        <label className="field" style={{ flex: 1, minWidth: 220 }}>
          <span className="label">CSV file</span>
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={(event) => {
              setFile(event.target.files?.[0] || null)
              setPreview(null)
              setError('')
              setMessage('')
            }}
          />
        </label>
        <div className="btn-row">
          <button className="btn btn-secondary btn-sm" type="button" disabled={!file || !!busy} onClick={() => runImport(true)}>
            {busy === 'preview' ? 'Checking...' : 'Preview import'}
          </button>
          <button className="btn btn-primary btn-sm" type="button" disabled={!file || !!busy || !preview || preview.dry_run === false} onClick={() => runImport(false)}>
            {busy === 'commit' ? 'Importing...' : 'Import valid rows'}
          </button>
        </div>
      </div>
      {error && <ErrorMsg error={error} />}
      {message && <SuccessMsg message={message} />}
      {preview && (
        <div className="import-preview">
          <div className="stats" style={{ marginBottom: 12 }}>
            <div className="stat"><p className="stat-value">{preview.total_rows}</p><p className="stat-label">Total rows</p></div>
            <div className="stat"><p className="stat-value">{preview.valid_rows}</p><p className="stat-label">Valid</p></div>
            <div className="stat"><p className="stat-value">{preview.skipped_duplicates}</p><p className="stat-label">Duplicates skipped</p></div>
            <div className="stat"><p className="stat-value">{preview.error_rows}</p><p className="stat-label">Invalid rows</p></div>
            {!preview.dry_run && <div className="stat"><p className="stat-value">{preview.created}</p><p className="stat-label">Created</p></div>}
          </div>
          <div className="table-wrap">
            <table className="tracker-table">
              <thead>
                <tr><th scope="col">Row</th><th scope="col">Action</th><th scope="col">Role / Company</th><th scope="col">Status</th><th scope="col">Validation</th></tr>
              </thead>
              <tbody>
                {preview.rows.slice(0, 60).map((row) => (
                  <tr key={`${row.row_number}-${row.action}`}>
                    <td>{row.row_number}</td>
                    <td><span className={`pill ${row.action === 'create' ? 'ok' : row.action === 'error' ? 'bad' : 'warn'}`}>{row.action.replaceAll('_', ' ')}</span></td>
                    <td>{row.data?.title || '—'}{row.data?.company ? ` · ${row.data.company}` : ''}</td>
                    <td>{row.data?.status ? statusLabel(row.data.status) : '—'}</td>
                    <td>{row.errors?.length ? row.errors.join(' ') : row.duplicate_existing ? `Already tracked as #${row.existing_application_id}` : 'OK'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.rows.length > 60 && <p className="caption-3 muted">Showing first 60 of {preview.rows.length} rows.</p>}
        </div>
      )}
    </div>
  )
}

export default function TrackerPanel({ state }) {
  const {
    apps, appsLoading, appsErr, appsMsg, setAppsMsg, updatingAppId,
    loadApps, setApps, createManualApplication, updateApp, deleteApp, pendingDeleteId, setPendingDeleteId,
    currentUser, authChecking, demoAvailable, authLoading, openAuthModal, onDemoLogin, setTab,
  } = state

  const [stats, setStats] = useState(null)
  const [statsErr, setStatsErr] = useState('')
  const [viewMode, setViewMode] = useState('table')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [companyFilter, setCompanyFilter] = useState('')
  const [sourceFilter, setSourceFilter] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [sortBy, setSortBy] = useState('updated_desc')
  const [page, setPage] = useState(1)
  const [addOpen, setAddOpen] = useState(false)
  const [addForm, setAddForm] = useState(emptyManualForm)
  const [addBusy, setAddBusy] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [detailId, setDetailId] = useState(null)
  const [detail, setDetail] = useState(null)
  const [detailForm, setDetailForm] = useState({})
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailErr, setDetailErr] = useState('')
  const [detailSaving, setDetailSaving] = useState(false)
  const [detailConfirmDelete, setDetailConfirmDelete] = useState(false)
  const [detailMsg, setDetailMsg] = useState('')

  useEffect(() => {
    setDetailId(null)
    setDetail(null)
    setDetailForm({})
    setDetailErr('')
    setDetailMsg('')
    setStats(null)
    setStatsErr('')
    setPendingDeleteId(null)
  }, [currentUser?.id, setPendingDeleteId])

  useEffect(() => {
    if (!currentUser) return undefined
    let active = true
    api.applicationStats()
      .then((data) => { if (active) { setStats(data); setStatsErr('') } })
      .catch((error) => { if (active) setStatsErr(error.message || 'Could not load application statistics.') })
    return () => { active = false }
  }, [apps, currentUser])

  const today = todayIso()

  const followUps = useMemo(() => {
    return (apps || [])
      .filter((app) => app.follow_up_date && !app.follow_up_done && !INACTIVE_STATUSES.has(app.status))
      .map((app) => ({ ...app, overdue: String(app.follow_up_date).slice(0, 10) < today }))
      .sort((a, b) => (a.follow_up_date || '').localeCompare(b.follow_up_date || ''))
  }, [apps, today])

  const uniqueSources = useMemo(() => {
    const values = new Set()
    for (const app of apps || []) {
      const source = (app.source || '').trim()
      if (source) values.add(source)
    }
    return [...values].sort((a, b) => a.localeCompare(b))
  }, [apps])

  const stageCounts = useMemo(() => {
    const map = {}
    for (const item of apps || []) {
      const key = normalizeStage(item.status)
      map[key] = (map[key] || 0) + 1
    }
    return map
  }, [apps])

  const visibleApps = useMemo(() => {
    const needle = search.trim().toLowerCase()
    const companyNeedle = companyFilter.trim().toLowerCase()
    const filtered = (apps || []).filter((app) => {
      const statusMatch = !statusFilter
        || (statusFilter === 'interested'
          ? ['interested', 'saved', 'queued', 'manual_review'].includes(app.status)
          : app.status === statusFilter)
      const textMatch = !needle || [
        app.title, app.company, app.location, app.notes, app.url, app.source,
        app.next_action, app.recruiter_name, app.recruiter_email,
      ].some((value) => String(value || '').toLowerCase().includes(needle))
      const companyMatch = !companyNeedle || String(app.company || '').toLowerCase().includes(companyNeedle)
      const sourceMatch = !sourceFilter || String(app.source || '').toLowerCase() === sourceFilter.toLowerCase()
      const appDate = String(app.applied_date || (app.created_at ? String(app.created_at).slice(0, 10) : ''))
      const fromMatch = !dateFrom || (appDate && appDate >= dateFrom)
      const toMatch = !dateTo || (appDate && appDate <= dateTo)
      return statusMatch && textMatch && companyMatch && sourceMatch && fromMatch && toMatch
    })

    const sorted = [...filtered]
    if (sortBy === 'match_desc') {
      sorted.sort((a, b) => (b.match_score ?? -1) - (a.match_score ?? -1) || b.id - a.id)
    } else if (sortBy === 'deadline_asc') {
      sorted.sort((a, b) => (a.deadline_date ? 0 : 1) - (b.deadline_date ? 0 : 1) || (a.deadline_date || '9999').localeCompare(b.deadline_date || '9999'))
    } else if (sortBy === 'follow_up_asc') {
      sorted.sort((a, b) => (a.follow_up_date ? 0 : 1) - (b.follow_up_date ? 0 : 1) || (a.follow_up_date || '9999').localeCompare(b.follow_up_date || '9999'))
    } else if (sortBy === 'company_asc') {
      sorted.sort((a, b) => (a.company || '').localeCompare(b.company || '') || (a.title || '').localeCompare(b.title || ''))
    } else if (sortBy === 'title_asc') {
      sorted.sort((a, b) => (a.title || '').localeCompare(b.title || ''))
    } else if (sortBy === 'created_desc') {
      sorted.sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime() || b.id - a.id)
    } else {
      sorted.sort((a, b) => new Date(b.updated_at || 0).getTime() - new Date(a.updated_at || 0).getTime() || b.id - a.id)
    }
    return sorted
  }, [apps, search, statusFilter, companyFilter, sourceFilter, dateFrom, dateTo, sortBy])

  const totalPages = Math.max(1, Math.ceil(visibleApps.length / PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const pagedApps = useMemo(
    () => visibleApps.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [visibleApps, safePage],
  )

  useEffect(() => {
    setPage(1)
  }, [search, statusFilter, companyFilter, sourceFilter, dateFrom, dateTo, sortBy])

  useEffect(() => {
    if (!detailId) return undefined
    function onKeyDown(event) {
      if (event.key === 'Escape') closeDetail()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [detailId])

  if (!authChecking && !currentUser) {
    return (
      <section className="dashboard-panel">
        <PanelHeader
          eyebrow="Tracker"
          title="Application tracker"
          description="Keep saved roles, external applications, status history, follow-ups, and interviews in one place."
        />
        <AuthRequiredGate
          title="Sign in to view your application tracker"
          description="Your saved internships, application statuses, timeline events, follow-ups, and personal notes are protected by your account."
          onSignIn={() => openAuthModal('Sign in to view and update your tracked applications.')}
          onDemoLogin={onDemoLogin}
          demoAvailable={demoAvailable}
          onBrowseDiscover={() => setTab('discover')}
          authLoading={authLoading}
        />
      </section>
    )
  }

  async function handleManualSubmit(event) {
    event.preventDefault()
    if (!addForm.title.trim()) return
    setAddBusy(true)
    const payload = {
      ...addForm,
      source: addForm.source.trim() || 'manual',
      origin: 'manual',
    }
    if (payload.interview_date) payload.interview_date = payload.interview_date.trim()
    if (payload.assessment_deadline) payload.assessment_deadline = payload.assessment_deadline.trim()
    const created = await createManualApplication(payload)
    setAddBusy(false)
    if (created) {
      setAddForm(emptyManualForm)
      setAddOpen(false)
    }
  }

  async function openDetail(application) {
    setDetailId(application.id)
    setDetail(null)
    setDetailForm({})
    setDetailErr('')
    setDetailMsg('')
    setDetailConfirmDelete(false)
    setDetailLoading(true)
    try {
      const data = await api.getApplication(application.id)
      setDetail(data)
      setDetailForm(toDetailForm(data))
    } catch (error) {
      setDetailErr(error.message || 'Could not load application details.')
    } finally {
      setDetailLoading(false)
    }
  }

  function closeDetail() {
    setDetailId(null)
    setDetail(null)
    setDetailForm({})
    setDetailErr('')
    setDetailMsg('')
    setDetailConfirmDelete(false)
  }

  async function reloadDetail(id) {
    const data = await api.getApplication(id)
    setDetail(data)
    setDetailForm(toDetailForm(data))
    return data
  }

  async function saveDetail(event) {
    event.preventDefault()
    if (!detail) return
    const patch = buildDetailPatch(detailForm, detail)
    if (Object.keys(patch).length === 0) {
      setDetailMsg('No changes to save.')
      return
    }
    setDetailSaving(true)
    setDetailErr('')
    setDetailMsg('')
    const updated = await updateApp(detail.id, patch)
    if (updated) {
      try {
        await reloadDetail(detail.id)
        setDetailMsg('Application details saved. Timeline updated.')
        setAppsMsg(`Updated "${updated.title}".`)
      } catch (error) {
        setDetailErr(error.message || 'Saved, but could not refresh the detail view.')
      }
    } else {
      setDetailErr('Could not save application details.')
    }
    setDetailSaving(false)
  }

  async function confirmDetailDelete() {
    if (!detail) return
    if (!detailConfirmDelete) {
      setDetailConfirmDelete(true)
      return
    }
    setDetailSaving(true)
    setDetailErr('')
    try {
      await api.deleteApplication(detail.id)
      setApps((previous) => previous.filter((item) => item.id !== detail.id))
      setAppsMsg(`Deleted "${detail.title}".`)
      closeDetail()
    } catch (error) {
      setDetailErr(error.message || 'Could not delete application.')
    } finally {
      setDetailSaving(false)
    }
  }

  async function markFollowUpDone(application) {
    await updateApp(application.id, { follow_up_done: true })
    setAppsMsg(`Follow-up marked complete for "${application.title}".`)
  }

  const statValues = stats || {}

  return (
    <section className="dashboard-panel tracker-panel">
      <PanelHeader
        eyebrow="Tracker"
        title="All applications"
        description="A complete application tracker for Internship Hunter roles and external applications discovered by email or imported from CSV. Updates keep a full status timeline."
        action={
          <div className="btn-row">
            <button className="btn btn-primary btn-sm" type="button" onClick={() => { setAddOpen((v) => !v); setImportOpen(false) }}>
              {addOpen ? <X size={16} aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}
              {addOpen ? 'Close form' : 'Add application'}
            </button>
            <button className="btn btn-secondary btn-sm" type="button" onClick={() => { setImportOpen((v) => !v); setAddOpen(false) }}>
              Import CSV
            </button>
            <button className="btn btn-secondary btn-sm" type="button" onClick={loadApps} disabled={appsLoading}>
              <ArrowsClockwise size={16} aria-hidden="true" />
              {appsLoading ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>
        }
      />

      <ErrorMsg error={appsErr || statsErr} />
      <SuccessMsg message={appsMsg} />

      <div className="stats tracker-stats-grid">
        <div className="stat"><p className="stat-value">{statValues.total ?? (apps || []).length}</p><p className="stat-label">Total applications</p></div>
        <div className="stat"><p className="stat-value">{statValues.applied_this_week ?? '—'}</p><p className="stat-label">Applied this week</p></div>
        <div className="stat"><p className="stat-value">{statValues.applied_this_month ?? '—'}</p><p className="stat-label">Applied this month</p></div>
        <div className="stat"><p className="stat-value">{statValues.assessment ?? 0}</p><p className="stat-label">Assessments</p></div>
        <div className="stat"><p className="stat-value">{statValues.interviews ?? 0}</p><p className="stat-label">Interviews</p></div>
        <div className="stat"><p className="stat-value">{statValues.offers ?? 0}</p><p className="stat-label">Offers</p></div>
        <div className="stat"><p className="stat-value">{statValues.rejected ?? 0}</p><p className="stat-label">Rejections</p></div>
        <div className="stat"><p className="stat-value">{statValues.pending_responses ?? 0}</p><p className="stat-label">Pending responses</p></div>
        <div className="stat"><p className="stat-value">{statValues.submitted_total ? `${statValues.response_rate ?? 0}%` : '—'}</p><p className="stat-label">Response rate</p></div>
        <div className="stat"><p className="stat-value">{statValues.submitted_total ? `${statValues.interview_conversion_rate ?? 0}%` : '—'}</p><p className="stat-label">Interview conversion</p></div>
        <div className="stat"><p className="stat-value">{statValues.submitted_total ? `${statValues.offer_conversion_rate ?? 0}%` : '—'}</p><p className="stat-label">Offer conversion</p></div>
      </div>

      {followUps.length > 0 && (
        <div className="result-block tracker-followups" style={{ marginBottom: 16 }}>
          <div className="automation-section-header">
            <div>
              <p className="section-title">Follow-ups and next actions ({followUps.length})</p>
              <p className="caption-3 muted">Overdue actions need attention. Mark a follow-up complete when it is done.</p>
            </div>
            {(statValues.overdue_follow_ups > 0 || statValues.upcoming_follow_ups > 0) && (
              <div className="btn-row" style={{ gap: 6 }}>
                {statValues.overdue_follow_ups > 0 && <span className="pill bad">{statValues.overdue_follow_ups} overdue</span>}
                {statValues.upcoming_follow_ups > 0 && <span className="pill info">{statValues.upcoming_follow_ups} upcoming</span>}
              </div>
            )}
          </div>
          <div className="tracker-followup-list">
            {followUps.slice(0, 8).map((application) => (
              <div className={`followup-item ${application.overdue ? 'is-overdue' : 'is-upcoming'}`} key={application.id}>
                <div>
                  <p className="body-5" style={{ margin: 0 }}>{application.next_action || 'Follow up on application'}</p>
                  <p className="caption-3 muted" style={{ margin: '2px 0 0' }}>
                    {application.title}{application.company ? ` · ${application.company}` : ''} · Due {formatDate(application.follow_up_date)}
                    {application.overdue ? ' · Overdue' : ''}
                  </p>
                </div>
                <div className="btn-row" style={{ gap: 6 }}>
                  <button className="btn btn-secondary btn-sm" type="button" onClick={() => openDetail(application)}>Details</button>
                  <button className="btn btn-primary btn-sm" type="button" onClick={() => markFollowUpDone(application)} disabled={updatingAppId === application.id}>
                    <CheckCircle size={16} aria-hidden="true" /> Mark done
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {addOpen && (
        <form className="result-card tracker-add-card" onSubmit={handleManualSubmit}>
          <h3 className="title-2" style={{ marginBottom: 12 }}>Add application manually</h3>
          <div className="grid-3">
            <div className="field">
              <label htmlFor="add-app-title">Role title *</label>
              <input id="add-app-title" type="text" required maxLength={300} value={addForm.title} onChange={(e) => setAddForm((f) => ({ ...f, title: e.target.value }))} placeholder="Software Engineering Intern" />
            </div>
            <div className="field">
              <label htmlFor="add-app-company">Company</label>
              <input id="add-app-company" type="text" maxLength={300} value={addForm.company} onChange={(e) => setAddForm((f) => ({ ...f, company: e.target.value }))} placeholder="Acme Corp" />
            </div>
            <div className="field">
              <label htmlFor="add-app-location">Location</label>
              <input id="add-app-location" type="text" maxLength={200} value={addForm.location} onChange={(e) => setAddForm((f) => ({ ...f, location: e.target.value }))} placeholder="Remote / Bengaluru" />
            </div>
            <div className="field">
              <label htmlFor="add-app-url">Job posting URL</label>
              <input id="add-app-url" type="url" maxLength={2000} value={addForm.url} onChange={(e) => setAddForm((f) => ({ ...f, url: e.target.value }))} placeholder="https://..." />
            </div>
            <div className="field">
              <label htmlFor="add-app-status">Stage</label>
              <select id="add-app-status" value={addForm.status} onChange={(e) => setAddForm((f) => ({ ...f, status: e.target.value }))}>
                {PRIMARY_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="add-app-source">Source / platform</label>
              <input id="add-app-source" type="text" maxLength={100} value={addForm.source} onChange={(e) => setAddForm((f) => ({ ...f, source: e.target.value }))} placeholder="LinkedIn, Internshala, company portal" />
            </div>
            <div className="field">
              <label htmlFor="add-app-applied">Applied date</label>
              <input id="add-app-applied" type="date" value={addForm.applied_date} onChange={(e) => setAddForm((f) => ({ ...f, applied_date: e.target.value }))} />
            </div>
            <div className="field">
              <label htmlFor="add-app-deadline">Application deadline</label>
              <input id="add-app-deadline" type="date" value={addForm.deadline_date} onChange={(e) => setAddForm((f) => ({ ...f, deadline_date: e.target.value }))} />
            </div>
            <div className="field">
              <label htmlFor="add-app-followup">Follow-up date</label>
              <input id="add-app-followup" type="date" value={addForm.follow_up_date} onChange={(e) => setAddForm((f) => ({ ...f, follow_up_date: e.target.value }))} />
            </div>
            <div className="field">
              <label htmlFor="add-app-next">Next action</label>
              <input id="add-app-next" type="text" maxLength={500} value={addForm.next_action} onChange={(e) => setAddForm((f) => ({ ...f, next_action: e.target.value }))} placeholder="Send follow-up email" />
            </div>
            <div className="field">
              <label htmlFor="add-app-type">Employment type</label>
              <input id="add-app-type" type="text" maxLength={80} value={addForm.employment_type} onChange={(e) => setAddForm((f) => ({ ...f, employment_type: e.target.value }))} placeholder="Internship / Full-time" />
            </div>
            <div className="field">
              <label htmlFor="add-app-salary">Salary or stipend</label>
              <input id="add-app-salary" type="text" maxLength={300} value={addForm.salary_text} onChange={(e) => setAddForm((f) => ({ ...f, salary_text: e.target.value }))} placeholder="₹25,000/month" />
            </div>
            <div className="field">
              <label htmlFor="add-app-resume">Resume used</label>
              <input id="add-app-resume" type="text" maxLength={300} value={addForm.resume_used} onChange={(e) => setAddForm((f) => ({ ...f, resume_used: e.target.value }))} placeholder="resume_backend_v2.pdf" />
            </div>
            <div className="field">
              <label htmlFor="add-app-recruiter">Recruiter name</label>
              <input id="add-app-recruiter" type="text" maxLength={200} value={addForm.recruiter_name} onChange={(e) => setAddForm((f) => ({ ...f, recruiter_name: e.target.value }))} placeholder="Recruiter name" />
            </div>
            <div className="field">
              <label htmlFor="add-app-recruiter-email">Recruiter email</label>
              <input id="add-app-recruiter-email" type="email" maxLength={200} value={addForm.recruiter_email} onChange={(e) => setAddForm((f) => ({ ...f, recruiter_email: e.target.value }))} placeholder="recruiter@company.com" />
            </div>
            <div className="field">
              <label htmlFor="add-app-interview">Interview date</label>
              <input id="add-app-interview" type="text" maxLength={64} value={addForm.interview_date} onChange={(e) => setAddForm((f) => ({ ...f, interview_date: e.target.value }))} placeholder="2026-12-24 or ISO time" />
            </div>
            <div className="field">
              <label htmlFor="add-app-assessment">Assessment deadline</label>
              <input id="add-app-assessment" type="text" maxLength={64} value={addForm.assessment_deadline} onChange={(e) => setAddForm((f) => ({ ...f, assessment_deadline: e.target.value }))} placeholder="2026-12-20 or ISO time" />
            </div>
          </div>
          <div className="field">
            <label htmlFor="add-app-cover">Cover letter</label>
            <textarea id="add-app-cover" className="textarea-short" maxLength={30000} value={addForm.cover_letter} onChange={(e) => setAddForm((f) => ({ ...f, cover_letter: e.target.value }))} placeholder="Cover letter used for this application, if any" />
          </div>
          <div className="field">
            <label htmlFor="add-app-notes">Notes</label>
            <textarea id="add-app-notes" className="textarea-short" maxLength={10000} value={addForm.notes} onChange={(e) => setAddForm((f) => ({ ...f, notes: e.target.value }))} placeholder="Referral contact, key requirements, interview prep notes..." />
          </div>
          <div className="btn-row">
            <button className="btn btn-primary btn-sm" type="submit" disabled={addBusy || !addForm.title.trim()}>
              {addBusy ? 'Saving...' : 'Save application'}
            </button>
            <button className="btn btn-quiet btn-sm" type="button" onClick={() => setAddOpen(false)} disabled={addBusy}>Cancel</button>
          </div>
        </form>
      )}

      {importOpen && <ImportPanel currentUser={currentUser} onClose={() => setImportOpen(false)} onImported={async () => { await loadApps({ silent: true }) }} />}

      {(apps || []).length > 0 && (
        <>
          <div className="status-pills" role="group" aria-label="Filter by stage">
            <button type="button" className={`btn btn-sm ${statusFilter === '' ? 'btn-primary' : 'btn-quiet'}`} onClick={() => setStatusFilter('')}>
              All ({(apps || []).length})
            </button>
            {PRIMARY_STATUSES.map((s) => (
              <button key={s.value} type="button" className={`btn btn-sm ${statusFilter === s.value ? 'btn-primary' : 'btn-quiet'}`} onClick={() => setStatusFilter(s.value)}>
                {s.label} ({stageCounts[s.value] || 0})
              </button>
            ))}
          </div>

          <div className="tracker-toolbar tracker-filters-grid">
            <div className="field">
              <label htmlFor="tracker-search">Search applications</label>
              <input id="tracker-search" type="search" maxLength={200} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Role, company, notes, recruiter, source" />
            </div>
            <div className="field">
              <label htmlFor="tracker-company-filter">Company filter</label>
              <input id="tracker-company-filter" type="text" maxLength={200} value={companyFilter} onChange={(event) => setCompanyFilter(event.target.value)} placeholder="Company name" />
            </div>
            <div className="field">
              <label htmlFor="tracker-status-filter">Stage filter</label>
              <select id="tracker-status-filter" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                <option value="">All stages</option>
                {PRIMARY_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                {LEGACY_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="tracker-source-filter">Source filter</label>
              <select id="tracker-source-filter" value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)}>
                <option value="">All sources</option>
                {uniqueSources.map((source) => <option key={source} value={source}>{source}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="tracker-date-from">Date from</label>
              <input id="tracker-date-from" type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="tracker-date-to">Date to</label>
              <input id="tracker-date-to" type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="tracker-sort">Sort by</label>
              <select id="tracker-sort" value={sortBy} onChange={(event) => setSortBy(event.target.value)}>
                <option value="updated_desc">Recently updated</option>
                <option value="created_desc">Newest added</option>
                <option value="match_desc">Match score</option>
                <option value="deadline_asc">Deadline (soonest)</option>
                <option value="follow_up_asc">Follow-up date</option>
                <option value="company_asc">Company (A–Z)</option>
                <option value="title_asc">Role title (A–Z)</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="tracker-view">View</label>
              <select id="tracker-view" value={viewMode} onChange={(event) => setViewMode(event.target.value)}>
                <option value="table">Table list</option>
                <option value="board">Kanban board</option>
              </select>
            </div>
          </div>
          <div className="tracker-count-row">
            <span className="tracker-count" aria-live="polite">{visibleApps.length} of {(apps || []).length} applications</span>
            {visibleApps.length > 0 && (
              <div className="btn-row" style={{ gap: 6 }}>
                <button className="btn btn-quiet btn-sm" type="button" onClick={() => { setSearch(''); setStatusFilter(''); setCompanyFilter(''); setSourceFilter(''); setDateFrom(''); setDateTo('') }}>Clear filters</button>
              </div>
            )}
          </div>
        </>
      )}

      {appsLoading && (apps || []).length === 0 && (
        <div className="skeleton-list" aria-hidden="true">
          {[0, 1, 2].map((index) => (
            <div className="skeleton-row" key={index}>
              <span className="skeleton-line skeleton-title" />
              <span className="skeleton-line skeleton-meta" />
            </div>
          ))}
        </div>
      )}

      {!appsLoading && (apps || []).length === 0 && (
        <EmptyState icon={ListChecks} title="No tracked applications yet">
          Click Add application above, import a CSV, connect an email account, save a role from Discover, or save a completed Job Fit analysis to start tracking.
        </EmptyState>
      )}

      {!appsLoading && (apps || []).length > 0 && visibleApps.length === 0 && (
        <EmptyState icon={ListChecks} title="No applications match these filters">
          Clear the search, company, source, or date filters to view your tracked roles.
        </EmptyState>
      )}

      {!appsLoading && visibleApps.length > 0 && viewMode === 'table' && (
        <>
          <div className="table-wrap">
            <table className="tracker-table">
              <thead>
                <tr>
                  <th scope="col">Role &amp; posting</th>
                  <th scope="col">Company / source</th>
                  <th scope="col">Stage</th>
                  <th scope="col">Next action &amp; dates</th>
                  <th scope="col">Match</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {pagedApps.map((application) => (
                  <tr key={application.id}>
                    <td>
                      <p className="body-5" style={{ margin: 0 }}>{application.title}</p>
                      <p className="caption-3 muted" style={{ margin: '2px 0 0' }}>
                        {application.location || 'Location not set'}{application.employment_type ? ` · ${application.employment_type}` : ''}
                      </p>
                      {application.url && (
                        <a className="caption-3 text-link" href={application.url} target="_blank" rel="noopener noreferrer">Open posting</a>
                      )}
                    </td>
                    <td>
                      <p className="body-6" style={{ margin: 0 }}>{application.company || '—'}</p>
                      <p className="caption-3 muted" style={{ margin: '2px 0 0' }}>{application.source || application.origin || 'manual'}</p>
                      {application.origin === 'email' && <span className="pill info">Email</span>}
                      {application.origin === 'csv' && <span className="pill">CSV</span>}
                      {application.origin === 'automation' && <span className="pill info">Automation</span>}
                    </td>
                    <td>
                      <div className="btn-row" style={{ gap: 6, marginBottom: 6 }}>
                        <span className={`pill ${statusPillClass(application.status)}`}>{statusLabel(application.status)}</span>
                      </div>
                      <StatusSelect
                        value={application.status}
                        disabled={updatingAppId === application.id}
                        onChange={(event) => updateApp(application.id, { status: event.target.value })}
                        label={`Status for ${application.title}`}
                      />
                    </td>
                    <td>
                      <p className="body-6" style={{ margin: 0 }}>{application.next_action || '—'}</p>
                      <p className="caption-3 muted" style={{ margin: '2px 0 0' }}>
                        Applied: {application.applied_date || '—'} · Follow-up: {application.follow_up_date || '—'}{application.follow_up_done ? ' (done)' : ''}
                      </p>
                      {(application.interview_date || application.assessment_deadline) && (
                        <p className="caption-3 muted" style={{ margin: '2px 0 0' }}>
                          {application.interview_date ? `Interview: ${application.interview_date}` : ''}{application.interview_date && application.assessment_deadline ? ' · ' : ''}{application.assessment_deadline ? `Assessment: ${application.assessment_deadline}` : ''}
                        </p>
                      )}
                    </td>
                    <td className="body-6">{application.match_score ?? '—'}</td>
                    <td>
                      <div className="btn-row" style={{ gap: 6 }}>
                        <button className="btn btn-secondary btn-sm" type="button" onClick={() => openDetail(application)}>Details</button>
                        <button
                          className={`btn btn-sm ${pendingDeleteId === application.id ? 'btn-danger' : 'btn-quiet'}`}
                          type="button"
                          onClick={() => deleteApp(application.id)}
                        >
                          <Trash size={16} aria-hidden="true" />
                          {pendingDeleteId === application.id ? 'Confirm delete' : 'Delete'}
                        </button>
                        {pendingDeleteId === application.id && (
                          <button className="btn btn-quiet btn-sm" type="button" onClick={() => setPendingDeleteId(null)}>Cancel</button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <div className="pagination-bar">
              <button className="btn btn-secondary btn-sm" type="button" disabled={safePage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</button>
              <span className="caption-3 muted">Page {safePage} of {totalPages}</span>
              <button className="btn btn-secondary btn-sm" type="button" disabled={safePage >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>Next</button>
            </div>
          )}
        </>
      )}

      {!appsLoading && visibleApps.length > 0 && viewMode === 'board' && (
        <div className="kanban-board" aria-label="Applications by stage">
          {PRIMARY_STATUSES.map((stage) => {
            const items = visibleApps.filter((app) => normalizeStage(app.status) === stage.value)
            return (
              <div className="kanban-column" key={stage.value}>
                <div className="kanban-column-header">
                  <strong className="body-5">{stage.label}</strong>
                  <span className="pill">{items.length}</span>
                </div>
                <div className="kanban-column-body">
                  {items.length === 0 && <p className="caption-3 muted">No applications</p>}
                  {items.map((application) => (
                    <article className="kanban-card" key={application.id}>
                      <p className="body-5" style={{ margin: 0 }}>{application.title}</p>
                      <p className="caption-3 muted" style={{ margin: '2px 0 6px' }}>
                        {application.company || 'Company not set'}{application.location ? ` · ${application.location}` : ''}
                      </p>
                      <div className="kanban-meta">
                        <span className="pill">{application.source || application.origin || 'manual'}</span>
                        {application.match_score !== null && application.match_score !== undefined && <span className="pill info">{application.match_score}% match</span>}
                      </div>
                      {application.next_action && <p className="caption-3" style={{ margin: '6px 0 0' }}>{application.next_action}</p>}
                      {application.follow_up_date && (
                        <p className={`caption-3 ${!application.follow_up_done && String(application.follow_up_date).slice(0, 10) < today ? 'kanban-overdue' : 'muted'}`} style={{ margin: '4px 0 0' }}>
                          Follow-up {application.follow_up_date}{application.follow_up_done ? ' (done)' : ''}
                        </p>
                      )}
                      <div className="btn-row" style={{ marginTop: 8 }}>
                        <button className="btn btn-secondary btn-sm" type="button" onClick={() => openDetail(application)}>Details</button>
                      </div>
                    </article>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {detailId !== null && (
        <div className="tracker-detail-overlay" role="dialog" aria-modal="true" aria-label="Application details" onClick={(event) => { if (event.target === event.currentTarget) closeDetail() }}>
          <div className="tracker-detail-modal">
            <div className="tracker-detail-header">
              <div>
                <p className="caption-3 eyebrow">Application #{detailId}</p>
                <h3 className="heading-5" style={{ marginBottom: 0 }}>{detail?.title || 'Loading application...'}</h3>
                {detail?.company && <p className="body-6 muted" style={{ margin: '4px 0 0' }}>{detail.company}{detail.location ? ` · ${detail.location}` : ''}</p>}
              </div>
              <button className="btn btn-quiet btn-sm" type="button" onClick={closeDetail} aria-label="Close application details"><X size={18} aria-hidden="true" /> Close</button>
            </div>

            {detailLoading && <div className="skeleton-list" aria-hidden="true"><div className="skeleton-row"><span className="skeleton-line skeleton-title" /></div></div>}
            {detailErr && <ErrorMsg error={detailErr} />}
            {detailMsg && <SuccessMsg message={detailMsg} />}

            {detail && !detailLoading && (
              <>
                <form onSubmit={saveDetail} className="profile-form">
                  <div className="grid-3">
                    <label className="field"><span className="label">Role title *</span><input required maxLength={300} value={detailForm.title || ''} onChange={(e) => setDetailForm((f) => ({ ...f, title: e.target.value }))} /></label>
                    <label className="field"><span className="label">Company</span><input maxLength={300} value={detailForm.company || ''} onChange={(e) => setDetailForm((f) => ({ ...f, company: e.target.value }))} /></label>
                    <label className="field"><span className="label">Location</span><input maxLength={200} value={detailForm.location || ''} onChange={(e) => setDetailForm((f) => ({ ...f, location: e.target.value }))} /></label>
                    <label className="field"><span className="label">Job posting URL</span><input type="url" maxLength={2000} value={detailForm.url || ''} onChange={(e) => setDetailForm((f) => ({ ...f, url: e.target.value }))} /></label>
                    <label className="field"><span className="label">Status</span><StatusSelect value={detailForm.status || 'interested'} onChange={(e) => setDetailForm((f) => ({ ...f, status: e.target.value }))} label="Application status" /></label>
                    <label className="field"><span className="label">Source / platform</span><input maxLength={100} value={detailForm.source || ''} onChange={(e) => setDetailForm((f) => ({ ...f, source: e.target.value }))} /></label>
                    <label className="field"><span className="label">Applied date</span><input type="date" value={detailForm.applied_date || ''} onChange={(e) => setDetailForm((f) => ({ ...f, applied_date: e.target.value }))} /></label>
                    <label className="field"><span className="label">Application deadline</span><input type="date" value={detailForm.deadline_date || ''} onChange={(e) => setDetailForm((f) => ({ ...f, deadline_date: e.target.value }))} /></label>
                    <label className="field"><span className="label">Follow-up date</span><input type="date" value={detailForm.follow_up_date || ''} onChange={(e) => setDetailForm((f) => ({ ...f, follow_up_date: e.target.value }))} /></label>
                    <label className="field"><span className="label">Next action</span><input maxLength={500} value={detailForm.next_action || ''} onChange={(e) => setDetailForm((f) => ({ ...f, next_action: e.target.value }))} /></label>
                    <label className="field"><span className="label">Employment type</span><input maxLength={80} value={detailForm.employment_type || ''} onChange={(e) => setDetailForm((f) => ({ ...f, employment_type: e.target.value }))} /></label>
                    <label className="field"><span className="label">Salary or stipend</span><input maxLength={300} value={detailForm.salary_text || ''} onChange={(e) => setDetailForm((f) => ({ ...f, salary_text: e.target.value }))} /></label>
                    <label className="field"><span className="label">Resume used</span><input maxLength={300} value={detailForm.resume_used || ''} onChange={(e) => setDetailForm((f) => ({ ...f, resume_used: e.target.value }))} /></label>
                    <label className="field"><span className="label">Recruiter name</span><input maxLength={200} value={detailForm.recruiter_name || ''} onChange={(e) => setDetailForm((f) => ({ ...f, recruiter_name: e.target.value }))} /></label>
                    <label className="field"><span className="label">Recruiter email</span><input type="email" maxLength={200} value={detailForm.recruiter_email || ''} onChange={(e) => setDetailForm((f) => ({ ...f, recruiter_email: e.target.value }))} /></label>
                    <label className="field"><span className="label">Interview date</span><input maxLength={64} value={detailForm.interview_date || ''} onChange={(e) => setDetailForm((f) => ({ ...f, interview_date: e.target.value }))} placeholder="YYYY-MM-DD or ISO time" /></label>
                    <label className="field"><span className="label">Assessment deadline</span><input maxLength={64} value={detailForm.assessment_deadline || ''} onChange={(e) => setDetailForm((f) => ({ ...f, assessment_deadline: e.target.value }))} placeholder="YYYY-MM-DD or ISO time" /></label>
                    <label className="field"><span className="label">Match score (0–100)</span><input type="number" min="0" max="100" value={detailForm.match_score ?? ''} onChange={(e) => setDetailForm((f) => ({ ...f, match_score: e.target.value }))} /></label>
                    <label className="automation-toggle" style={{ alignSelf: 'end' }}>
                      <input type="checkbox" checked={Boolean(detailForm.follow_up_done)} onChange={(e) => setDetailForm((f) => ({ ...f, follow_up_done: e.target.checked }))} />
                      <span><strong>Follow-up complete</strong><small>Hide this action from upcoming and overdue lists.</small></span>
                    </label>
                  </div>
                  <div className="grid-2">
                    <label className="field"><span className="label">Cover letter</span><textarea className="textarea-short" maxLength={30000} value={detailForm.cover_letter || ''} onChange={(e) => setDetailForm((f) => ({ ...f, cover_letter: e.target.value }))} /></label>
                    <label className="field"><span className="label">Notes</span><textarea className="textarea-short" maxLength={10000} value={detailForm.notes || ''} onChange={(e) => setDetailForm((f) => ({ ...f, notes: e.target.value }))} /></label>
                  </div>
                  <label className="field"><span className="label">Job description</span><textarea className="textarea-short" maxLength={30000} value={detailForm.job_description || ''} onChange={(e) => setDetailForm((f) => ({ ...f, job_description: e.target.value }))} /></label>
                  <div className="form-actions" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                    <div className="btn-row">
                      <button className="btn btn-primary btn-sm" type="submit" disabled={detailSaving}>{detailSaving ? 'Saving...' : 'Save changes'}</button>
                      <button className="btn btn-quiet btn-sm" type="button" onClick={closeDetail} disabled={detailSaving}>Cancel</button>
                    </div>
                    <div className="btn-row">
                      <button className={`btn btn-sm ${detailConfirmDelete ? 'btn-danger' : 'btn-secondary'}`} type="button" onClick={confirmDetailDelete} disabled={detailSaving}>
                        <Trash size={16} aria-hidden="true" />
                        {detailConfirmDelete ? 'Confirm delete permanently' : 'Delete application'}
                      </button>
                      {detailConfirmDelete && <button className="btn btn-quiet btn-sm" type="button" onClick={() => setDetailConfirmDelete(false)} disabled={detailSaving}>Cancel</button>}
                    </div>
                  </div>
                </form>

                <div className="tracker-detail-sections">
                  <div className="result-block">
                    <p className="section-title">Application timeline ({detail.history?.length || 0})</p>
                    <p className="caption-3 muted">Created {formatDate(detail.created_at)} · Last updated {formatDate(detail.updated_at)}</p>
                    <div className="tracker-timeline">
                      {(detail.history || []).map((event) => (
                        <div className="timeline-item" key={`${event.id}-${event.event_type}-${event.occurred_at}`}>
                          <span className="timeline-dot" aria-hidden="true" />
                          <div>
                            <p className="body-5" style={{ margin: 0 }}>
                              {event.event_type.replaceAll('_', ' ')}
                              {event.previous_status && event.new_status && event.previous_status !== event.new_status
                                ? `: ${statusLabel(event.previous_status)} → ${statusLabel(event.new_status)}`
                                : event.new_status ? `: ${statusLabel(event.new_status)}` : ''}
                            </p>
                            <p className="caption-3 muted" style={{ margin: '2px 0 0' }}>{formatDate(event.occurred_at || event.created_at)} · source: {event.source || 'manual'}</p>
                            {event.note && <p className="body-6" style={{ margin: '2px 0 0' }}>{event.note}</p>}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="result-block">
                    <p className="section-title">Linked emails ({detail.linked_emails?.length || 0})</p>
                    {(detail.linked_emails || []).length === 0 ? (
                      <p className="body-6 muted">No detected emails are linked to this application yet.</p>
                    ) : (
                      <div className="results">
                        {(detail.linked_emails || []).map((email) => (
                          <div className="job-card" key={email.id}>
                            <p className="body-6" style={{ margin: 0 }}><strong>{email.subject || '(no subject)'}</strong></p>
                            <p className="caption-3 muted" style={{ margin: '2px 0 0' }}>{formatDate(email.received_at)} · {email.sender} · {email.classification?.replaceAll('_', ' ')} · {Math.round((email.confidence || 0) * 100)}%</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
