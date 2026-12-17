import { ArrowsClockwise, ListChecks, Plus, Trash, X } from '@phosphor-icons/react'
import { useMemo, useRef, useState } from 'react'
import { AuthRequiredGate, EmptyState, ErrorMsg, PanelHeader, SuccessMsg } from '../../components/Ui.jsx'
import { formatDate } from '../../lib/format.js'

const PRIMARY_STATUSES = [
  { value: 'interested', label: 'Interested' },
  { value: 'applied', label: 'Applied' },
  { value: 'assessment', label: 'Assessment' },
  { value: 'interview', label: 'Interview' },
  { value: 'offer', label: 'Offer' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'withdrawn', label: 'Withdrawn' },
]

const LEGACY_STATUSES = [
  { value: 'saved', label: 'Saved' },
  { value: 'queued', label: 'Queued' },
  { value: 'manual_review', label: 'Manual review' },
  { value: 'failed', label: 'Failed' },
]

const ALL_STATUSES = [...PRIMARY_STATUSES, ...LEGACY_STATUSES]

const INACTIVE_STATUSES = new Set(['rejected', 'withdrawn', 'failed'])
const SUBMITTED_STATUSES = new Set(['applied', 'assessment', 'interview', 'offer', 'rejected', 'withdrawn'])
const RESPONDED_STATUSES = new Set(['assessment', 'interview', 'offer', 'rejected'])

function statusLabel(value) {
  return ALL_STATUSES.find((s) => s.value === value)?.label || value
}

function statusPillClass(value) {
  if (value === 'offer') return 'ok'
  if (value === 'interview' || value === 'assessment' || value === 'applied') return 'info'
  if (value === 'rejected' || value === 'failed') return 'bad'
  return 'warn'
}

const emptyManualForm = {
  title: '',
  company: '',
  location: '',
  url: '',
  status: 'interested',
  applied_date: '',
  deadline_date: '',
  follow_up_date: '',
  notes: '',
}

export default function TrackerPanel({ state }) {
  const {
    apps,
    appsLoading,
    appsErr,
    appsMsg,
    updatingAppId,
    loadApps,
    setApps,
    createManualApplication,
    updateApp,
    deleteApp,
    pendingDeleteId,
    setPendingDeleteId,
    currentUser,
    authChecking,
    demoAvailable,
    authLoading,
    openAuthModal,
    onDemoLogin,
    setTab,
  } = state

  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [sortBy, setSortBy] = useState('updated_desc')
  const [addOpen, setAddOpen] = useState(false)
  const [addForm, setAddForm] = useState(emptyManualForm)
  const [addBusy, setAddBusy] = useState(false)
  const editSnapshotRef = useRef({})

  const stats = useMemo(() => {
    const list = apps || []
    const total = list.length
    const active = list.filter((a) => !INACTIVE_STATUSES.has(a.status)).length
    const interviews = list.filter((a) => a.status === 'interview').length
    const offers = list.filter((a) => a.status === 'offer').length
    const submitted = list.filter((a) => SUBMITTED_STATUSES.has(a.status)).length
    const responded = list.filter((a) => RESPONDED_STATUSES.has(a.status)).length
    const responseRate = submitted > 0 ? Math.round((responded / submitted) * 100) : 0
    return { total, active, interviews, offers, responseRate, submitted }
  }, [apps])

  const stageCounts = useMemo(() => {
    const map = {}
    for (const item of apps || []) {
      const key = item.status === 'saved' ? 'interested' : item.status
      map[key] = (map[key] || 0) + 1
    }
    return map
  }, [apps])

  const visibleApps = useMemo(() => {
    const needle = search.trim().toLowerCase()
    const filtered = (apps || []).filter((app) => {
      const statusMatch = !statusFilter
        || (statusFilter === 'interested' ? (app.status === 'interested' || app.status === 'saved') : app.status === statusFilter)
      const textMatch = !needle || [app.title, app.company, app.location, app.notes, app.url].some(
        (value) => String(value || '').toLowerCase().includes(needle),
      )
      return statusMatch && textMatch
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
  }, [apps, search, statusFilter, sortBy])

  if (!authChecking && !currentUser) {
    return (
      <section className="dashboard-panel">
        <PanelHeader
          eyebrow="Tracker"
          title="Application tracker"
          description="Keep saved roles, status changes, dates, and notes in one place."
        />
        <AuthRequiredGate
          title="Sign in to view your application tracker"
          description="Your saved internships, application statuses, and personal notes are protected by your account."
          onSignIn={() => openAuthModal('Sign in to view and update your tracked applications.')}
          onDemoLogin={onDemoLogin}
          demoAvailable={demoAvailable}
          onBrowseDiscover={() => setTab('discover')}
          authLoading={authLoading}
        />
      </section>
    )
  }

  function updateApplicationField(id, field, value) {
    setApps((previous) => previous.map((item) => (item.id === id ? { ...item, [field]: value } : item)))
  }

  function rememberInitial(id, field, value) {
    editSnapshotRef.current[`${id}:${field}`] = value ?? ''
  }

  function commitFieldIfChanged(id, field, value) {
    const key = `${id}:${field}`
    const initial = editSnapshotRef.current[key]
    if (initial !== undefined && initial === (value ?? '')) return
    delete editSnapshotRef.current[key]
    void updateApp(id, { [field]: value })
  }

  async function handleManualSubmit(event) {
    event.preventDefault()
    if (!addForm.title.trim()) return
    setAddBusy(true)
    const created = await createManualApplication({
      ...addForm,
      source: 'manual',
    })
    setAddBusy(false)
    if (created) {
      setAddForm(emptyManualForm)
      setAddOpen(false)
    }
  }

  return (
    <section className="dashboard-panel">
      <PanelHeader
        eyebrow="Tracker"
        title="Application tracker"
        description="Track every opportunity from Interested through Offer, with dates, notes, and duplicate URL protection."
        action={
          <div className="btn-row">
            <button className="btn btn-primary btn-sm" type="button" onClick={() => setAddOpen((v) => !v)}>
              {addOpen ? <X size={16} aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}
              {addOpen ? 'Close form' : 'Add application'}
            </button>
            <button className="btn btn-secondary btn-sm" type="button" onClick={loadApps} disabled={appsLoading}>
              <ArrowsClockwise size={16} aria-hidden="true" />
              {appsLoading ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>
        }
      />

      <ErrorMsg error={appsErr} />
      <SuccessMsg message={appsMsg} />

      <div className="stats" style={{ marginBottom: 16 }}>
        <div className="stat"><p className="stat-value">{stats.total}</p><p className="stat-label">Total applications</p></div>
        <div className="stat"><p className="stat-value">{stats.active}</p><p className="stat-label">Active</p></div>
        <div className="stat"><p className="stat-value">{stats.interviews}</p><p className="stat-label">Interviews</p></div>
        <div className="stat"><p className="stat-value">{stats.offers}</p><p className="stat-label">Offers</p></div>
        <div className="stat"><p className="stat-value">{stats.submitted > 0 ? `${stats.responseRate}%` : '—'}</p><p className="stat-label">Response rate</p></div>
      </div>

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
          </div>
          <div className="field">
            <label htmlFor="add-app-notes">Notes</label>
            <textarea id="add-app-notes" className="textarea-short" maxLength={10000} value={addForm.notes} onChange={(e) => setAddForm((f) => ({ ...f, notes: e.target.value }))} placeholder="Referral contact, key requirements, interview prep notes..." />
          </div>
          <div className="btn-row">
            <button className="btn btn-primary btn-sm" type="submit" disabled={addBusy || !addForm.title.trim()}>
              {addBusy ? 'Saving...' : 'Save application'}
            </button>
            <button className="btn btn-quiet btn-sm" type="button" onClick={() => setAddOpen(false)} disabled={addBusy}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {apps.length > 0 && (
        <>
          <div className="status-pills" role="group" aria-label="Filter by stage">
            <button
              type="button"
              className={`btn btn-sm ${statusFilter === '' ? 'btn-primary' : 'btn-quiet'}`}
              onClick={() => setStatusFilter('')}
            >
              All ({apps.length})
            </button>
            {PRIMARY_STATUSES.map((s) => (
              <button
                key={s.value}
                type="button"
                className={`btn btn-sm ${statusFilter === s.value ? 'btn-primary' : 'btn-quiet'}`}
                onClick={() => setStatusFilter(s.value)}
              >
                {s.label} ({stageCounts[s.value] || 0})
              </button>
            ))}
          </div>

          <div className="tracker-toolbar">
            <div className="field">
              <label htmlFor="tracker-search">Search applications</label>
              <input id="tracker-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Role, company, location, URL, or notes" />
            </div>
            <div className="field">
              <label htmlFor="tracker-status-filter">Stage filter</label>
              <select id="tracker-status-filter" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                <option value="">All stages</option>
                {ALL_STATUSES.map((s) => <option value={s.value} key={s.value}>{s.label}</option>)}
              </select>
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
            <span className="tracker-count" aria-live="polite">{visibleApps.length} of {apps.length}</span>
          </div>
        </>
      )}

      {!appsLoading && apps.length === 0 && (
        <EmptyState icon={ListChecks} title="No tracked applications yet">
          Click Add application above, save a role from Discover, or save a completed Job Fit analysis to start tracking.
        </EmptyState>
      )}

      {appsLoading && (
        <div className="skeleton-list" aria-hidden="true">
          {[0, 1, 2].map((index) => (
            <div className="skeleton-row" key={index}>
              <span className="skeleton-line skeleton-title" />
              <span className="skeleton-line skeleton-meta" />
            </div>
          ))}
        </div>
      )}

      {!appsLoading && apps.length > 0 && visibleApps.length === 0 && (
        <EmptyState icon={ListChecks} title="No applications match these filters">
          Clear the search or choose another stage to view your tracked roles.
        </EmptyState>
      )}

      {!appsLoading && visibleApps.length > 0 && (
        <div className="table-wrap">
          <table className="tracker-table">
            <thead>
              <tr>
                <th scope="col">Role &amp; posting</th>
                <th scope="col">Company</th>
                <th scope="col">Stage</th>
                <th scope="col">Dates</th>
                <th scope="col">Match</th>
                <th scope="col">Notes</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {visibleApps.map((application) => (
                <tr key={application.id}>
                  <td>
                    <input
                      type="text"
                      value={application.title}
                      maxLength={300}
                      onFocus={(event) => rememberInitial(application.id, 'title', event.target.value)}
                      onChange={(event) => updateApplicationField(application.id, 'title', event.target.value)}
                      onBlur={(event) => commitFieldIfChanged(application.id, 'title', event.target.value)}
                      aria-label={`Role for ${application.title}`}
                    />
                    <input
                      type="text"
                      value={application.location || ''}
                      maxLength={200}
                      placeholder="Location"
                      onFocus={(event) => rememberInitial(application.id, 'location', event.target.value)}
                      onChange={(event) => updateApplicationField(application.id, 'location', event.target.value)}
                      onBlur={(event) => commitFieldIfChanged(application.id, 'location', event.target.value)}
                      aria-label={`Location for ${application.title}`}
                    />
                    <input
                      type="url"
                      value={application.url || ''}
                      maxLength={2000}
                      placeholder="https://..."
                      onFocus={(event) => rememberInitial(application.id, 'url', event.target.value)}
                      onChange={(event) => updateApplicationField(application.id, 'url', event.target.value)}
                      onBlur={(event) => commitFieldIfChanged(application.id, 'url', event.target.value)}
                      aria-label={`Posting URL for ${application.title}`}
                    />
                    {application.url && (
                      <a className="caption-3 text-link" href={application.url} target="_blank" rel="noopener noreferrer">Open posting</a>
                    )}
                  </td>
                  <td>
                    <input
                      type="text"
                      value={application.company || ''}
                      maxLength={300}
                      placeholder="Company"
                      onFocus={(event) => rememberInitial(application.id, 'company', event.target.value)}
                      onChange={(event) => updateApplicationField(application.id, 'company', event.target.value)}
                      onBlur={(event) => commitFieldIfChanged(application.id, 'company', event.target.value)}
                      aria-label={`Company for ${application.title}`}
                    />
                    <p className="caption-3 muted" style={{ marginTop: 6 }}>
                      Updated {formatDate(application.updated_at)}
                    </p>
                  </td>
                  <td>
                    <div className="btn-row" style={{ gap: 6, marginBottom: 6 }}>
                      <span className={`pill ${statusPillClass(application.status)}`}>
                        {statusLabel(application.status)}
                      </span>
                      {application.origin === 'automation' && (
                        <span className="pill info" title="Discovered by automation">Automation</span>
                      )}
                    </div>
                    <select
                      className="status-select body-6"
                      value={application.status}
                      disabled={updatingAppId === application.id}
                      onChange={(event) => updateApp(application.id, { status: event.target.value })}
                      aria-label={`Status for ${application.title}`}
                    >
                      {ALL_STATUSES.map((s) => (
                        <option key={s.value} value={s.value}>{s.label}</option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <div className="tracker-dates-grid">
                      <label className="caption-3 muted">
                        Applied
                        <input
                          type="date"
                          value={application.applied_date || ''}
                          onChange={(event) => {
                            const nextVal = event.target.value
                            updateApplicationField(application.id, 'applied_date', nextVal)
                            void updateApp(application.id, { applied_date: nextVal })
                          }}
                          aria-label={`Applied date for ${application.title}`}
                        />
                      </label>
                      <label className="caption-3 muted">
                        Deadline
                        <input
                          type="date"
                          value={application.deadline_date || ''}
                          onChange={(event) => {
                            const nextVal = event.target.value
                            updateApplicationField(application.id, 'deadline_date', nextVal)
                            void updateApp(application.id, { deadline_date: nextVal })
                          }}
                          aria-label={`Deadline for ${application.title}`}
                        />
                      </label>
                      <label className="caption-3 muted">
                        Follow-up
                        <input
                          type="date"
                          value={application.follow_up_date || ''}
                          onChange={(event) => {
                            const nextVal = event.target.value
                            updateApplicationField(application.id, 'follow_up_date', nextVal)
                            void updateApp(application.id, { follow_up_date: nextVal })
                          }}
                          aria-label={`Follow-up date for ${application.title}`}
                        />
                      </label>
                    </div>
                  </td>
                  <td className="body-6">{application.match_score ?? '—'}</td>
                  <td>
                    <textarea
                      className="textarea-short"
                      value={application.notes || ''}
                      placeholder="Add notes..."
                      onFocus={(event) => rememberInitial(application.id, 'notes', event.target.value)}
                      onChange={(event) => updateApplicationField(application.id, 'notes', event.target.value)}
                      onBlur={(event) => commitFieldIfChanged(application.id, 'notes', event.target.value)}
                      aria-label={`Notes for ${application.title}`}
                    />
                  </td>
                  <td>
                    <div className="btn-row" style={{ gap: 6 }}>
                      <button
                        className={`btn btn-sm ${pendingDeleteId === application.id ? 'btn-danger' : 'btn-quiet'}`}
                        type="button"
                        onClick={() => deleteApp(application.id)}
                      >
                        <Trash size={16} aria-hidden="true" />
                        {pendingDeleteId === application.id ? 'Confirm delete' : 'Delete'}
                      </button>
                      {pendingDeleteId === application.id && (
                        <button
                          className="btn btn-quiet btn-sm"
                          type="button"
                          onClick={() => setPendingDeleteId(null)}
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
