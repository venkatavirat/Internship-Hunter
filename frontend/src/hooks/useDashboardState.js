import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, AuthRequiredError, clearApiCredentials, setApiCredentials } from '../api.js'

const emptyProfile = {
  name: '',
  email: '',
  location: '',
  education: '',
  skills: '',
  interests: '',
  resume_text: '',
}

function profileToForm(profile) {
  return {
    name: profile.name || '',
    email: profile.email || '',
    location: profile.location || '',
    education: profile.education || '',
    skills: profile.skills || '',
    interests: profile.interests || '',
    resume_text: profile.resume_text || '',
  }
}

export function useDashboardState(setTab) {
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

  const [query, setQuery] = useState('software engineering intern')
  const [jobs, setJobs] = useState([])
  const [jobsLoading, setJobsLoading] = useState(false)
  const [jobsErr, setJobsErr] = useState('')
  const [jobWarnings, setJobWarnings] = useState([])
  const [jobsSearched, setJobsSearched] = useState('')
  const [savingJobId, setSavingJobId] = useState(null)

  const [jdText, setJdText] = useState('')
  const [analyzeResume, setAnalyzeResume] = useState('')
  const [analyzeSkills, setAnalyzeSkills] = useState('')
  const [analyzeInterests, setAnalyzeInterests] = useState('')
  const [analysis, setAnalysis] = useState(null)
  const [analyzeLoading, setAnalyzeLoading] = useState(false)
  const [analyzeErr, setAnalyzeErr] = useState('')

  const [resumeTargetRole, setResumeTargetRole] = useState('')
  const [resumeJd, setResumeJd] = useState('')
  const [resumeText, setResumeText] = useState('')
  const [resumeResult, setResumeResult] = useState(null)
  const [resumeLoading, setResumeLoading] = useState(false)
  const [resumeErr, setResumeErr] = useState('')
  const [resumeMsg, setResumeMsg] = useState('')

  const [apps, setApps] = useState([])
  const [appsLoading, setAppsLoading] = useState(false)
  const [appsErr, setAppsErr] = useState('')
  const [updatingAppId, setUpdatingAppId] = useState(null)
  const [pendingDeleteId, setPendingDeleteId] = useState(null)

  const handleApiError = useCallback((error, setError, epoch) => {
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
      const data = await api.getProfile()
      const form = profileToForm(data)
      setProfile(form)
      setAnalyzeResume(form.resume_text)
      setAnalyzeSkills(form.skills)
      setAnalyzeInterests(form.interests)
      setResumeText(form.resume_text)
      return true
    } catch (error) {
      handleApiError(error, setProfileErr, epoch)
      return false
    }
  }, [handleApiError])

  const loadApps = useCallback(async (options = {}) => {
    const epoch = authEpochRef.current
    // Background refreshes must not replace the table with a skeleton and
    // remount inputs while a user is editing a row.
    const silent = Boolean(options?.silent)
    if (!silent) setAppsLoading(true)
    setAppsErr('')
    try {
      const data = await api.listApplications()
      setApps(data)
      return true
    } catch (error) {
      handleApiError(error, setAppsErr, epoch)
      return false
    } finally {
      if (!silent) setAppsLoading(false)
    }
  }, [handleApiError])

  useEffect(() => {
    api.health().then(setHealth).catch((error) => setHealthError(error.message))
    loadProfile()
    loadApps()
  }, [loadProfile, loadApps])

  async function onSubmitAuth(event) {
    event.preventDefault()
    if (!authUser || !authPass) {
      setAuthError('Enter both username and password.')
      return
    }
    setAuthLoading(true)
    setAuthError('')
    setApiCredentials(authUser, authPass)
    authEpochRef.current += 1
    const profileOk = await loadProfile()
    const appsOk = await loadApps()
    setAuthLoading(false)
    if (profileOk && appsOk) {
      setAuthRequired(false)
      setAuthPass('')
      setAuthError('')
    } else {
      clearApiCredentials()
      authEpochRef.current += 1
      setAuthError('Sign in failed. Check your username and password.')
    }
  }

  async function onSaveProfile(event) {
    event.preventDefault()
    setProfileSaving(true)
    setProfileErr('')
    setProfileMsg('')
    try {
      const saved = await api.saveProfile(profile)
      const form = profileToForm(saved)
      setProfile(form)
      setProfileMsg('Profile saved locally.')
      if (!analyzeResume) setAnalyzeResume(form.resume_text)
      if (!analyzeSkills) setAnalyzeSkills(form.skills)
      if (!analyzeInterests) setAnalyzeInterests(form.interests)
      if (!resumeText) setResumeText(form.resume_text)
    } catch (error) {
      handleApiError(error, setProfileErr)
    } finally {
      setProfileSaving(false)
    }
  }

  async function onSearch(event) {
    event?.preventDefault()
    if (!query.trim()) {
      setJobsErr('Enter search keywords, for example "python intern".')
      return
    }
    setJobsLoading(true)
    setJobsErr('')
    setJobWarnings([])
    try {
      const data = await api.searchJobs(query.trim(), 20)
      setJobs(data.results || [])
      setJobsSearched(data.query)
      setJobWarnings(data.warnings || [])
    } catch (error) {
      handleApiError(error, setJobsErr)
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
      await loadApps({ silent: true })
      setTab('tracker')
    } catch (error) {
      handleApiError(error, setAppsErr)
      // Stay on Discover so the user can retry or inspect the error.
    } finally {
      setSavingJobId(null)
    }
  }

  async function onAnalyze(event) {
    event.preventDefault()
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
    } catch (error) {
      handleApiError(error, setAnalyzeErr)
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
    } catch (error) {
      handleApiError(error, setAnalyzeErr)
    }
  }

  async function onResumeAssist(event) {
    event.preventDefault()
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
    } catch (error) {
      handleApiError(error, setResumeErr)
    } finally {
      setResumeLoading(false)
    }
  }

  async function onResumeUpload(event) {
    const file = event.target.files?.[0]
    if (!file) return
    setResumeErr('')
    setResumeMsg('')
    try {
      const data = await api.extractResume(file)
      setResumeText(data.text || '')
      setAnalyzeResume((previous) => previous || data.text || '')
      setResumeMsg(`Extracted text from ${data.filename} (${data.characters} chars). Review and edit before saving.`)
    } catch (error) {
      handleApiError(error, setResumeErr)
    } finally {
      event.target.value = ''
    }
  }

  const updateSeq = useRef({})

  async function updateApp(id, patch) {
    const seq = (updateSeq.current[id] || 0) + 1
    updateSeq.current[id] = seq
    setUpdatingAppId(id)
    setAppsErr('')
    // Optimistic local update. Merge back only fields that were patched so a
    // slower/stale PATCH response (e.g. status) cannot overwrite a newer local
    // edit (e.g. notes) when updates overlap.
    setApps((previous) => previous.map((item) => (item.id === id ? { ...item, ...patch } : item)))
    try {
      const updated = await api.updateApplication(id, patch)
      if (updateSeq.current[id] === seq) {
        setApps((previous) => previous.map((item) => {
          if (item.id !== id) return item
          const next = { ...item }
          for (const key of Object.keys(patch)) {
            if (Object.prototype.hasOwnProperty.call(updated, key)) next[key] = updated[key]
          }
          if (Object.prototype.hasOwnProperty.call(updated, 'updated_at')) next.updated_at = updated.updated_at
          return next
        }))
      }
    } catch (error) {
      if (updateSeq.current[id] === seq) {
        handleApiError(error, setAppsErr)
        // Restore server state without hiding the table or remounting inputs.
        await loadApps({ silent: true })
      }
    } finally {
      if (updateSeq.current[id] === seq) {
        setUpdatingAppId(null)
      }
    }
  }

  async function deleteApp(id) {
    if (pendingDeleteId !== id) {
      setPendingDeleteId(id)
      return
    }
    setPendingDeleteId(null)
    try {
      await api.deleteApplication(id)
      setApps((previous) => previous.filter((item) => item.id !== id))
    } catch (error) {
      handleApiError(error, setAppsErr)
    }
  }

  const aiStatus = useMemo(() => {
    if (healthError) return { label: 'Backend not reachable', cls: 'bad' }
    if (!health) return { label: 'Checking backend', cls: 'warn' }
    if (health.ai_configured) return { label: `AI: ${health.ai_mode}`, cls: 'ok' }
    return { label: 'AI not configured', cls: 'warn' }
  }, [health, healthError])

  return {
    health,
    healthError,
    aiStatus,
    authRequired,
    authUser,
    setAuthUser,
    authPass,
    setAuthPass,
    authError,
    authLoading,
    onSubmitAuth,
    profile,
    setProfile,
    profileMsg,
    profileErr,
    profileSaving,
    onSaveProfile,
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
    jdText,
    setJdText,
    analyzeResume,
    setAnalyzeResume,
    analyzeSkills,
    setAnalyzeSkills,
    analyzeInterests,
    setAnalyzeInterests,
    analysis,
    analyzeLoading,
    analyzeErr,
    onAnalyze,
    saveAnalysisToTracker,
    resumeTargetRole,
    setResumeTargetRole,
    resumeJd,
    setResumeJd,
    resumeText,
    setResumeText,
    resumeResult,
    resumeLoading,
    resumeErr,
    resumeMsg,
    onResumeAssist,
    onResumeUpload,
    apps,
    setApps,
    appsLoading,
    appsErr,
    updatingAppId,
    loadApps,
    updateApp,
    deleteApp,
    pendingDeleteId,
    setPendingDeleteId,
  }
}
