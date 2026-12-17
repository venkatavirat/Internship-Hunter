import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  ArrowSquareOut,
  BookmarkSimple,
  CaretDown,
  Clock,
  MagnifyingGlass,
  MapPin,
  SlidersHorizontal,
  X,
} from '@phosphor-icons/react'
import { EmptyState, ErrorMsg, InfoMsg, PanelHeader, SkeletonList } from '../../components/Ui.jsx'
import { formatDate } from '../../lib/format.js'

const SOURCES = [
  ['remotive', 'Remotive'],
  ['arbeitnow', 'Arbeitnow'],
  ['jobicy', 'Jobicy'],
]

const DEFAULT_FILTERS = {
  source: '',
  location: '',
  country: '',
  skills: '',
  work_mode: '',
  category: '',
  sort: 'relevance',
  include_expired: false,
}

const STARTER_QUERIES = [
  'Software Engineering Intern',
  'Backend Developer',
  'Data Analyst',
  'Frontend Developer',
  'Machine Learning Intern',
]

function categoryLabel(category) {
  if (category === 'internship') return 'Internship'
  if (category === 'entry_level') return 'Entry level'
  if (category === 'job') return 'Full-time / other'
  return ''
}

function isJobTracked(apps, job) {
  return (apps || []).some((app) => (
    (job.url && app.url === job.url)
    || (job.id && job.source === app.source && String(job.id) === app.job_id)
  ))
}

function resultFreshness(job) {
  if (job.is_expired || job.freshness === 'expired') return 'Not seen by source for 45+ days'
  if (job.freshness === 'freshly_fetched') return 'Fetched from source just now'
  return 'Previously stored listing'
}

function sourceStatusLabel(source) {
  if (source.status === 'available') return `${source.result_count} checked now`
  if (source.status === 'partial') return `${source.result_count} · partial results`
  if (source.status === 'unavailable') return 'Unavailable'
  if (source.status === 'cached') return `Saved data · ${formatDate(source.checked_at)}`
  if (source.status === 'not_requested') return 'Not requested'
  return 'Not checked'
}

function MatchSummary({ match }) {
  if (!match) {
    return <p className="match-empty small">Match against your saved profile to see evidence and skill gaps.</p>
  }
  return (
    <div className="match-content">
      <div className="match-score-row">
        <div className="match-score" aria-label={`Deterministic match score ${match.overall_score} out of 100`}>
          <strong>{match.overall_score}</strong><span>/100</span>
        </div>
        <div>
          <strong>{String(match.match_category || '').replaceAll('_', ' ')}</strong>
          <p className="small muted">{match.ai_used ? 'AI explanation · deterministic score' : 'Deterministic score'}</p>
        </div>
      </div>
      {match.ai_status === 'unavailable' && <InfoMsg>{match.ai_note || 'AI unavailable; deterministic matching remains active.'}</InfoMsg>}
      {match.match_category === 'insufficient_data' && <InfoMsg>Add profile evidence to improve confidence. This score is not a hiring prediction.</InfoMsg>}
      <p className="body-6">{match.explanation}</p>
      <div className="match-skill-grid">
        <div><strong>Matched skills</strong><p>{match.matching_skills?.length ? match.matching_skills.join(', ') : 'None identified'}</p></div>
        <div><strong>Missing required</strong><p>{match.missing_required_skills?.length ? match.missing_required_skills.join(', ') : 'None identified'}</p></div>
        <div><strong>Missing preferred</strong><p>{match.missing_preferred_skills?.length ? match.missing_preferred_skills.join(', ') : 'None identified'}</p></div>
        <div><strong>Eligibility</strong><p>{match.eligibility_concerns?.length ? match.eligibility_concerns.join('; ') : 'No explicit concerns detected. Verify the original posting.'}</p></div>
      </div>
      <p className="small muted">Confidence: {match.confidence?.label || 'low'} ({Math.round((match.confidence?.overall || 0) * 100)}%). A score is an estimate, not a selection guarantee.</p>
      <details className="score-breakdown">
        <summary>View score breakdown</summary>
        <div className="score-breakdown-list">
          {(match.score_breakdown || []).map((component) => (
            <div className="breakdown-row" key={component.key}>
              <strong>{component.label}</strong>
              <span>{component.points_earned}/{component.points_possible} points · {component.status}</span>
              {component.notes?.length > 0 && <p>{component.notes.join(' ')}</p>}
            </div>
          ))}
        </div>
      </details>
    </div>
  )
}

export default function DiscoverPanel({ state }) {
  const {
    query, setQuery, jobSuggestions, suggestionErr, roleSuggestions, sourceStatuses,
    jobs, jobsLoading, jobsErr, jobWarnings, jobsSearched, hasSearched, savingJobId,
    onSearch, prepareJobAnalysis, saveJob,
    matchResults, matchLoadingIds, matchErrors, batchMatching, matchJobKey, onMatchJob, onMatchVisibleJobs,
    jobFilters, setJobFilters, jobPage, jobTotal, savedSearches, onSaveSearch, onApplySavedSearch, onDeleteSavedSearch,
    selectedJob, jobDetailsLoading, openJobDetails, closeJobDetails,
    apps, currentUser, openAuthModal,
  } = state
  const [suggestionsOpen, setSuggestionsOpen] = useState(false)
  const [activeSuggestion, setActiveSuggestion] = useState(-1)
  const [saveSearchOpen, setSaveSearchOpen] = useState(false)
  const [saveSearchName, setSaveSearchName] = useState('')
  const [saveSearchBusy, setSaveSearchBusy] = useState(false)
  const inputId = useId()
  const listId = useId()
  const dialogRef = useRef(null)

  useEffect(() => {
    if (selectedJob && dialogRef.current && !dialogRef.current.open) {
      dialogRef.current.showModal()
    }
  }, [selectedJob])

  const suggestions = useMemo(() => {
    const text = query.trim().toLocaleLowerCase()
    if (!text) return []
    const terms = text.split(/\s+/)
    return [...new Set([...(jobSuggestions || []), ...(roleSuggestions || [])])]
      .filter((item) => terms.every((term) => item.toLocaleLowerCase().includes(term)))
      .slice(0, 7)
  }, [jobSuggestions, query, roleSuggestions])

  function updateFilter(key, value) {
    setJobFilters((previous) => ({ ...previous, [key]: value }))
  }

  function chooseSuggestion(value) {
    setQuery(value)
    setSuggestionsOpen(false)
    setActiveSuggestion(-1)
    void onSearch(null, { query: value, page: 1 })
  }

  function handleSearchKeyDown(event) {
    if (event.key === 'ArrowDown' && suggestions.length) {
      event.preventDefault()
      setSuggestionsOpen(true)
      setActiveSuggestion((index) => (index + 1) % suggestions.length)
    } else if (event.key === 'ArrowUp' && suggestions.length) {
      event.preventDefault()
      setSuggestionsOpen(true)
      setActiveSuggestion((index) => (index <= 0 ? suggestions.length - 1 : index - 1))
    } else if (event.key === 'Escape') {
      setSuggestionsOpen(false)
      setActiveSuggestion(-1)
    } else if (event.key === 'Enter' && suggestionsOpen && activeSuggestion >= 0) {
      event.preventDefault()
      chooseSuggestion(suggestions[activeSuggestion])
    }
  }

  function closeDetails() {
    if (dialogRef.current?.open) dialogRef.current.close()
    closeJobDetails()
  }

  const totalPages = Math.max(1, Math.ceil((jobTotal || 0) / 20))
  const startItem = jobTotal > 0 ? ((jobPage - 1) * 20) + 1 : 0
  const endItem = jobTotal > 0 ? ((jobPage - 1) * 20) + jobs.length : 0
  const detailMatch = selectedJob ? matchResults[matchJobKey(selectedJob)] : null

  async function handleSaveSearchSubmit(event) {
    event.preventDefault()
    if (!saveSearchName.trim()) return
    setSaveSearchBusy(true)
    const ok = await onSaveSearch(saveSearchName.trim())
    setSaveSearchBusy(false)
    if (ok) {
      setSaveSearchOpen(false)
      setSaveSearchName('')
    }
  }

  return (
    <section className="dashboard-panel discover-panel">
      <PanelHeader
        eyebrow="Discover"
        title="Find your next opportunity"
        description="Search public listings with any role, skill, or keyword. Source refreshes happen only after you submit a search; suggestions never trigger external job-source calls."
      />

      <form className="discovery-search" onSubmit={(event) => {
        setSuggestionsOpen(false)
        setActiveSuggestion(-1)
        void onSearch(event, { page: 1 })
      }} role="search">
        <div className="role-search-wrap">
          <label className="sr-only" htmlFor={inputId}>Search any role, skill, or keyword</label>
          <MagnifyingGlass className="role-search-icon" size={22} aria-hidden="true" />
          <input
            id={inputId}
            className="role-search-input"
            type="search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={suggestionsOpen && suggestions.length > 0}
            aria-controls={listId}
            aria-activedescendant={activeSuggestion >= 0 ? `${listId}-${activeSuggestion}` : undefined}
            autoComplete="off"
            value={query}
            onFocus={() => setSuggestionsOpen(true)}
            onBlur={() => window.setTimeout(() => setSuggestionsOpen(false), 120)}
            onKeyDown={handleSearchKeyDown}
            onChange={(event) => {
              setQuery(event.target.value)
              setSuggestionsOpen(true)
              setActiveSuggestion(-1)
            }}
            placeholder="Search any role, skill, or keyword"
            maxLength={100}
          />
          {query && (
            <button className="icon-button" type="button" aria-label="Clear search" onClick={() => {
              setQuery('')
              setSuggestionsOpen(false)
            }}>
              <X size={18} aria-hidden="true" />
            </button>
          )}
          {suggestionsOpen && suggestions.length > 0 && (
            <ul id={listId} className="role-suggestions" role="listbox" aria-label="Job title suggestions">
              {suggestions.map((suggestion, index) => (
                <li
                  id={`${listId}-${index}`}
                  className={index === activeSuggestion ? 'is-active' : ''}
                  key={suggestion}
                  role="option"
                  aria-selected={index === activeSuggestion}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => chooseSuggestion(suggestion)}
                >
                  <MagnifyingGlass size={16} aria-hidden="true" />
                  <span>{suggestion}</span>
                  {index === activeSuggestion && <span className="suggestion-hint">Enter</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
        <button className="btn btn-primary" type="submit" disabled={jobsLoading}>
          <MagnifyingGlass size={18} aria-hidden="true" />
          {jobsLoading ? 'Searching sources…' : 'Search jobs'}
        </button>
        <button
          className="btn btn-secondary"
          type="button"
          onClick={() => {
            if (!currentUser) {
              openAuthModal('Sign in to save searches to your account.')
              return
            }
            setSaveSearchName(query.trim() || 'Saved search')
            setSaveSearchOpen((open) => !open)
          }}
          disabled={jobsLoading}
        >
          Save search
        </button>
      </form>

      {saveSearchOpen && currentUser && (
        <form className="save-search-inline" onSubmit={handleSaveSearchSubmit}>
          <label className="sr-only" htmlFor="save-search-name">Saved search name</label>
          <input
            id="save-search-name"
            type="text"
            value={saveSearchName}
            maxLength={200}
            onChange={(event) => setSaveSearchName(event.target.value)}
            placeholder="Name this saved search"
            required
          />
          <button className="btn btn-primary btn-sm" type="submit" disabled={saveSearchBusy || !saveSearchName.trim()}>
            {saveSearchBusy ? 'Saving…' : 'Save'}
          </button>
          <button className="btn btn-quiet btn-sm" type="button" onClick={() => setSaveSearchOpen(false)} disabled={saveSearchBusy}>
            Cancel
          </button>
        </form>
      )}

      {suggestionErr && <p className="small muted" role="status">Saved title suggestions are unavailable. You can still search any text.</p>}

      <div className="filter-toolbar">
        <div className="filter-toolbar-heading">
          <span className="filter-heading-icon"><SlidersHorizontal size={17} aria-hidden="true" /></span>
          <div><strong>Refine your search</strong><span>Filters apply to the same search context.</span></div>
        </div>
        <div className="discovery-filters">
          <div className="field">
            <label htmlFor="job-location">Location</label>
            <input id="job-location" value={jobFilters.location} onChange={(event) => updateFilter('location', event.target.value)} placeholder="City or region" />
          </div>
          <div className="field">
            <label htmlFor="job-country">Country</label>
            <input id="job-country" value={jobFilters.country} onChange={(event) => updateFilter('country', event.target.value)} placeholder="Country" />
          </div>
          <div className="field">
            <label htmlFor="job-skills">Skills</label>
            <input id="job-skills" value={jobFilters.skills} onChange={(event) => updateFilter('skills', event.target.value)} placeholder="Python, SQL" />
          </div>
          <div className="field">
            <label htmlFor="job-source">Source</label>
            <select id="job-source" value={jobFilters.source} onChange={(event) => updateFilter('source', event.target.value)}>
              <option value="">All available sources</option>
              {SOURCES.map(([value, label]) => <option value={value} key={value}>{label}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="job-work-mode">Work mode</label>
            <select id="job-work-mode" value={jobFilters.work_mode} onChange={(event) => updateFilter('work_mode', event.target.value)}>
              <option value="">Any work mode</option><option value="remote">Remote</option><option value="hybrid">Hybrid</option><option value="onsite">On-site</option><option value="unknown">Not specified</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="job-category">Employment &amp; level</label>
            <select id="job-category" value={jobFilters.category} onChange={(event) => updateFilter('category', event.target.value)}>
              <option value="">Any type or level</option><option value="internship">Internship</option><option value="entry_level">Entry level / New grad</option><option value="job">Other roles</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="job-sort">Sort by</label>
            <select
              id="job-sort"
              value={jobFilters.sort}
              onChange={(event) => {
                const nextSort = event.target.value
                updateFilter('sort', nextSort)
                if (hasSearched) void onSearch(null, { filters: { ...jobFilters, sort: nextSort }, page: 1, discover: false })
              }}
            >
              <option value="relevance">Relevance & freshness</option><option value="recent">Posting date</option><option value="company">Company</option><option value="title">Role title</option>
            </select>
          </div>
        </div>
        <div className="filter-toolbar-actions">
          <label className="checkbox-field">
            <input type="checkbox" checked={Boolean(jobFilters.include_expired)} onChange={(event) => updateFilter('include_expired', event.target.checked)} />
            <span>Include listings not seen in sources for 45+ days</span>
          </label>
          <button
            className="btn btn-quiet btn-sm"
            type="button"
            onClick={() => {
              setJobFilters(DEFAULT_FILTERS)
              if (hasSearched) void onSearch(null, { filters: DEFAULT_FILTERS, page: 1, discover: false })
            }}
          >
            Reset filters
          </button>
          <button className="btn btn-secondary btn-sm" type="button" onClick={() => onSearch(null, { page: 1, discover: false })} disabled={jobsLoading}>Apply filters</button>
        </div>
      </div>

      <ErrorMsg error={jobsErr} />
      {jobWarnings.length > 0 && <InfoMsg>{jobWarnings.join(' ')}</InfoMsg>}
      {sourceStatuses.length > 0 && (
        <div className="source-status-list" aria-live="polite" aria-label="Job source status">
          {sourceStatuses.filter((source) => source.status !== 'not_requested').map((source) => (
            <div className={`source-status source-status-${source.status}`} key={source.source}>
              <span className="source-status-dot" aria-hidden="true" />
              <strong>{source.source}</strong>
              <span>{sourceStatusLabel(source)}</span>
              {source.warning && <span className="source-status-warning">{source.warning}</span>}
            </div>
          ))}
        </div>
      )}

      {jobs.length > 0 && (
        <div className="results-toolbar">
          <div>
            <p className="eyebrow caption-3">Opportunities</p>
            <h3>
              Showing {startItem}–{endItem} of {jobTotal.toLocaleString()} {jobTotal === 1 ? 'listing' : 'listings'}
              {jobsSearched ? ` for “${jobsSearched}”` : ''}
            </h3>
          </div>
          <button className="btn btn-secondary btn-sm" type="button" disabled={batchMatching || jobsLoading} onClick={() => onMatchVisibleJobs(false)}>
            {batchMatching ? 'Matching visible jobs…' : currentUser ? 'Match visible jobs' : 'Sign in to match visible jobs'}
          </button>
          {matchErrors.visible && <span className="small text-danger" role="status">{matchErrors.visible}</span>}
        </div>
      )}

      {jobsLoading && <div aria-live="polite" aria-busy="true"><p className="small muted">Checking available public sources and saved listings…</p><SkeletonList count={3} /></div>}

      {!jobsLoading && jobs.length > 0 && (
        <div className="job-results">
          {jobs.map((job) => {
            const key = matchJobKey(job)
            const match = matchResults[key]
            const loading = matchLoadingIds[key]
            const error = matchErrors[key]
            const tracked = currentUser && isJobTracked(apps, job)
            const levelLabel = categoryLabel(job.category)
            return (
              <article className="opportunity-card" key={`${job.source}-${job.id}-${job.db_id || ''}`}>
                <div className="opportunity-card-main">
                  <div className="opportunity-heading">
                    <div className="opportunity-avatar" aria-hidden="true">{(job.company || job.source || '?').slice(0, 1).toUpperCase()}</div>
                    <div className="opportunity-title-wrap">
                      <h3>{job.title}</h3>
                      <p className="opportunity-company">{job.company || 'Company not specified'}</p>
                      <div className="opportunity-meta">
                        {job.location && <span><MapPin size={14} aria-hidden="true" />{job.location}</span>}
                        {job.work_mode && job.work_mode !== 'unknown' && <span>{job.work_mode}</span>}
                        {levelLabel && <span>{levelLabel}</span>}
                        {job.job_type && <span>{job.job_type}</span>}
                        {job.salary_text && <span>{job.salary_text}</span>}
                      </div>
                    </div>
                    {match && <span className="match-pill"><strong>{match.overall_score}</strong><span>match</span></span>}
                  </div>
                  <div className="opportunity-source-row">
                    <span className="source-badge">{job.source}</span>
                    <span className="freshness-label"><Clock size={14} aria-hidden="true" />{resultFreshness(job)}</span>
                    <span className="posted-date">{job.posted_at ? `Posted ${formatDate(job.posted_at)}` : 'Posting date not supplied'}</span>
                  </div>
                  {job.tags?.length > 0 && (
                    <div className="tags" aria-label="Skills and categories">
                      {job.tags.slice(0, 8).map((tag, index) => <span className="tag" key={`${tag}-${index}`}>{tag}</span>)}
                    </div>
                  )}
                  <p className="job-desc body-6">{(job.description || '').slice(0, 360)}{(job.description || '').length > 360 ? '…' : ''}</p>
                  <div className="opportunity-actions">
                    <button className="btn btn-secondary btn-sm" type="button" onClick={() => openJobDetails(job)}>View details</button>
                    <button className="btn btn-secondary btn-sm" type="button" onClick={() => prepareJobAnalysis(job)}>Analyze fit</button>
                    <button className="btn btn-primary btn-sm" type="button" onClick={() => saveJob(job)} disabled={savingJobId === job.id || tracked}>
                      <BookmarkSimple size={16} aria-hidden="true" />{tracked ? 'Saved in tracker' : savingJobId === job.id ? 'Saving…' : 'Save to tracker'}
                    </button>
                    {(job.application_url || job.url) && (
                      <a className="btn btn-quiet btn-sm" href={job.application_url || job.url} target="_blank" rel="noopener noreferrer">
                        Original posting <ArrowSquareOut size={15} aria-hidden="true" />
                      </a>
                    )}
                  </div>

                  <div className="match-disclosure">
                    <div className="match-disclosure-actions">
                      <button className="btn btn-quiet btn-sm" type="button" disabled={loading || !job.db_id} onClick={() => onMatchJob(job, false)}>
                        {loading ? 'Matching…' : match ? 'View match' : currentUser ? 'Match this job' : 'Sign in to match'}
                      </button>
                      {match && <button className="btn btn-quiet btn-sm" type="button" disabled={loading} onClick={() => onMatchJob(job, true)}>Refresh match</button>}
                      {error && <span className="small text-danger" role="status">{error}</span>}
                    </div>
                    {match && <MatchSummary match={match} />}
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {!jobsLoading && hasSearched && totalPages > 1 && (
        <nav className="pagination" aria-label="Job results pages">
          <button className="btn btn-secondary btn-sm" type="button" disabled={jobPage <= 1} onClick={() => onSearch(null, { page: jobPage - 1, discover: false })}>Previous</button>
          <span aria-current="page">Page {jobPage} of {totalPages}</span>
          <button className="btn btn-secondary btn-sm" type="button" disabled={jobPage >= totalPages} onClick={() => onSearch(null, { page: jobPage + 1, discover: false })}>Next</button>
        </nav>
      )}

      {!jobsLoading && !hasSearched && (
        <div className="discovery-onboarding">
          <EmptyState icon={MagnifyingGlass} title="Start with any role or skill">
            Search public internships and early-career roles across Remotive, Arbeitnow, and Jobicy — no sign-in required.
          </EmptyState>
          <div className="starter-chips" aria-label="Example internship searches">
            {STARTER_QUERIES.map((starter) => (
              <button
                key={starter}
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => chooseSuggestion(starter)}
              >
                {starter}
              </button>
            ))}
          </div>
        </div>
      )}

      {!jobsLoading && jobs.length === 0 && hasSearched && !jobsErr && (
        <div className="discovery-onboarding">
          <EmptyState icon={MagnifyingGlass} title="No matching listings found">
            {jobWarnings.length > 0
              ? 'Some sources were unavailable. Try again, change the filters, or search a broader phrase.'
              : 'Try a broader keyword or clear filters to check all available listings.'}
          </EmptyState>
          <div className="starter-chips">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setJobFilters(DEFAULT_FILTERS)
                void onSearch(null, { filters: DEFAULT_FILTERS, page: 1, discover: false })
              }}
            >
              Reset filters &amp; search saved
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onSearch(null, { page: 1, discover: true })}
            >
              Retry search
            </button>
          </div>
        </div>
      )}

      {savedSearches?.length > 0 && (
        <section className="saved-searches" aria-labelledby="saved-searches-heading">
          <div className="saved-searches-heading">
            <h3 id="saved-searches-heading">Saved searches</h3>
            <span>{savedSearches.length} saved</span>
          </div>
          <div className="saved-search-list">
            {savedSearches.map((item) => (
              <div className="saved-search-item" key={item.id}>
                <button type="button" className="saved-search-run" onClick={() => onApplySavedSearch(item)}>
                  <MagnifyingGlass size={16} aria-hidden="true" />
                  <span><strong>{item.name || item.query || 'All roles'}</strong><small>{item.query || 'Any role'} · Saved filters</small></span>
                  <CaretDown size={16} aria-hidden="true" />
                </button>
                <button type="button" className="icon-button" onClick={() => onDeleteSavedSearch(item.id)} aria-label={`Delete saved search ${item.name || item.query || item.id}`}>
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      <dialog className="job-dialog" ref={dialogRef} aria-labelledby="job-detail-title" onClose={closeJobDetails} onCancel={(event) => {
        event.preventDefault()
        closeDetails()
      }} onClick={(event) => {
        if (event.target === dialogRef.current) closeDetails()
      }}>
        {selectedJob && (
          <div className="job-dialog-content">
            <div className="job-dialog-header">
              <div>
                <p className="eyebrow caption-3">Job details · {selectedJob.source}</p>
                <h2 id="job-detail-title">{selectedJob.title}</h2>
                <p className="opportunity-company">{selectedJob.company || 'Company not specified'}</p>
              </div>
              <button className="icon-button" type="button" autoFocus aria-label="Close job details" onClick={closeDetails}><X size={20} aria-hidden="true" /></button>
            </div>
            {jobDetailsLoading && <p className="small muted" role="status">Loading complete listing…</p>}
            <div className="opportunity-meta job-dialog-meta">
              {selectedJob.location && <span><MapPin size={15} aria-hidden="true" />{selectedJob.location}</span>}
              {selectedJob.country && <span>{selectedJob.country}</span>}
              {selectedJob.work_mode && <span>{selectedJob.work_mode}</span>}
              {selectedJob.job_type && <span>{selectedJob.job_type}</span>}
              {selectedJob.posted_at && <span>Posted {formatDate(selectedJob.posted_at)}</span>}
            </div>
            <p className="small muted">{resultFreshness(selectedJob)} · Original source: {selectedJob.source}</p>
            {selectedJob.salary_text && <p className="job-detail-salary"><strong>Compensation as listed</strong><span>{selectedJob.salary_text}</span></p>}
            {selectedJob.required_skills?.length > 0 && (
              <section className="job-detail-section">
                <h3>Skills listed by the source</h3>
                <div className="tags">{selectedJob.required_skills.map((skill) => <span className="tag" key={skill}>{skill}</span>)}</div>
              </section>
            )}
            <section className="job-detail-section">
              <h3>Available description</h3>
              <p className="job-detail-description">{selectedJob.description || 'The source did not provide a description.'}</p>
            </section>
            <section className="job-detail-section">
              <h3>Profile match</h3>
              {detailMatch ? <MatchSummary match={detailMatch} /> : <p className="small muted">Match this job to view skills evidence, missing skills, eligibility notes, and score details.</p>}
            </section>
            <div className="job-dialog-actions">
              <button className="btn btn-secondary" type="button" onClick={() => {
                closeDetails()
                prepareJobAnalysis(selectedJob)
              }}>Analyze fit</button>
              <button
                className="btn btn-primary"
                type="button"
                onClick={() => saveJob(selectedJob)}
                disabled={savingJobId === selectedJob.id || (currentUser && isJobTracked(apps, selectedJob))}
              >
                <BookmarkSimple size={17} aria-hidden="true" />
                {currentUser && isJobTracked(apps, selectedJob) ? 'Saved in tracker' : savingJobId === selectedJob.id ? 'Saving…' : 'Add to tracker'}
              </button>
              {(selectedJob.application_url || selectedJob.url) && (
                <a className="btn btn-quiet" href={selectedJob.application_url || selectedJob.url} target="_blank" rel="noopener noreferrer">
                  Open original posting <ArrowSquareOut size={17} aria-hidden="true" />
                </a>
              )}
            </div>
          </div>
        )}
      </dialog>
    </section>
  )
}
