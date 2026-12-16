import { ArrowSquareOut, BookmarkSimple, MagnifyingGlass } from '@phosphor-icons/react'
import { EmptyState, ErrorMsg, InfoMsg, PanelHeader, SkeletonList } from '../../components/Ui.jsx'
import { formatDate } from '../../lib/format.js'

export default function DiscoverPanel({ state }) {
  const {
    query, setQuery, jobs, jobsLoading, jobsErr, jobWarnings, jobsSearched, savingJobId,
    onSearch, prepareJobAnalysis, saveJob,
    jobFilters, setJobFilters, jobPage, jobTotal, savedSearches, onSaveSearch, onApplySavedSearch, onDeleteSavedSearch, selectedJob, openJobDetails, setSelectedJob,
  } = state

  function updateFilter(key, value) {
    setJobFilters((prev) => ({ ...prev, [key]: value }))
  }

  const totalPages = Math.max(1, Math.ceil((jobTotal || 0) / 20))

  return (
    <section className="dashboard-panel">
      <PanelHeader
        eyebrow="Discover"
        title="Discover internships"
        description="Search persisted job listings from free sources. Filters/sorting apply to real stored results."
      />

      <form className="search-form" onSubmit={(e) => onSearch(e, { page: 1 })} role="search">
        <label className="sr-only" htmlFor="job-query">Search keywords</label>
        <MagnifyingGlass size={20} aria-hidden="true" />
        <input id="job-query" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="e.g. software engineering intern" />
        <button className="btn btn-primary" type="submit" disabled={jobsLoading || !query.trim()}>{jobsLoading ? 'Searching...' : 'Search'}</button>
        <button className="btn btn-secondary" type="button" onClick={onSaveSearch} disabled={!query.trim()}>Save search</button>
      </form>

      <div className="grid-3" style={{ marginTop: 10 }}>
        <div className="field"><label>Location</label><input value={jobFilters.location} onChange={(e)=>updateFilter('location', e.target.value)} placeholder="City/region" /></div>
        <div className="field"><label>Country</label><input value={jobFilters.country} onChange={(e)=>updateFilter('country', e.target.value)} placeholder="India / Germany..." /></div>
        <div className="field"><label>Source</label>
          <select value={jobFilters.source} onChange={(e)=>updateFilter('source', e.target.value)}>
            <option value="">All sources</option><option value="remotive">Remotive</option><option value="arbeitnow">Arbeitnow</option><option value="jobicy">Jobicy</option>
          </select>
        </div>
        <div className="field"><label>Work mode</label>
          <select value={jobFilters.work_mode} onChange={(e)=>updateFilter('work_mode', e.target.value)}>
            <option value="">Any</option><option value="remote">Remote</option><option value="hybrid">Hybrid</option><option value="onsite">On-site</option><option value="unknown">Unknown</option>
          </select>
        </div>
        <div className="field"><label>Category</label>
          <select value={jobFilters.category} onChange={(e)=>updateFilter('category', e.target.value)}>
            <option value="">Any</option><option value="internship">Internship</option><option value="entry_level">Entry level</option><option value="job">Job</option>
          </select>
        </div>
        <div className="field"><label>Sort</label>
          <select value={jobFilters.sort} onChange={(e)=>updateFilter('sort', e.target.value)}>
            <option value="recent">Most recent</option><option value="company">Company</option><option value="title">Title</option>
          </select>
        </div>
      </div>
      <label className="small muted" style={{ display:'inline-flex', gap:8, marginTop:8 }}>
        <input type="checkbox" checked={!!jobFilters.include_expired} onChange={(e)=>updateFilter('include_expired', e.target.checked)} /> Include expired/old listings
      </label>

      <ErrorMsg error={jobsErr} />
      {jobWarnings.length > 0 && <InfoMsg>{jobWarnings.join(' ')}</InfoMsg>}

      {savedSearches?.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div className="k">Saved searches</div>
          <div className="chips" style={{ marginTop: 6 }}>
            {savedSearches.map((s) => (
              <span key={s.id} className="chip" style={{ display:'inline-flex', gap:6, alignItems:'center' }}>
                <button type="button" className="btn-quiet" onClick={() => onApplySavedSearch(s)} title="Run saved search">{s.name || s.query}</button>
                <button type="button" className="btn-quiet" onClick={() => onDeleteSavedSearch(s.id)} aria-label={`Delete ${s.name || s.query}`}>?</button>
              </span>
            ))}
          </div>
        </div>
      )}

      {jobsSearched && <p className="body-6 muted result-summary">Showing {jobs.length} of {jobTotal} result{jobTotal === 1 ? '' : 's'} for {jobsSearched} (page {jobPage}/{totalPages}).</p>}

      {jobsLoading && <SkeletonList count={3} />}

      {!jobsLoading && jobs.length > 0 && (
        <div className="results">
          {jobs.map((job) => (
            <article className="job-card" key={`${job.source}-${job.id}-${job.db_id || ''}`}>
              <div className="job-card-head">
                <div>
                  <h3 className="title-2">{job.title}</h3>
                  <div className="job-meta caption-3">
                    <span>{job.company || 'Unknown company'}</span>
                    <span>{job.location || 'Location not specified'}</span>
                    <span>Source: {job.source}</span>
                    {job.work_mode && <span>{job.work_mode}</span>}
                    {job.posted_at && <span>Posted: {formatDate(job.posted_at)}</span>}
                  </div>
                </div>
              </div>
              {job.tags?.length > 0 && (
                <div className="tags">{job.tags.slice(0, 8).map((tag, index) => <span className="tag caption-3" key={`${tag}-${index}`}>{tag}</span>)}</div>
              )}
              <p className="job-desc body-6">{(job.description || '').slice(0, 280)}{(job.description || '').length > 280 ? '...' : ''}</p>
              <div className="card-actions">
                <button className="btn btn-secondary btn-sm" type="button" onClick={() => openJobDetails(job)}>Details</button>
                <button className="btn btn-secondary btn-sm" type="button" onClick={() => prepareJobAnalysis(job)}>Analyze fit</button>
                <button className="btn btn-secondary btn-sm" type="button" onClick={() => saveJob(job)} disabled={savingJobId === job.id}>{savingJobId === job.id ? 'Saving...' : 'Save to tracker'}</button>
                {(job.application_url || job.url) && <a className="btn btn-quiet btn-sm" href={job.application_url || job.url} target="_blank" rel="noreferrer">Open posting <ArrowSquareOut size={16} aria-hidden="true" /></a>}
              </div>
            </article>
          ))}
        </div>
      )}

      {!jobsLoading && jobsSearched && totalPages > 1 && (
        <div className="btn-row" style={{ marginTop: 12 }}>
          <button className="btn btn-secondary btn-sm" type="button" disabled={jobPage <= 1} onClick={() => onSearch(null, { page: jobPage - 1, discover: false })}>Prev</button>
          <span className="small muted">Page {jobPage} / {totalPages}</span>
          <button className="btn btn-secondary btn-sm" type="button" disabled={jobPage >= totalPages} onClick={() => onSearch(null, { page: jobPage + 1, discover: false })}>Next</button>
        </div>
      )}

      {!jobsLoading && !jobsSearched && (
        <EmptyState icon={MagnifyingGlass} title="Your next search starts here">Search above to discover internships from free public job sources.</EmptyState>
      )}

      {!jobsLoading && jobs.length === 0 && jobsSearched && (
        <EmptyState icon={MagnifyingGlass} title="No results for that query">
          {jobWarnings.length > 0 ? 'The job sources reported a problem. Try again shortly or use broader keywords.' : 'Try broader keywords or loosen filters.'}
        </EmptyState>
      )}

      {selectedJob && (
        <div className="result-card" style={{ marginTop: 14 }}>
          <div style={{ display:'flex', justifyContent:'space-between', gap:12, alignItems:'start' }}>
            <div>
              <h3>{selectedJob.title}</h3>
              <p className="muted small">{selectedJob.company || 'Unknown company'} ? {selectedJob.location || 'Location not specified'} ? {selectedJob.source}</p>
              <p className="small muted">Work mode: {selectedJob.work_mode || 'unknown'} {selectedJob.country ? `? Country: ${selectedJob.country}` : ''} {selectedJob.category ? `? Category: ${selectedJob.category}` : ''}</p>
            </div>
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => setSelectedJob(null)}>Close</button>
          </div>
          {selectedJob.salary_text ? <p className="small"><strong>Compensation (source):</strong> {selectedJob.salary_text}</p> : null}
          {selectedJob.required_skills?.length ? <p className="small"><strong>Skills:</strong> {selectedJob.required_skills.join(', ')}</p> : null}
          <div className="divider" />
          <p className="small" style={{ whiteSpace:'pre-wrap' }}>{(selectedJob.description || '').slice(0, 4000) || 'No description provided by source.'}</p>
          <div className="btn-row" style={{ marginTop: 10 }}>
            <button className="btn btn-secondary btn-sm" type="button" onClick={() => prepareJobAnalysis(selectedJob)}>Analyze fit</button>
            <button className="btn btn-secondary btn-sm" type="button" onClick={() => saveJob(selectedJob)}>Save to tracker</button>
            {(selectedJob.application_url || selectedJob.url) && <a className="btn btn-quiet btn-sm" href={selectedJob.application_url || selectedJob.url} target="_blank" rel="noreferrer"><BookmarkSimple size={16} aria-hidden="true" /> Original posting</a>}
          </div>
        </div>
      )}
    </section>
  )
}
