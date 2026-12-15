import { ArrowsClockwise, ListChecks, Trash } from '@phosphor-icons/react'
import { EmptyState, ErrorMsg, PanelHeader } from '../../components/Ui.jsx'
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
  } = state

  function updateNotes(id, value) {
    setApps((previous) => previous.map((item) => (item.id === id ? { ...item, notes: value } : item)))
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

      {!appsLoading && apps.length > 0 && (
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
              {apps.map((application) => (
                <tr key={application.id}>
                  <td>
                    <div className="body-4">{application.title}</div>
                    <div className="caption-3 muted">{application.location || ''}</div>
                    {application.url && (
                      <a className="caption-3 text-link" href={application.url} target="_blank" rel="noreferrer">Posting</a>
                    )}
                  </td>
                  <td className="body-6">{application.company || '-'}</td>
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
                      onChange={(event) => updateNotes(application.id, event.target.value)}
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
