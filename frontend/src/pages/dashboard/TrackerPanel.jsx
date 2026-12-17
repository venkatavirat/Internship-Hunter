import { ArrowsClockwise, ListChecks, Trash } from '@phosphor-icons/react'
import { useMemo, useState } from 'react'
import { AuthRequiredGate, EmptyState, ErrorMsg, PanelHeader } from '../../components/Ui.jsx'
import { formatDate } from '../../lib/format.js'

const STATUSES = ['saved', 'queued', 'manual_review', 'applied', 'interview', 'offer', 'rejected', 'failed']

export default function TrackerPanel({ state }) {
  const {
    apps,
    appsLoading,
    appsErr,
    updatingAppId,
    loadApps,
    setApps,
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
  const visibleApps = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return (apps || []).filter((app) => (
      (!statusFilter || app.status === statusFilter)
      && (!needle || [app.title, app.company, app.location, app.notes].some((value) => String(value || '').toLowerCase().includes(needle)))
    ))
  }, [apps, search, statusFilter])

  if (!authChecking && !currentUser) {
    return (
      <section className="dashboard-panel">
        <PanelHeader
          eyebrow="Tracker"
          title="Application tracker"
          description="Keep saved roles, status changes, and notes in one place."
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

  return (
    <section className="dashboard-panel">
      <PanelHeader
        eyebrow="Tracker"
        title="Application tracker"
        description="Keep saved roles, status changes, and notes in one place."
        action={
          <button className="btn btn-secondary btn-sm" type="button" onClick={loadApps} disabled={appsLoading}>
            <ArrowsClockwise size={16} aria-hidden="true" />
            {appsLoading ? 'Refreshing...' : 'Refresh'}
          </button>
        }
      />
      <ErrorMsg error={appsErr} />
      {apps.length > 0 && (
        <div className="tracker-toolbar">
          <div className="field">
            <label htmlFor="tracker-search">Search applications</label>
            <input id="tracker-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Role, company, location, or notes" />
          </div>
          <div className="field">
            <label htmlFor="tracker-status-filter">Status</label>
            <select id="tracker-status-filter" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
              <option value="">All statuses</option>
              {STATUSES.map((status) => <option value={status} key={status}>{status.charAt(0).toUpperCase() + status.slice(1)}</option>)}
            </select>
          </div>
          <span className="tracker-count" aria-live="polite">{visibleApps.length} of {apps.length} applications</span>
        </div>
      )}

      {!appsLoading && apps.length === 0 && (
        <EmptyState icon={ListChecks} title="No tracked applications yet">
          Save a role from Discover, or save a completed analysis to start your tracker.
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
          Clear the search or choose another status to view your tracked roles.
        </EmptyState>
      )}

      {!appsLoading && visibleApps.length > 0 && (
        <div className="table-wrap">
          <table className="tracker-table">
            <thead>
              <tr>
                <th scope="col">Role</th>
                <th scope="col">Company</th>
                <th scope="col">Status</th>
                <th scope="col">Match</th>
                <th scope="col">Notes</th>
                <th scope="col">Updated</th>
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
                      onChange={(event) => updateApplicationField(application.id, 'title', event.target.value)}
                      onBlur={(event) => updateApp(application.id, { title: event.target.value })}
                      aria-label={`Role for ${application.title}`}
                    />
                    <input
                      type="text"
                      value={application.location || ''}
                      maxLength={200}
                      onChange={(event) => updateApplicationField(application.id, 'location', event.target.value)}
                      onBlur={(event) => updateApp(application.id, { location: event.target.value })}
                      aria-label={`Location for ${application.title}`}
                    />
                    <input
                      type="url"
                      value={application.url || ''}
                      maxLength={2000}
                      onChange={(event) => updateApplicationField(application.id, 'url', event.target.value)}
                      onBlur={(event) => updateApp(application.id, { url: event.target.value })}
                      aria-label={`Posting URL for ${application.title}`}
                    />
                    {application.url && (
                      <a className="caption-3 text-link" href={application.url} target="_blank" rel="noreferrer">Open posting</a>
                    )}
                  </td>
                  <td>
                    <input
                      type="text"
                      value={application.company || ''}
                      maxLength={300}
                      onChange={(event) => updateApplicationField(application.id, 'company', event.target.value)}
                      onBlur={(event) => updateApp(application.id, { company: event.target.value })}
                      aria-label={`Company for ${application.title}`}
                    />
                  </td>
                  <td>
                    <select
                      className="status-select body-6"
                      value={application.status}
                      disabled={updatingAppId === application.id}
                      onChange={(event) => updateApp(application.id, { status: event.target.value })}
                      aria-label={`Status for ${application.title}`}
                    >
                      {STATUSES.map((status) => (
                        <option key={status} value={status}>{status.charAt(0).toUpperCase() + status.slice(1)}</option>
                      ))}
                    </select>
                  </td>
                  <td className="body-6">{application.match_score ?? '-'}</td>
                  <td>
                    <input
                      type="text"
                      value={application.notes || ''}
                      placeholder="Add notes..."
                      onChange={(event) => updateApplicationField(application.id, 'notes', event.target.value)}
                      onBlur={(event) => updateApp(application.id, { notes: event.target.value })}
                      aria-label={`Notes for ${application.title}`}
                    />
                  </td>
                  <td className="caption-3 muted">{formatDate(application.updated_at)}</td>
                  <td>
                    <button
                      className={`btn btn-sm ${pendingDeleteId === application.id ? 'btn-danger' : 'btn-quiet'}`}
                      type="button"
                      onBlur={() => setPendingDeleteId(null)}
                      onClick={() => deleteApp(application.id)}
                    >
                      <Trash size={16} aria-hidden="true" />
                      {pendingDeleteId === application.id ? 'Confirm delete' : 'Delete'}
                    </button>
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
