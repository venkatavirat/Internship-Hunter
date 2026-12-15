import { ArrowSquareOut, MagnifyingGlass } from '@phosphor-icons/react'
import { EmptyState, ErrorMsg, InfoMsg, PanelHeader, SkeletonList } from '../../components/Ui.jsx'
import { formatDate } from '../../lib/format.js'

export default function DiscoverPanel({ state }) {
  const {
    query,
    setQuery,
    jobs,
    jobsLoading,
    jobsErr,
    jobWarnings,
    jobsSearched,
    savingJobId,
    onSearch,
    prepareJobAnalysis,
    saveJob,
  } = state

  return (
    <section className="dashboard-panel">
      <PanelHeader
        eyebrow="Discover"
        title="Discover internships"
        description="Search free public job sources with one query. Open a posting, send it to fit analysis, or save it to your tracker."
      />

      <form className="search-form" onSubmit={onSearch} role="search">
        <label className="sr-only" htmlFor="job-query">Search keywords</label>
        <MagnifyingGlass size={20} aria-hidden="true" />
        <input
          id="job-query"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="e.g. software engineering intern"
        />
        <button className="btn btn-primary" type="submit" disabled={jobsLoading || !query.trim()}>
          {jobsLoading ? 'Searching...' : 'Search'}
        </button>
      </form>

      <ErrorMsg error={jobsErr} />

      {jobWarnings.length > 0 && (
        <InfoMsg>
          {jobWarnings.join(' ')}
        </InfoMsg>
      )}

      {jobsSearched && (
        <p className="body-6 muted result-summary">
          Showing {jobs.length} result{jobs.length === 1 ? '' : 's'} for {jobsSearched}.
        </p>
      )}

      {jobsLoading && <SkeletonList count={3} />}

      {!jobsLoading && jobs.length > 0 && (
        <div className="results">
          {jobs.map((job) => (
            <article className="job-card" key={`${job.source}-${job.id}`}>
              <div className="job-card-head">
                <div>
                  <h3 className="title-2">{job.title}</h3>
                  <div className="job-meta caption-3">
                    <span>{job.company || 'Unknown company'}</span>
                    <span>{job.location || 'Location not specified'}</span>
                    <span>Source: {job.source}</span>
                    {job.posted_at && <span>Posted: {formatDate(job.posted_at)}</span>}
                  </div>
                </div>
              </div>
              {job.tags?.length > 0 && (
                <div className="tags">
                  {job.tags.slice(0, 8).map((tag, index) => (
                    <span className="tag caption-3" key={`${tag}-${index}`}>{tag}</span>
                  ))}
                </div>
              )}
              <p className="job-desc body-6">
                {(job.description || '').slice(0, 350)}
                {(job.description || '').length > 350 ? '...' : ''}
              </p>
              <div className="card-actions">
                <button className="btn btn-secondary btn-sm" type="button" onClick={() => prepareJobAnalysis(job)}>
                  Analyze fit
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  type="button"
                  onClick={() => saveJob(job)}
                  disabled={savingJobId === job.id}
                >
                  {savingJobId === job.id ? 'Saving...' : 'Save to tracker'}
                </button>
                {job.url && (
                  <a className="btn btn-quiet btn-sm" href={job.url} target="_blank" rel="noreferrer">
                    Open posting <ArrowSquareOut size={16} aria-hidden="true" />
                  </a>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      {!jobsLoading && !jobsSearched && (
        <EmptyState
          icon={MagnifyingGlass}
          title="Your next search starts here"
        >
          Search above to discover internships from free public job sources.
        </EmptyState>
      )}

      {!jobsLoading && jobs.length === 0 && jobsSearched && (
        <EmptyState
          icon={MagnifyingGlass}
          title="No results for that query"
        >
          {jobWarnings.length > 0
            ? 'The job sources reported a problem. Try again shortly or use broader keywords.'
            : 'Try broader keywords such as intern, junior, or a skill name.'}
        </EmptyState>
      )}
    </section>
  )
}
