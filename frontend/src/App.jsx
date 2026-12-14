import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, AuthRequiredError, setApiCredentials } from './api'

const TABS = [
  { id: 'discover', label: 'Discover' },
  { id: 'analyze', label: 'Analyze Match' },
  { id: 'resume', label: 'Resume Assist' },
  { id: 'tracker', label: 'Tracker' },
  { id: 'profile', label: 'Profile' },
]

const emptyProfile = { name: '', email: '', location: '', education: '', skills: '', interests: '', resume_text: '' }

function scoreClass(score) {
  if (score >= 70) return 'good'
  if (score >= 45) return 'mid'
  return 'low'
}

function formatDate(value) {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 10)
  return d.toLocaleDateString()
}

function ErrorMsg({ error }) {
  if (!error) return null
  return <div className="message error">{error}</div>
}
function SuccessMsg({ message }) {
  if (!message) return null
  return <div className="message success">{message}</div>
}

export default function App() {
  const [tab, setTab] = useState('discover')
  const [health, setHealth] = useState(null)
  const [healthError, setHealthError] = useState('')
  const [authRequired, setAuthRequired] = useState(false)
  const [authUser, setAuthUser] = useState('')
  const [authPass, setAuthPass] = useState('')
  const [authError, setAuthError] = useState('')
  const [authLoading, setAuthLoading] = useState(false)
  const authEpochRef = useRef(0)

  const [profile, setProfile] = useState(emptyProfile)
  const [profileMsg, setProfileMsg] = useState('')
  const [profileErr, setProfileErr] = useState('')
  const [profileSaving, setProfileSaving] = useState(false)

  // Discover
  const [query, setQuery] = useState('software engineering intern')
  const [jobs, setJobs] = useState([])
  const [jobsLoading, setJobsLoading] = useState(false)
  const [jobsErr, setJobsErr] = useState('')
  const [jobsSearched, setJobsSearched] = useState('')
  const [savingJobId, setSavingJobId] = useState(null)

  // Analyze
  const [jdText, setJdText] = useState('')
  const [analyzeResume, setAnalyzeResume] = useState('')
  const [analyzeSkills, setAnalyzeSkills] = useState('')
  const [analyzeInterests, setAnalyzeInterests] = useState('')
  const [analysis, setAnalysis] = useState(null)
  const [analyzeLoading, setAnalyzeLoading] = useState(false)
  const [analyzeErr, setAnalyzeErr] = useState('')

  // Resume assist
  const [resumeTargetRole, setResumeTargetRole] = useState('')
  const [resumeJd, setResumeJd] = useState('')
  const [resumeText, setResumeText] = useState('')
  const [resumeResult, setResumeResult] = useState(null)
  const [resumeLoading, setResumeLoading] = useState(false)
  const [resumeErr, setResumeErr] = useState('')
  const [resumeMsg, setResumeMsg] = useState('')

  // Tracker
  const [apps, setApps] = useState([])
  const [appsLoading, setAppsLoading] = useState(false)
  const [appsErr, setAppsErr] = useState('')
  const [updatingAppId, setUpdatingAppId] = useState(null)

  const handleApiError = useCallback((error, setError, epoch) => {
    // Ignore 401s from requests that started before the user signed in.
    if (epoch !== undefined && epoch !== authEpochRef.current) return
    const needsAuth = error instanceof AuthRequiredError
      || error?.name === 'AuthRequiredError'
      || error?.status === 401
      || error?.message === 'Authentication required'
    if (needsAuth) {
      setAuthRequired(true)
      return
    }
    if (setError) setError(error.message)
  }, [])

  const loadProfile = useCallback(async () => {
    const epoch = authEpochRef.current
    try {
      const p = await api.getProfile()
      setProfile({
        name: p.name || '', email: p.email || '', location: p.location || '',
        education: p.education || '', skills: p.skills || '', interests: p.interests || '', resume_text: p.resume_text || '',
      })
      setAnalyzeResume(p.resume_text || '')
      setAnalyzeSkills(p.skills || '')
      setAnalyzeInterests(p.interests || '')
      setResumeText(p.resume_text || '')
      return true
    } catch (e) {
      handleApiError(e, setProfileErr, epoch)
      return false
    }
  }, [handleApiError])

  const loadApps = useCallback(async () => {
    const epoch = authEpochRef.current
    setAppsLoading(true)
    setAppsErr('')
    try {
      const data = await api.listApplications()
      setApps(data)
      return true
    } catch (e) {
      handleApiError(e, setAppsErr, epoch)
      return false
    } finally {
      setAppsLoading(false)
    }
  }, [handleApiError])

  useEffect(() => {
    api.health()
      .then(setHealth)
      .catch((e) => setHealthError(e.message))
    loadProfile()
    loadApps()
  }, [loadProfile, loadApps])

  async function onSubmitAuth(e) {
    e.preventDefault()
    if (!authUser || !authPass) {
      setAuthError('Enter both username and password.')
      return
    }
    setAuthLoading(true)
    setAuthError('')
    setApiCredentials(authUser, authPass)
    // Invalidate in-flight unauthorized requests so they cannot re-open the modal.
    authEpochRef.current += 1
    const profileOk = await loadProfile()
    const appsOk = await loadApps()
    setAuthLoading(false)
    if (profileOk && appsOk) {
      setAuthRequired(false)
      setAuthPass('')
      setAuthError('')
    } else {
      setAuthError('Sign-in failed. Check your username and password.')
    }
  }

  async function onSaveProfile(e) {
    e.preventDefault()
    setProfileSaving(true)
    setProfileErr('')
    setProfileMsg('')
    try {
      const saved = await api.saveProfile(profile)
      setProfile({
        name: saved.name || '', email: saved.email || '', location: saved.location || '',
        education: saved.education || '', skills: saved.skills || '', interests: saved.interests || '', resume_text: saved.resume_text || '',
      })
      setProfileMsg('Profile saved locally.')
      if (!analyzeResume) setAnalyzeResume(saved.resume_text || '')
      if (!analyzeSkills) setAnalyzeSkills(saved.skills || '')
      if (!analyzeInterests) setAnalyzeInterests(saved.interests || '')
      if (!resumeText) setResumeText(saved.resume_text || '')
    } catch (e2) {
      handleApiError(e2, setProfileErr)
    } finally {
      setProfileSaving(false)
    }
  }

  async function onSearch(e) {
    e?.preventDefault()
    if (!query.trim()) {
      setJobsErr('Enter search keywords, for example "python intern".')
      return
    }
    setJobsLoading(true)
    setJobsErr('')
    try {
      const data = await api.searchJobs(query.trim(), 20)
      setJobs(data.results || [])
      setJobsSearched(data.query)
    } catch (e2) {
      handleApiError(e2, setJobsErr)
      setJobs([])
    } finally {
      setJobsLoading(false)
    }
  }

  function prepareJobAnalysis(job) {
    const text = `Title: ${job.title}\nCompany: ${job.company}\nLocation: ${job.location}\nURL: ${job.url}\n\n${job.description || ''}`.trim()
    setJdText(text)
    setResumeJd(text)
    setAnalysis(null)
    setAnalyzeErr('')
    setTab('analyze')
  }

  async function saveJob(job) {
    if (savingJobId === job.id) return
    setSavingJobId(job.id)
    setAppsErr('')
    try {
      await api.createApplication({
        job_id: job.id,
        source: job.source,
        title: job.title,
        company: job.company,
        location: job.location || '',
        url: job.url || '',
        status: 'saved',
        notes: '',
        job_description: job.description || '',
        match_score: null,
      })
      await loadApps()
      setTab('tracker')
    } catch (e) {
      handleApiError(e, setAppsErr)
      setTab('tracker')
    } finally {
      setSavingJobId(null)
    }
  }

  async function onAnalyze(e) {
    e.preventDefault()
    if (jdText.trim().length < 20) {
      setAnalyzeErr('Paste a job description of at least 20 characters.')
      return
    }
    setAnalyzeLoading(true)
    setAnalyzeErr('')
    setAnalysis(null)
    try {
      const data = await api.analyze({
        job_description: jdText,
        resume_text: analyzeResume || profile.resume_text || '',
        skills: analyzeSkills || profile.skills || '',
        interests: analyzeInterests || profile.interests || '',
      })
      setAnalysis(data)
    } catch (e2) {
      handleApiError(e2, setAnalyzeErr)
    } finally {
      setAnalyzeLoading(false)
    }
  }

  async function saveAnalysisToTracker() {
    if (!analysis) return
    const title = analysis.analysis?.role_title || 'Analyzed role'
    try {
      await api.createApplication({
        job_id: '',
        source: 'manual-analysis',
        title,
        company: '',
        location: '',
        url: '',
        status: 'saved',
        notes: `Verdict: ${analysis.suitability?.verdict || ''}`,
        job_description: jdText,
        match_score: analysis.suitability?.score ?? null,
      })
      await loadApps()
      setTab('tracker')
    } catch (e) {
      handleApiError(e, setAnalyzeErr)
    }
  }

  async function onResumeAssist(e) {
    e.preventDefault()
    if (resumeJd.trim().length < 20 || resumeText.trim().length < 20) {
      setResumeErr('Provide a job description and resume text of at least 20 characters each.')
      return
    }
    setResumeLoading(true)
    setResumeErr('')
    setResumeMsg('')
    setResumeResult(null)
    try {
      const data = await api.resumeAssist({
        job_description: resumeJd,
        resume_text: resumeText,
        target_role: resumeTargetRole,
      })
      setResumeResult(data)
    } catch (e2) {
      handleApiError(e2, setResumeErr)
    } finally {
      setResumeLoading(false)
    }
  }

  async function onResumeUpload(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setResumeErr('')
    setResumeMsg('')
    try {
      const data = await api.extractResume(file)
      setResumeText(data.text || '')
      setAnalyzeResume((prev) => prev || data.text || '')
      setResumeMsg(`Extracted text from ${data.filename} (${data.characters} chars). Review and edit before saving.`)
    } catch (e2) {
      handleApiError(e2, setResumeErr)
    } finally {
      e.target.value = ''
    }
  }

  async function updateApp(id, patch) {
    if (updatingAppId === id) return
    setUpdatingAppId(id)
    setAppsErr('')
    try {
      const updated = await api.updateApplication(id, patch)
      setApps((prev) => prev.map((a) => (a.id === id ? updated : a)))
    } catch (e) {
      handleApiError(e, setAppsErr)
    } finally {
      setUpdatingAppId(null)
    }
  }

  async function deleteApp(id) {
    if (!confirm('Delete this tracked application?')) return
    try {
      await api.deleteApplication(id)
      setApps((prev) => prev.filter((a) => a.id !== id))
    } catch (e) {
      handleApiError(e, setAppsErr)
    }
  }

  const aiStatus = useMemo(() => {
    if (healthError) return { label: 'Backend not reachable', cls: 'bad' }
    if (!health) return { label: 'Checking backend...', cls: 'warn' }
    if (health.ai_configured) return { label: `AI: ${health.ai_mode}`, cls: 'ok' }
    return { label: 'AI not configured', cls: 'warn' }
  }, [health, healthError])

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <h1>AI Internship Hunter</h1>
          <p>Discover internships, analyze fit, tailor your resume, and track applications.</p>
        </div>
        <div className="header-right">
          <span className={`pill ${aiStatus.cls}`}><span className="dot" />{aiStatus.label}</span>
          {health?.env && <span className="pill">env: {health.env}</span>}
        </div>
      </header>

      {healthError && <div className="message error">Could not reach backend API. Start the backend on port 8000 (see PROJECT.md). Details: {healthError}</div>}

      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t.id} className={`tab ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>{t.label}</button>
        ))}
      </nav>

      <main className="layout">
        {tab === 'discover' && (
          <section className="panel">
            <h2>Discover internships</h2>
            <p className="sub">Searches free public job sources (Remotive, Arbeitnow) and normalizes results. Use keywords like "python intern", "data analyst intern", or "frontend intern".</p>
            <form className="row" onSubmit={onSearch}>
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="e.g. software engineering intern" style={{ flex: 1, minWidth: 240 }} />
              <button className="btn" type="submit" disabled={jobsLoading || !query.trim()}>{jobsLoading ? 'Searching...' : 'Search'}</button>
            </form>
            <ErrorMsg error={jobsErr} />
            {jobsSearched && <p className="small muted" style={{ marginTop: 10 }}>Showing {jobs.length} result(s) for "{jobsSearched}".</p>}
            <div className="results">
              {jobs.map((job) => (
                <article className="job-card" key={`${job.source}-${job.id}`}>
                  <div className="row spread">
                    <div>
                      <h3>{job.title}</h3>
                      <div className="job-meta">
                        <span>{job.company || 'Unknown company'}</span>
                        <span>{job.location || 'Location not specified'}</span>
                        <span>Source: {job.source}</span>
                        {job.posted_at && <span>Posted: {formatDate(job.posted_at)}</span>}
                      </div>
                    </div>
                  </div>
                  {job.tags?.length > 0 && (
                    <div className="tags">{job.tags.slice(0, 8).map((t) => <span className="tag" key={t}>{t}</span>)}</div>
                  )}
                  <div className="job-desc">{(job.description || '').slice(0, 350)}{(job.description || '').length > 350 ? '...' : ''}</div>
                  <div className="card-actions">
                    <button className="btn small" onClick={() => prepareJobAnalysis(job)}>Analyze fit</button>
                    <button className="btn small secondary" onClick={() => saveJob(job)} disabled={savingJobId === job.id}>
                      {savingJobId === job.id ? 'Saving...' : 'Save to tracker'}
                    </button>
                    {job.url && <a className="btn small secondary" href={job.url} target="_blank" rel="noreferrer">Open posting</a>}
                  </div>
                </article>
              ))}
              {!jobsLoading && !jobsSearched && <div className="empty">Search above to discover internships from free public job sources.</div>}
              {!jobsLoading && jobs.length === 0 && jobsSearched && <div className="empty">No results found. Try broader keywords like "intern" or "junior".</div>}
            </div>
          </section>
        )}

        {tab === 'analyze' && (
          <section className="panel">
            <h2>Analyze job fit</h2>
            <p className="sub">Paste a job description and your profile/resume. The AI extracts requirements, scores suitability, and identifies skill gaps.</p>
            <ErrorMsg error={analyzeErr} />
            <div className="split">
              <form onSubmit={onAnalyze}>
                <div className="field">
                  <label>Job description *</label>
                  <textarea value={jdText} onChange={(e) => setJdText(e.target.value)} placeholder="Paste the internship/job description here..." required minLength={20} />
                </div>
                <div className="field">
                  <label>Your resume / profile text</label>
                  <textarea value={analyzeResume} onChange={(e) => setAnalyzeResume(e.target.value)} placeholder="Paste your resume text or summary..." style={{ minHeight: 120 }} />
                  <div className="hint">Tip: save your resume in the Profile tab to reuse it here.</div>
                </div>
                <div className="grid-2">
                  <div className="field">
                    <label>Skills</label>
                    <input type="text" value={analyzeSkills} onChange={(e) => setAnalyzeSkills(e.target.value)} placeholder="Python, SQL, React..." />
                  </div>
                  <div className="field">
                    <label>Interests</label>
                    <input type="text" value={analyzeInterests} onChange={(e) => setAnalyzeInterests(e.target.value)} placeholder="backend, ML, fintech..." />
                  </div>
                </div>
                <div className="row">
                  <button className="btn" type="submit" disabled={analyzeLoading || jdText.trim().length < 20}>{analyzeLoading ? 'Analyzing...' : 'Analyze match'}</button>
                  {analysis && <button type="button" className="btn secondary" onClick={saveAnalysisToTracker}>Save to tracker</button>}
                </div>
              </form>

              <div>
                {!analysis && !analyzeLoading && <div className="empty">Analysis results will appear here.</div>}
                {analyzeLoading && <div className="empty">Analyzing with AI... this may take a moment.</div>}
                {analysis && (
                  <div>
                    <div className="score-wrap">
                      <div className={`score ${scoreClass(analysis.suitability?.score ?? 0)}`}>{analysis.suitability?.score ?? 0}</div>
                      <div>
                        <div className="score-label">{analysis.suitability?.verdict || 'Match result'}</div>
                        <div className="small muted">Model: {analysis.model_used || 'unknown'}</div>
                      </div>
                    </div>

                    <div className="section-title">Role</div>
                    <div className="kv">
                      <div className="k">Title</div><div>{analysis.analysis?.role_title || '-'}</div>
                      <div className="k">Seniority</div><div>{analysis.analysis?.seniority || '-'}</div>
                    </div>
                    {analysis.analysis?.summary && <p className="small" style={{ marginTop: 10 }}>{analysis.analysis.summary}</p>}

                    <div className="section-title">Required skills</div>
                    <div className="tags">{(analysis.analysis?.required_skills || []).map((s) => <span className="tag" key={s}>{s}</span>)}</div>

                    {(analysis.analysis?.preferred_skills || []).length > 0 && <>
                      <div className="section-title">Preferred skills</div>
                      <div className="tags">{analysis.analysis.preferred_skills.map((s) => <span className="tag" key={s}>{s}</span>)}</div>
                    </>}

                    <div className="section-title">Strengths</div>
                    <ul className="list">{(analysis.suitability?.strengths || []).map((s, i) => <li key={i}>{s}</li>)}</ul>

                    <div className="section-title">Gaps</div>
                    <ul className="list">{(analysis.suitability?.gaps || []).map((s, i) => <li key={i}>{s}</li>)}</ul>

                    <div className="section-title">Recommendations</div>
                    <ul className="list">{(analysis.suitability?.recommendations || []).map((s, i) => <li key={i}>{s}</li>)}</ul>

                    {(analysis.suitability?.skill_gap_analysis || []).length > 0 && <>
                      <div className="section-title">Skill gap breakdown</div>
                      <div className="table-wrap">
                        <table>
                          <thead><tr><th>Skill</th><th>Status</th><th>Suggestion</th></tr></thead>
                          <tbody>
                            {analysis.suitability.skill_gap_analysis.map((g, i) => (
                              <tr key={i}>
                                <td>{g.skill}</td>
                                <td>{g.status}</td>
                                <td>{g.suggestion}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>}
                  </div>
                )}
              </div>
            </div>
          </section>
        )}

        {tab === 'resume' && (
          <section className="panel">
            <h2>Resume assistance</h2>
            <p className="sub">Get truthful, job-specific suggestions for tailoring your resume. The tool will not invent experience or credentials.</p>
            <ErrorMsg error={resumeErr} />
            <SuccessMsg message={resumeMsg} />
            <div className="split">
              <form onSubmit={onResumeAssist}>
                <div className="field">
                  <label>Target role (optional)</label>
                  <input type="text" value={resumeTargetRole} onChange={(e) => setResumeTargetRole(e.target.value)} placeholder="e.g. Backend Engineering Intern" />
                </div>
                <div className="field">
                  <label>Job description *</label>
                  <textarea value={resumeJd} onChange={(e) => setResumeJd(e.target.value)} placeholder="Paste the job description..." required minLength={20} />
                </div>
                <div className="field">
                  <label>Your resume text *</label>
                  <textarea value={resumeText} onChange={(e) => setResumeText(e.target.value)} placeholder="Paste your resume text..." required minLength={20} style={{ minHeight: 180 }} />
                  <div className="hint">You can also upload a PDF/TXT to extract text.</div>
                </div>
                <div className="row">
                  <label className="btn secondary" style={{ cursor: 'pointer' }}>
                    Upload PDF/TXT
                    <input type="file" accept=".pdf,.txt,text/plain,application/pdf" onChange={onResumeUpload} style={{ display: 'none' }} />
                  </label>
                  <button className="btn" type="submit" disabled={resumeLoading || resumeJd.trim().length < 20 || resumeText.trim().length < 20}>
                    {resumeLoading ? 'Generating...' : 'Get suggestions'}
                  </button>
                </div>
              </form>

              <div>
                {!resumeResult && !resumeLoading && <div className="empty">Tailoring suggestions will appear here.</div>}
                {resumeLoading && <div className="empty">Generating suggestions...</div>}
                {resumeResult && (
                  <div>
                    <div className="small muted" style={{ marginBottom: 10 }}>Model: {resumeResult.model_used || 'unknown'}</div>
                    <div className="message info">{resumeResult.caution}</div>

                    <div className="section-title">Tailored summary</div>
                    <div className="pre">{resumeResult.tailored_summary || '-'}</div>

                    <div className="section-title">Suggested bullets</div>
                    <ul className="list">{(resumeResult.suggested_bullets || []).map((b, i) => <li key={i}>{b}</li>)}</ul>

                    <div className="section-title">Keywords to add (only if true)</div>
                    <div className="tags">{(resumeResult.keywords_to_add || []).map((k) => <span className="tag" key={k}>{k}</span>)}</div>

                    <div className="section-title">Formatting tips</div>
                    <ul className="list">{(resumeResult.formatting_tips || []).map((t, i) => <li key={i}>{t}</li>)}</ul>
                  </div>
                )}
              </div>
            </div>
          </section>
        )}

        {tab === 'tracker' && (
          <section className="panel">
            <div className="row spread" style={{ marginBottom: 8 }}>
              <div>
                <h2>Application tracker</h2>
                <p className="sub" style={{ marginBottom: 0 }}>Track saved jobs and application status locally in SQLite.</p>
              </div>
              <button className="btn secondary" onClick={loadApps} disabled={appsLoading}>{appsLoading ? 'Refreshing...' : 'Refresh'}</button>
            </div>
            <ErrorMsg error={appsErr} />
            {apps.length === 0 && !appsLoading ? (
              <div className="empty">No tracked applications yet. Save a job from Discover or save an analysis.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Role</th>
                      <th>Company</th>
                      <th>Status</th>
                      <th>Match</th>
                      <th>Notes</th>
                      <th>Updated</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {apps.map((a) => (
                      <tr key={a.id}>
                        <td>
                          <div style={{ fontWeight: 600 }}>{a.title}</div>
                          <div className="small muted">{a.location || ''}</div>
                          {a.url && <a className="small" href={a.url} target="_blank" rel="noreferrer">Posting</a>}
                        </td>
                        <td>{a.company || '-'}</td>
                        <td>
                          <select className="status-select" value={a.status} disabled={updatingAppId === a.id} onChange={(e) => updateApp(a.id, { status: e.target.value })}>
                            <option value="saved">Saved</option>
                            <option value="applied">Applied</option>
                            <option value="interview">Interview</option>
                            <option value="offer">Offer</option>
                            <option value="rejected">Rejected</option>
                          </select>
                        </td>
                        <td>{a.match_score ?? '-'}</td>
                        <td>
                          <input
                            type="text"
                            value={a.notes || ''}
                            placeholder="Add notes..."
                            disabled={updatingAppId === a.id}
                            onChange={(e) => setApps((prev) => prev.map((x) => x.id === a.id ? { ...x, notes: e.target.value } : x))}
                            onBlur={(e) => updateApp(a.id, { notes: e.target.value })}
                          />
                        </td>
                        <td className="small muted">{formatDate(a.updated_at)}</td>
                        <td>
                          <button className="btn small danger" onClick={() => deleteApp(a.id)}>Delete</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {tab === 'profile' && (
          <section className="panel">
            <h2>Your profile</h2>
            <p className="sub">Stored locally in SQLite. This information is used to prefill analysis and resume assistance.</p>
            <ErrorMsg error={profileErr} />
            <SuccessMsg message={profileMsg} />
            <form onSubmit={onSaveProfile}>
              <div className="grid-2">
                <div className="field">
                  <label>Name</label>
                  <input type="text" value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} />
                </div>
                <div className="field">
                  <label>Email</label>
                  <input type="email" value={profile.email} onChange={(e) => setProfile({ ...profile, email: e.target.value })} />
                </div>
              </div>
              <div className="grid-2">
                <div className="field">
                  <label>Location</label>
                  <input type="text" value={profile.location} onChange={(e) => setProfile({ ...profile, location: e.target.value })} placeholder="City, Country / Remote" />
                </div>
                <div className="field">
                  <label>Education</label>
                  <input type="text" value={profile.education} onChange={(e) => setProfile({ ...profile, education: e.target.value })} placeholder="Degree, school, year" />
                </div>
              </div>
              <div className="field">
                <label>Skills</label>
                <input type="text" value={profile.skills} onChange={(e) => setProfile({ ...profile, skills: e.target.value })} placeholder="Python, JavaScript, SQL, React..." />
              </div>
              <div className="field">
                <label>Interests / target roles</label>
                <input type="text" value={profile.interests} onChange={(e) => setProfile({ ...profile, interests: e.target.value })} placeholder="Backend internships, data engineering, ML..." />
              </div>
              <div className="field">
                <label>Resume text</label>
                <textarea value={profile.resume_text} onChange={(e) => setProfile({ ...profile, resume_text: e.target.value })} placeholder="Paste your resume text here..." style={{ minHeight: 220 }} />
                <div className="hint">You can also extract text from a PDF in the Resume Assist tab.</div>
              </div>
              <button className="btn" type="submit" disabled={profileSaving}>{profileSaving ? 'Saving...' : 'Save profile'}</button>
            </form>
          </section>
        )}
      </main>

      {authRequired && (
        <div className="modal-backdrop">
          <form className="modal" onSubmit={onSubmitAuth}>
            <h2>Sign in</h2>
            <p className="sub">This deployment requires credentials to view and store your data.</p>
            <ErrorMsg error={authError} />
            <div className="field">
              <label>Username</label>
              <input type="text" value={authUser} onChange={(e) => setAuthUser(e.target.value)} autoComplete="username" required />
            </div>
            <div className="field">
              <label>Password</label>
              <input type="password" value={authPass} onChange={(e) => setAuthPass(e.target.value)} autoComplete="current-password" required />
            </div>
            <button className="btn" type="submit" disabled={authLoading}>{authLoading ? 'Signing in...' : 'Sign in'}</button>
          </form>
        </div>
      )}

      <div className="footer-note">
        AI suggestions are advisory. Verify all claims before applying. Provider keys stay on the backend and are never shown in the UI.
      </div>
    </div>
  )
}
