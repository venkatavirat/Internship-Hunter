import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, AuthRequiredError } from '../api.js'

const emptyProfile = {
  name: '',
  email: '',
  location: '',
  education: '',
  skills: '',
  interests: '',
  resume_text: '',
  phone: '',
  links: '',
  projects: '',
  experience: '',
  certifications: '',
}

const ROLE_SUGGESTIONS = [
  'Software Engineering Intern',
  'Frontend Developer',
  'Backend Developer',
  'Full Stack Developer',
  'Python Developer',
  'Java Developer',
  'Data Analyst',
  'Data Scientist',
  'Machine Learning Intern',
  'AI Engineer',
  'Cybersecurity Intern',
  'Cloud Engineer',
  'DevOps Engineer',
  'UI/UX Designer',
  'Product Management Intern',
  'Business Analyst',
]

function profileToForm(profile) {
  return {
    name: profile.name || '',
    email: profile.email || '',
    location: profile.location || '',
    education: profile.education || '',
    skills: profile.skills || '',
    interests: profile.interests || '',
    resume_text: profile.resume_text || '',
    phone: profile.phone || '',
    links: profile.links || '',
    projects: profile.projects || '',
    experience: profile.experience || '',
    certifications: profile.certifications || '',
  }
}

function trackedJobMatches(application, job) {
  const sameUrl = Boolean(job.url && application.url === job.url)
  const sameExternalId = Boolean(
    job.id && job.source === application.source && String(job.id) === application.job_id,
  )
  return sameUrl || sameExternalId
}

const defaultAutomationSettings = {
  enabled: false,
  paused: false,
  emergency_stop: false,
  daily_limit: 5,
  min_match_score: 70,
  allowed_locations: '',
  allowed_roles: '',
  excluded_companies: '',
  mode: 'manual_review_only',
  default_query: 'software engineering intern',
  schedule_frequency: 'daily',
  schedule_timezone: 'UTC',
  email_sync_enabled: false,
  email_sync_frequency: 'every_6h',
}

function automationSettingsToForm(settings = {}) {
  return {
    enabled: Boolean(settings.enabled),
    paused: Boolean(settings.paused),
    emergency_stop: Boolean(settings.emergency_stop),
    daily_limit: settings.daily_limit ?? defaultAutomationSettings.daily_limit,
    min_match_score: settings.min_match_score ?? defaultAutomationSettings.min_match_score,
    allowed_locations: settings.allowed_locations || '',
    allowed_roles: settings.allowed_roles || '',
    excluded_companies: settings.excluded_companies || '',
    mode: settings.mode || defaultAutomationSettings.mode,
    default_query: settings.default_query || defaultAutomationSettings.default_query,
    schedule_frequency: settings.schedule_frequency || defaultAutomationSettings.schedule_frequency,
    schedule_timezone: settings.schedule_timezone || defaultAutomationSettings.schedule_timezone,
    email_sync_enabled: Boolean(settings.email_sync_enabled),
    email_sync_frequency: settings.email_sync_frequency || defaultAutomationSettings.email_sync_frequency,
  }
}

export function useDashboardState(setTab) {
  const [health, setHealth] = useState(null)
  const [healthError, setHealthError] = useState('')
  const [currentUser, setCurrentUser] = useState(null)
  const [authChecking, setAuthChecking] = useState(true)
  const [demoAvailable, setDemoAvailable] = useState(false)
  const [authModalOpen, setAuthModalOpen] = useState(false)
  const [authMode, setAuthMode] = useState('login')
  const [authEmail, setAuthEmail] = useState('')
  const [authPass, setAuthPass] = useState('')
  const [authError, setAuthError] = useState('')
  const [authPrompt, setAuthPrompt] = useState('')
  const [authLoading, setAuthLoading] = useState(false)
  const authEpochRef = useRef(0)

  const [profile, setProfile] = useState(emptyProfile)
  const [profileMsg, setProfileMsg] = useState('')
  const [profileErr, setProfileErr] = useState('')
  const [profileSaving, setProfileSaving] = useState(false)

  const [query, setQuery] = useState('')
  const [jobSuggestions, setJobSuggestions] = useState([])
  const [suggestionErr, setSuggestionErr] = useState('')
  const [sourceStatuses, setSourceStatuses] = useState([])
  const [jobs, setJobs] = useState([])
  const [jobsLoading, setJobsLoading] = useState(false)
  const [jobsErr, setJobsErr] = useState('')
  const [jobWarnings, setJobWarnings] = useState([])
  const [jobsSearched, setJobsSearched] = useState('')
  const [hasSearched, setHasSearched] = useState(false)
  const [savingJobId, setSavingJobId] = useState(null)
  const [jobFilters, setJobFilters] = useState({ source: '', location: '', country: '', skills: '', work_mode: '', category: '', sort: 'relevance', include_expired: false })
  const [jobPage, setJobPage] = useState(1)
  const [jobTotal, setJobTotal] = useState(0)
  const [savedSearches, setSavedSearches] = useState([])
  const [selectedJob, setSelectedJob] = useState(null)
  const [jobDetailsLoading, setJobDetailsLoading] = useState(false)
  const jobDetailsRequestVersionRef = useRef(0)
  const [matchResults, setMatchResults] = useState({})
  const [matchLoadingIds, setMatchLoadingIds] = useState({})
  const [matchErrors, setMatchErrors] = useState({})
  const [batchMatching, setBatchMatching] = useState(false)
  const matchRequestVersionRef = useRef(0)
  const searchRequestVersionRef = useRef(0)
  const suggestionRequestVersionRef = useRef(0)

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
  const [resumeUploadLoading, setResumeUploadLoading] = useState(false)
  const [resumeDownloading, setResumeDownloading] = useState(false)
  const [resumeDownloadFormat, setResumeDownloadFormat] = useState('')
  const [resumeErr, setResumeErr] = useState('')
  const [resumeMsg, setResumeMsg] = useState('')
  const [resumeFilename, setResumeFilename] = useState('')
  const [resumeStructured, setResumeStructured] = useState(null)
  const [resumeVersions, setResumeVersions] = useState([])
  const [resumeVersionsLoading, setResumeVersionsLoading] = useState(false)
  const [resumeVersionsErr, setResumeVersionsErr] = useState('')
  const [resumeVersionSaving, setResumeVersionSaving] = useState(false)
  const [resumeCompareLeft, setResumeCompareLeft] = useState('')
  const [resumeCompareRight, setResumeCompareRight] = useState('')
  const [resumeCompare, setResumeCompare] = useState(null)
  const [resumeCompareLoading, setResumeCompareLoading] = useState(false)
  const [resumePreview, setResumePreview] = useState(null)
  const [resumePreviewLoading, setResumePreviewLoading] = useState(false)

  const [apps, setApps] = useState([])
  const [appsLoading, setAppsLoading] = useState(false)
  const [appsErr, setAppsErr] = useState('')
  const [appsMsg, setAppsMsg] = useState('')
  const [updatingAppId, setUpdatingAppId] = useState(null)
  const [pendingDeleteId, setPendingDeleteId] = useState(null)
  const appsLoadVersionRef = useRef(0)

  const [automation, setAutomation] = useState(null)
  const [automationSettings, setAutomationSettings] = useState(defaultAutomationSettings)
  const [automationLoading, setAutomationLoading] = useState(false)
  const [automationSaving, setAutomationSaving] = useState(false)
  const [automationQueueActingId, setAutomationQueueActingId] = useState(null)
  const [automationErr, setAutomationErr] = useState('')
  const [automationMsg, setAutomationMsg] = useState('')

  const [emailOverview, setEmailOverview] = useState(null)
  const [emailLoading, setEmailLoading] = useState(false)
  const [emailErr, setEmailErr] = useState('')
  const [emailMsg, setEmailMsg] = useState('')
  const [emailBusy, setEmailBusy] = useState('')

  const [aiStatusDetail, setAiStatusDetail] = useState(null)
  const [aiStatusLoading, setAiStatusLoading] = useState(false)
  const [aiStatusErr, setAiStatusErr] = useState('')

  const openAuthModal = useCallback((prompt = '', mode = 'login') => {
    setAuthError('')
    setAuthPrompt(prompt)
    setAuthMode(mode)
    setAuthModalOpen(true)
  }, [])

  const closeAuthModal = useCallback(() => {
    setAuthModalOpen(false)
    setAuthError('')
    setAuthPrompt('')
  }, [])

  const resetPrivateState = useCallback(() => {
    matchRequestVersionRef.current += 1
    appsLoadVersionRef.current += 1
    setProfile(emptyProfile)
    setProfileMsg('')
    setProfileErr('')
    setApps([])
    setAppsErr('')
    setAppsMsg('')
    setMatchResults({})
    setMatchErrors({})
    setMatchLoadingIds({})
    setBatchMatching(false)
    setSavedSearches([])
    setAnalysis(null)
    setAnalyzeErr('')
    setAnalyzeResume('')
    setAnalyzeSkills('')
    setAnalyzeInterests('')
    setResumeTargetRole('')
    setResumeJd('')
    setResumeText('')
    setResumeFilename('')
    setResumeStructured(null)
    setResumePreview(null)
    setResumeResult(null)
    setResumeMsg('')
    setResumeErr('')
    setResumeVersions([])
    setResumeVersionsErr('')
    setResumeCompare(null)
    setResumeCompareLeft('')
    setResumeCompareRight('')
    setResumeVersionSaving(false)
    setAutomation(null)
    setAutomationSettings(defaultAutomationSettings)
    setAutomationErr('')
    setAutomationMsg('')
    setEmailOverview(null)
    setEmailErr('')
    setEmailMsg('')
    setEmailBusy('')
    setAiStatusDetail(null)
    setAiStatusErr('')
  }, [])

  const handleApiError = useCallback((error, setError, epoch) => {
    if (epoch !== undefined && epoch !== authEpochRef.current) return
    const needsAuth = error instanceof AuthRequiredError
      || error?.name === 'AuthRequiredError'
      || error?.status === 401
      || error?.message === 'Authentication required'
    if (needsAuth) {
      resetPrivateState()
      setCurrentUser(null)
      setAuthPrompt('Sign in to access your saved profile, Job Fit analysis, and applications.')
      setAuthModalOpen(true)
      return
    }
    if (setError) setError(error.message)
  }, [resetPrivateState])

  useEffect(() => {
    const text = query.trim()
    const requestVersion = ++suggestionRequestVersionRef.current
    if (text.length < 2) {
      setJobSuggestions([])
      setSuggestionErr('')
      return undefined
    }

    const timer = window.setTimeout(async () => {
      setSuggestionErr('')
      try {
        const suggestions = await api.jobSuggestions(text)
        if (requestVersion === suggestionRequestVersionRef.current) {
          setJobSuggestions(Array.isArray(suggestions) ? suggestions : [])
        }
      } catch (error) {
        if (requestVersion === suggestionRequestVersionRef.current) {
          setJobSuggestions([])
          handleApiError(error, setSuggestionErr)
        }
      }
    }, 300)
    return () => window.clearTimeout(timer)
  }, [handleApiError, query])

  const loadAiStatus = useCallback(async () => {
    const epoch = authEpochRef.current
    setAiStatusLoading(true)
    setAiStatusErr('')
    try {
      const data = await api.aiStatus()
      if (epoch !== authEpochRef.current) return false
      setAiStatusDetail(data)
      return true
    } catch (error) {
      handleApiError(error, setAiStatusErr, epoch)
      return false
    } finally {
      if (epoch === authEpochRef.current) setAiStatusLoading(false)
    }
  }, [handleApiError])

  const loadEmailOverview = useCallback(async () => {
    const epoch = authEpochRef.current
    setEmailLoading(true)
    setEmailErr('')
    try {
      const data = await api.emailOverview()
      if (epoch !== authEpochRef.current) return false
      setEmailOverview(data)
      return true
    } catch (error) {
      handleApiError(error, setEmailErr, epoch)
      return false
    } finally {
      if (epoch === authEpochRef.current) setEmailLoading(false)
    }
  }, [handleApiError])

  const loadAutomation = useCallback(async () => {
    const epoch = authEpochRef.current
    setAutomationLoading(true)
    setAutomationErr('')
    try {
      const data = await api.automationStatus()
      if (epoch !== authEpochRef.current) return false
      setAutomation(data)
      if (data?.settings) setAutomationSettings(automationSettingsToForm(data.settings))
      return true
    } catch (error) {
      handleApiError(error, setAutomationErr, epoch)
      return false
    } finally {
      if (epoch === authEpochRef.current) setAutomationLoading(false)
    }
  }, [handleApiError])

  const loadProfile = useCallback(async () => {
    const epoch = authEpochRef.current
    try {
      const data = await api.getProfile()
      if (epoch !== authEpochRef.current) return false
      const form = profileToForm(data)
      setProfile(form)
      matchRequestVersionRef.current += 1
      setMatchResults({})
      setMatchErrors({})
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
    const requestVersion = ++appsLoadVersionRef.current
    const matchRequestVersion = options?.matchRequestVersion
    const isCurrentRequest = () => (
      requestVersion === appsLoadVersionRef.current
      && (matchRequestVersion === undefined || matchRequestVersion === matchRequestVersionRef.current)
    )
    const silent = Boolean(options?.silent)
    if (!silent) setAppsLoading(true)
    setAppsErr('')
    try {
      const data = await api.listApplications()
      if (isCurrentRequest()) setApps(data)
      return true
    } catch (error) {
      if (isCurrentRequest()) handleApiError(error, setAppsErr, epoch)
      return false
    } finally {
      if (!silent) setAppsLoading(false)
    }
  }, [handleApiError])

  const loadSavedSearches = useCallback(async () => {
    const epoch = authEpochRef.current
    try {
      const data = await api.listSavedSearches()
      if (epoch !== authEpochRef.current) return false
      setSavedSearches(Array.isArray(data) ? data : [])
      return true
    } catch (error) {
      handleApiError(error, setJobsErr, epoch)
      return false
    }
  }, [handleApiError])

  const loadWorkspaceData = useCallback(async () => {
    await Promise.all([
      loadProfile(),
      loadApps(),
      loadAutomation(),
      loadEmailOverview(),
      loadAiStatus(),
      loadSavedSearches(),
    ])
  }, [loadProfile, loadApps, loadAutomation, loadEmailOverview, loadAiStatus, loadSavedSearches])

  useEffect(() => {
    let active = true
    api.health().then((data) => {
      if (active) setHealth(data)
    }).catch((error) => {
      if (active) setHealthError(error.message)
    })

    api.authStatus()
      .then(async (status) => {
        if (!active) return
        setDemoAvailable(Boolean(status?.demo_available))
        if (status?.authenticated && status?.user) {
          setCurrentUser(status.user)
          await loadWorkspaceData()
        } else {
          setCurrentUser(null)
        }
      })
      .catch(() => {
        if (active) setCurrentUser(null)
      })
      .finally(() => {
        if (active) setAuthChecking(false)
      })

    return () => { active = false }
  }, [loadWorkspaceData])

  function requireSignedIn(prompt) {
    if (currentUser) return true
    openAuthModal(prompt)
    return false
  }

  async function completeSessionAuth(user) {
    authEpochRef.current += 1
    resetPrivateState()
    setCurrentUser(user)
    setAuthModalOpen(false)
    setAuthPass('')
    setAuthError('')
    setAuthPrompt('')
    await loadWorkspaceData()
  }

  async function onSubmitAuth(event) {
    event.preventDefault()
    if (!authEmail.trim() || !authPass) {
      setAuthError('Enter both email and password.')
      return
    }
    setAuthLoading(true)
    setAuthError('')
    try {
      const data = authMode === 'register'
        ? await api.register({ email: authEmail.trim(), password: authPass })
        : await api.login({ email: authEmail.trim(), password: authPass })
      await completeSessionAuth(data.user)
    } catch (error) {
      setAuthError(error.message || 'Authentication failed.')
    } finally {
      setAuthLoading(false)
    }
  }

  async function onDemoLogin() {
    setAuthLoading(true)
    setAuthError('')
    try {
      const data = await api.demoLogin()
      await completeSessionAuth(data.user)
    } catch (error) {
      setAuthError(error.message || 'Demo login is unavailable.')
    } finally {
      setAuthLoading(false)
    }
  }

  async function onLogout() {
    setAuthLoading(true)
    try {
      await api.logout()
    } catch {
      // Even if cookie was already expired, clear local client state.
    } finally {
      authEpochRef.current += 1
      setCurrentUser(null)
      resetPrivateState()
      setAuthLoading(false)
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
      matchRequestVersionRef.current += 1
      setMatchResults({})
      setMatchErrors({})
      setMatchLoadingIds({})
      setBatchMatching(false)
      setProfileMsg('Profile saved to your account.')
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

  function matchJobKey(job) {
    return String(job?.db_id || job?.id || '')
  }

  function syncTrackedScores(results, candidateJobs) {
    const scoresByJobId = new Map(
      results.map((result) => [String(result.job_id), result.overall_score]),
    )
    setApps((previous) => previous.map((application) => {
      const job = candidateJobs.find((candidate) => trackedJobMatches(application, candidate))
      const score = job ? scoresByJobId.get(String(job.db_id)) : undefined
      return score === undefined ? application : { ...application, match_score: score }
    }))
  }

  async function onMatchJob(job, forceRefresh = false) {
    if (!requireSignedIn('Sign in to compute and save personalized Job Fit scores against your profile.')) return
    const key = matchJobKey(job)
    const dbId = job?.db_id
    if (!key || !dbId) {
      setMatchErrors((prev) => ({ ...prev, [key]: 'This job is not persisted yet. Run discovery again before matching.' }))
      return
    }
    const requestVersion = matchRequestVersionRef.current
    setMatchLoadingIds((prev) => ({ ...prev, [key]: true }))
    setMatchErrors((prev) => ({ ...prev, [key]: '' }))
    try {
      const result = await api.matchJob(dbId, { force_refresh: forceRefresh, use_ai: true })
      if (requestVersion === matchRequestVersionRef.current) {
        setMatchResults((prev) => ({ ...prev, [key]: result }))
        syncTrackedScores([result], [job])
        await loadApps({ silent: true, matchRequestVersion: requestVersion })
      }
    } catch (error) {
      if (requestVersion === matchRequestVersionRef.current) {
        handleApiError(error, (message) => setMatchErrors((prev) => ({ ...prev, [key]: message })))
      }
    } finally {
      if (requestVersion === matchRequestVersionRef.current) {
        setMatchLoadingIds((prev) => ({ ...prev, [key]: false }))
      }
    }
  }

  async function onMatchVisibleJobs(forceRefresh = false) {
    if (!requireSignedIn('Sign in to match visible listings against your saved profile.')) return
    const ids = [...new Set(jobs.map((job) => job.db_id).filter(Boolean))]
    if (ids.length === 0) {
      setMatchErrors((prev) => ({ ...prev, visible: 'No persisted visible jobs to match.' }))
      return
    }
    const requestVersion = matchRequestVersionRef.current
    setBatchMatching(true)
    setMatchErrors((prev) => ({ ...prev, visible: '' }))
    try {
      const data = await api.matchJobsBatch({ job_ids: ids, force_refresh: forceRefresh, use_ai: true })
      if (requestVersion !== matchRequestVersionRef.current) return
      setMatchResults((prev) => {
        const next = { ...prev }
        for (const result of data.results || []) {
          next[String(result.job_id)] = result
        }
        return next
      })
      syncTrackedScores(data.results || [], jobs)
      setMatchErrors((prev) => ({
        ...prev,
        visible: data.warnings?.length ? data.warnings.join(' ') : '',
      }))
      await loadApps({ silent: true, matchRequestVersion: requestVersion })
    } catch (error) {
      if (requestVersion === matchRequestVersionRef.current) {
        handleApiError(error, (message) => setMatchErrors((prev) => ({ ...prev, visible: message })))
      }
    } finally {
      if (requestVersion === matchRequestVersionRef.current) setBatchMatching(false)
    }
  }

  async function loadPersistedMatches(visibleJobs) {
    const ids = [...new Set((visibleJobs || []).map((job) => job.db_id).filter(Boolean))]
    if (ids.length === 0) return
    const requestVersion = matchRequestVersionRef.current
    try {
      const data = await api.matchJobsBatch({ job_ids: ids, force_refresh: false, use_ai: false })
      if (requestVersion !== matchRequestVersionRef.current) return
      setMatchResults((prev) => {
        const next = { ...prev }
        for (const result of data.results || []) next[String(result.job_id)] = result
        return next
      })
      syncTrackedScores(data.results || [], visibleJobs)
      await loadApps({ silent: true, matchRequestVersion: requestVersion })
      setMatchErrors((prev) => ({
        ...prev,
        visible: data.warnings?.length ? data.warnings.join(' ') : '',
      }))
    } catch (error) {
      if (requestVersion === matchRequestVersionRef.current) {
        handleApiError(error, (message) => setMatchErrors((prev) => ({ ...prev, visible: message })))
      }
    }
  }

  async function onSearch(event, overrides = {}) {
    event?.preventDefault?.()
    const q = (overrides.query ?? query).trim()
    const requestVersion = ++searchRequestVersionRef.current
    const nextPage = overrides.page ?? 1
    const filters = { ...jobFilters, ...(overrides.filters || {}) }
    setJobsLoading(true)
    setJobsErr('')
    setJobWarnings([])
    setSourceStatuses([])
    setJobsSearched(q)
    setHasSearched(true)
    try {
      const data = await api.searchJobs(q, { ...filters, page: nextPage, limit: 20, discover: overrides.discover ?? true })
      if (requestVersion !== searchRequestVersionRef.current) return
      const visibleJobs = data.results || []
      setJobs(visibleJobs)
      if (currentUser) void loadPersistedMatches(visibleJobs)
      setJobsSearched(data.query || q)
      setJobWarnings(data.warnings || [])
      setSourceStatuses(data.source_statuses || [])
      setJobTotal(data.total || 0)
      setJobPage(data.page || nextPage)
      if (overrides.query !== undefined) setQuery(overrides.query)
      if (overrides.filters) setJobFilters(filters)
    } catch (error) {
      if (requestVersion !== searchRequestVersionRef.current) return
      handleApiError(error, setJobsErr)
      setJobs([])
      setJobTotal(0)
    } finally {
      if (requestVersion === searchRequestVersionRef.current) setJobsLoading(false)
    }
  }

  async function onSaveSearch(customName) {
    if (!requireSignedIn('Sign in to save searches to your account.')) return false
    const name = String(customName || '').trim() || query.trim() || 'Saved search'
    try {
      await api.createSavedSearch({ name, query: query.trim(), filters: jobFilters })
      await loadSavedSearches()
      return true
    } catch (error) {
      handleApiError(error, setJobsErr)
      return false
    }
  }

  async function onApplySavedSearch(item) {
    setQuery(item.query || '')
    setJobFilters({ source: '', location: '', country: '', skills: '', work_mode: '', category: '', sort: 'relevance', include_expired: false, ...(item.filters || {}) })
    await onSearch(null, { query: item.query || '', filters: item.filters || {}, page: 1, discover: false })
  }

  async function onDeleteSavedSearch(id) {
    try {
      await api.deleteSavedSearch(id)
      await loadSavedSearches()
    } catch (error) {
      handleApiError(error, setJobsErr)
    }
  }

  async function openJobDetails(job) {
    const requestVersion = ++jobDetailsRequestVersionRef.current
    setSelectedJob(job)
    if (!job.db_id) {
      setJobDetailsLoading(false)
      return
    }
    setJobDetailsLoading(true)
    try {
      const full = await api.getJob(job.db_id)
      if (requestVersion === jobDetailsRequestVersionRef.current) setSelectedJob(full)
    } catch (error) {
      if (requestVersion === jobDetailsRequestVersionRef.current) handleApiError(error, setJobsErr)
    } finally {
      if (requestVersion === jobDetailsRequestVersionRef.current) setJobDetailsLoading(false)
    }
  }

  function closeJobDetails() {
    jobDetailsRequestVersionRef.current += 1
    setSelectedJob(null)
    setJobDetailsLoading(false)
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
    if (!requireSignedIn('Sign in to save opportunities to your personal application tracker.')) return
    if (savingJobId === job.id) return
    setSavingJobId(job.id)
    setAppsErr('')
    setAppsMsg('')
    try {
      const match = job.db_id ? matchResults[String(job.db_id)] : null
      const created = await api.createApplication({
        job_id: job.id,
        source: job.source,
        title: job.title,
        company: job.company,
        location: job.location || '',
        url: job.url || '',
        status: 'interested',
        notes: '',
        job_description: job.description || '',
        match_score: match?.overall_score ?? null,
      })
      await loadApps({ silent: true })
      setAppsMsg(
        created?.duplicate_existing
          ? 'This opportunity is already in your tracker; existing notes and status were preserved.'
          : `Added "${job.title}" to your tracker.`,
      )
      setTab('tracker')
    } catch (error) {
      handleApiError(error, setAppsErr)
    } finally {
      setSavingJobId(null)
    }
  }

  async function onAnalyze(event) {
    event.preventDefault()
    if (!requireSignedIn('Sign in to run Job Fit analysis.')) return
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
      const created = await api.createApplication({
        job_id: '',
        source: 'manual-analysis',
        title,
        company: '',
        location: '',
        url: '',
        status: 'interested',
        notes: `Verdict: ${analysis.suitability?.verdict || ''}`,
        job_description: jdText,
        match_score: analysis.suitability?.score ?? null,
      })
      await loadApps()
      setAppsMsg(
        created?.duplicate_existing
          ? 'Matching application already existed in your tracker; existing notes and status were preserved.'
          : `Saved "${title}" to your tracker.`,
      )
      setTab('tracker')
    } catch (error) {
      handleApiError(error, setAnalyzeErr)
    }
  }

  async function createManualApplication(payload) {
    if (!requireSignedIn('Sign in to add applications to your tracker.')) return null
    setAppsErr('')
    setAppsMsg('')
    try {
      const created = await api.createApplication(payload)
      await loadApps({ silent: true })
      setAppsMsg(
        created?.duplicate_existing
          ? 'An application with this URL or company/role already exists; existing notes and status were preserved.'
          : `Added "${created.title}" to your application tracker.`,
      )
      return created
    } catch (error) {
      handleApiError(error, setAppsErr)
      return null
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

  const loadResumeVersions = useCallback(async () => {
    const epoch = authEpochRef.current
    setResumeVersionsLoading(true)
    setResumeVersionsErr('')
    try {
      const data = await api.listResumeVersions()
      if (epoch !== authEpochRef.current) return false
      setResumeVersions(Array.isArray(data) ? data : [])
      return true
    } catch (error) {
      handleApiError(error, setResumeVersionsErr, epoch)
      return false
    } finally {
      if (epoch === authEpochRef.current) setResumeVersionsLoading(false)
    }
  }, [handleApiError])

  async function onResumeUpload(event) {
    const file = event.target.files?.[0]
    if (!file) return
    setResumeErr('')
    setResumeMsg('')
    setResumeFilename('')
    setResumeStructured(null)
    setResumeUploadLoading(true)
    try {
      const data = await api.extractResume(file)
      const extractedText = data.text || ''
      const extractedName = data.filename || file.name
      const extractedStruct = data.structured || null
      setResumeText(extractedText)
      setResumeFilename(extractedName)
      setAnalyzeResume((previous) => previous || extractedText)
      setResumeStructured(extractedStruct)
      // Preserve the original uploaded resume automatically as an immutable snapshot.
      if (extractedText.trim()) {
        try {
          await api.createResumeVersion({
            kind: 'uploaded',
            label: `Original upload: ${extractedName}`.slice(0, 300),
            source_filename: extractedName,
            resume_text: extractedText,
            structured: extractedStruct || {},
          })
          await loadResumeVersions()
          setResumeMsg(`Extracted text from ${extractedName} (${data.characters} chars) and preserved original upload snapshot. Review and edit extracted fields below before applying to your profile.`)
        } catch {
          setResumeMsg(`Extracted text from ${extractedName} (${data.characters} chars). Review extracted fields before applying/saving.`)
        }
      } else {
        setResumeMsg(`Extracted text from ${extractedName} (${data.characters} chars). Review extracted fields before applying/saving.`)
      }
    } catch (error) {
      handleApiError(error, setResumeErr)
    } finally {
      setResumeUploadLoading(false)
      event.target.value = ''
    }
  }

  function applyExtractedToProfile() {
    if (!resumeStructured) return
    setProfile((prev) => {
      const next = { ...prev }
      if (resumeStructured.name && !prev.name) next.name = resumeStructured.name
      if (resumeStructured.email && !prev.email) next.email = resumeStructured.email
      if (resumeStructured.phone && !prev.phone) next.phone = resumeStructured.phone
      if (resumeStructured.location && !prev.location) next.location = resumeStructured.location
      if (Array.isArray(resumeStructured.skills) && resumeStructured.skills.length && !prev.skills) next.skills = resumeStructured.skills.join(', ')
      if (Array.isArray(resumeStructured.education) && resumeStructured.education.length && !prev.education) next.education = resumeStructured.education.join('\n')
      if (Array.isArray(resumeStructured.projects) && resumeStructured.projects.length && !prev.projects) next.projects = resumeStructured.projects.join('\n')
      if (Array.isArray(resumeStructured.experience) && resumeStructured.experience.length && !prev.experience) next.experience = resumeStructured.experience.join('\n')
      if (Array.isArray(resumeStructured.certifications) && resumeStructured.certifications.length && !prev.certifications) next.certifications = resumeStructured.certifications.join('\n')
      if (Array.isArray(resumeStructured.links) && resumeStructured.links.length && !prev.links) next.links = resumeStructured.links.join('\n')
      if (resumeText && !prev.resume_text) next.resume_text = resumeText
      return next
    })
    setResumeMsg('Reviewed fields applied to empty profile fields (existing profile fields were preserved). Review and click Save profile.')
    setTab('profile')
  }

  function restoreResumeVersion(version) {
    if (!version) return
    setResumeErr('')
    setResumeText(version.resume_text || '')
    setResumeTargetRole(version.target_role || '')
    setResumeJd(version.job_description || '')
    setResumeFilename(version.source_filename || '')
    if (version.structured && Object.keys(version.structured).length > 0) {
      setResumeStructured(version.structured)
    }
    if (version.tailored_summary || (version.suggested_bullets && version.suggested_bullets.length)) {
      setResumeResult({
        tailored_summary: version.tailored_summary || '',
        suggested_bullets: version.suggested_bullets || [],
        keywords_to_add: [],
        formatting_tips: [],
        model_used: 'restored-version',
        provider_used: 'saved-history',
        analysis_mode: 'deterministic',
        ai_used: false,
      })
    }
    setResumeMsg(`Restored version #${version.id} (${version.label || version.kind}) into the editor. Previous versions remain preserved.`)
  }

  async function onPreviewResume() {
    setResumeErr('')
    setResumePreviewLoading(true)
    try {
      const data = await api.previewResume({
        job_description: resumeJd,
        target_role: resumeTargetRole,
      })
      setResumePreview(data)
    } catch (error) {
      handleApiError(error, setResumeErr)
    } finally {
      setResumePreviewLoading(false)
    }
  }

  function runFitFromResume() {
    if (resumeJd.trim()) setJdText(resumeJd)
    if (resumeText.trim()) setAnalyzeResume(resumeText)
    setAnalysis(null)
    setAnalyzeErr('')
    setTab('analyze')
  }

  async function saveResumeVersion(kind = 'uploaded', label = '') {
    if (!resumeText.trim()) { setResumeErr('No resume text to save.'); return }
    setResumeErr(''); setResumeMsg('')
    setResumeVersionSaving(true)
    try {
      const payload = {
        kind,
        label: label || (kind === 'tailored' ? `Tailored ${resumeTargetRole || 'resume'}` : `Uploaded resume`),
        source_filename: resumeFilename,
        target_role: resumeTargetRole || '',
        job_description: resumeJd || '',
        resume_text: resumeText,
        structured: resumeStructured || {},
        tailored_summary: resumeResult?.tailored_summary || '',
        suggested_bullets: resumeResult?.suggested_bullets || [],
      }
      await api.createResumeVersion(payload)
      setResumeMsg('Resume version saved.')
      await loadResumeVersions()
    } catch (error) {
      handleApiError(error, setResumeErr)
    } finally {
      setResumeVersionSaving(false)
    }
  }

  async function compareSelectedVersions() {
    if (!resumeCompareLeft || !resumeCompareRight) { setResumeErr('Select two versions to compare.'); return }
    if (resumeCompareLeft === resumeCompareRight) { setResumeErr('Select two different versions.'); return }
    setResumeErr('')
    setResumeCompareLoading(true)
    try {
      const data = await api.compareResumeVersions(resumeCompareLeft, resumeCompareRight)
      setResumeCompare(data)
    } catch (error) {
      handleApiError(error, setResumeErr)
    } finally {
      setResumeCompareLoading(false)
    }
  }

  async function onDownloadTailoredPdf() {
    setResumeErr('')
    setResumeMsg('')
    setResumeDownloading(true)
    setResumeDownloadFormat('pdf')
    try {
      await api.downloadTailoredPdf({
        job_description: resumeJd,
        target_role: resumeTargetRole,
      })
      setResumeMsg('Profile-based resume PDF downloaded. It contains only saved profile information; review it before using.')
    } catch (error) {
      handleApiError(error, setResumeErr)
    } finally {
      setResumeDownloading(false)
      setResumeDownloadFormat('')
    }
  }

  async function onDownloadTailoredDocx() {
    setResumeErr('')
    setResumeMsg('')
    setResumeDownloading(true)
    setResumeDownloadFormat('docx')
    try {
      await api.downloadTailoredDocx({
        job_description: resumeJd,
        target_role: resumeTargetRole,
      })
      setResumeMsg('Profile-based resume DOCX downloaded. It contains only saved profile information; review it before using.')
    } catch (error) {
      handleApiError(error, setResumeErr)
    } finally {
      setResumeDownloading(false)
      setResumeDownloadFormat('')
    }
  }

  const updateSeq = useRef({})

  async function updateApp(id, patch) {
    const seq = (updateSeq.current[id] || 0) + 1
    updateSeq.current[id] = seq
    setUpdatingAppId(id)
    setAppsErr('')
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
      return updated
    } catch (error) {
      if (updateSeq.current[id] === seq) {
        handleApiError(error, setAppsErr)
        await loadApps({ silent: true })
      }
      return null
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

  async function onSaveAutomationSettings(event) {
    event?.preventDefault()
    setAutomationSaving(true)
    setAutomationErr('')
    setAutomationMsg('')
    try {
      const saved = await api.updateAutomationSettings(automationSettings)
      setAutomation((prev) => ({ ...(prev || {}), settings: saved }))
      setAutomationSettings(automationSettingsToForm(saved))
      setAutomationMsg('Automation settings saved.')
      await loadAutomation()
    } catch (error) {
      handleApiError(error, setAutomationErr)
    } finally {
      setAutomationSaving(false)
    }
  }

  async function onRunAutomation(customQuery = '') {
    setAutomationSaving(true)
    setAutomationErr('')
    setAutomationMsg('')
    try {
      const effectiveQuery = String(customQuery || automationSettings.default_query || query || '').trim()
      const result = await api.runAutomation({ query: effectiveQuery, limit: 10 })
      setAutomation(result.status)
      if (result.status?.settings) setAutomationSettings(automationSettingsToForm(result.status.settings))
      if (result.run.status === 'failed' || result.run.status === 'stopped') {
        setAutomationErr(result.run.message || `Automation run ${result.run.status}.`)
      } else if (result.run.status === 'skipped') {
        setAutomationMsg(result.run.message || 'Automation run was skipped.')
      } else {
        setAutomationMsg(`Run completed: discovered ${result.run.discovered}, evaluated ${result.run.evaluated}, queued ${result.run.queued}, failed ${result.run.failed}.`)
      }
      await loadApps({ silent: true })
    } catch (error) {
      handleApiError(error, setAutomationErr)
    } finally {
      setAutomationSaving(false)
    }
  }

  async function onApproveAutomationItem(itemId, targetStatus = 'interested') {
    setAutomationQueueActingId(itemId)
    setAutomationErr('')
    setAutomationMsg('')
    try {
      const updated = await api.approveAutomationItem(itemId, { target_status: targetStatus })
      setAutomationMsg(`Added "${updated.title}" to Application Tracker as ${targetStatus}.`)
      await Promise.all([loadAutomation(), loadApps({ silent: true })])
    } catch (error) {
      handleApiError(error, setAutomationErr)
    } finally {
      setAutomationQueueActingId(null)
    }
  }

  async function onDismissAutomationItem(itemId) {
    setAutomationQueueActingId(itemId)
    setAutomationErr('')
    setAutomationMsg('')
    try {
      const updated = await api.dismissAutomationItem(itemId)
      setAutomationMsg(`Dismissed "${updated.title}" from the review queue.`)
      await Promise.all([loadAutomation(), loadApps({ silent: true })])
    } catch (error) {
      handleApiError(error, setAutomationErr)
    } finally {
      setAutomationQueueActingId(null)
    }
  }

  async function onConnectEmail(provider) {
    if (!requireSignedIn('Sign in to connect a read-only email account.')) return
    setEmailErr('')
    setEmailMsg('')
    setEmailBusy(`connect:${provider}`)
    try {
      const data = await api.emailConnect(provider)
      if (!data?.authorization_url) throw new Error('Email provider did not return an authorization URL.')
      window.location.assign(data.authorization_url)
    } catch (error) {
      handleApiError(error, setEmailErr)
      setEmailBusy('')
    }
  }

  async function onSyncEmailAccount(accountId) {
    setEmailBusy(`sync:${accountId}`)
    setEmailErr('')
    setEmailMsg('')
    try {
      const data = await api.emailSyncAccount(accountId)
      const run = data.run || {}
      if (run.status === 'completed') {
        setEmailMsg(`Sync completed: fetched ${run.fetched}, created ${run.created_apps}, updated ${run.updated_apps}, review ${run.review_items}, duplicates ${run.duplicates}, ignored ${run.ignored}.`)
      } else if (run.status === 'skipped') {
        setEmailMsg(run.message || 'Sync was skipped.')
      } else {
        setEmailErr(run.message || 'Email sync failed.')
      }
      await Promise.all([loadEmailOverview(), loadApps({ silent: true }), loadAutomation()])
    } catch (error) {
      handleApiError(error, setEmailErr)
    } finally {
      setEmailBusy('')
    }
  }

  async function onSyncAllEmails() {
    setEmailBusy('sync:all')
    setEmailErr('')
    setEmailMsg('')
    try {
      const data = await api.emailSyncAll()
      if (data.overview) setEmailOverview(data.overview)
      const runs = data.results || []
      const failed = runs.filter((r) => r.run?.status === 'failed')
      if (failed.length) {
        setEmailErr(`${failed.length} account sync failed: ${failed[0].run?.message || 'provider error'}`)
      } else {
        setEmailMsg(runs.length ? `Synced ${runs.length} connected account${runs.length === 1 ? '' : 's'}.` : 'No connected accounts to sync.')
      }
      await Promise.all([loadApps({ silent: true }), loadAutomation()])
    } catch (error) {
      handleApiError(error, setEmailErr)
    } finally {
      setEmailBusy('')
    }
  }

  async function onDisconnectEmail(accountId) {
    setEmailBusy(`disconnect:${accountId}`)
    setEmailErr('')
    setEmailMsg('')
    try {
      const account = await api.emailDisconnectAccount(accountId)
      setEmailMsg(`Disconnected ${account.email_address}. Existing applications and email links were preserved.`)
      await loadEmailOverview()
    } catch (error) {
      handleApiError(error, setEmailErr)
    } finally {
      setEmailBusy('')
    }
  }

  async function onEmailMessageAction(messageId, payload) {
    setEmailBusy(`message:${messageId}`)
    setEmailErr('')
    setEmailMsg('')
    try {
      await api.emailMessageAction(messageId, payload)
      if (payload.action === 'accept') setEmailMsg('Email accepted and applied to your tracker.')
      else if (payload.action === 'reassign') setEmailMsg('Email linked to the selected application.')
      else setEmailMsg('Email dismissed from the review queue.')
      await Promise.all([loadEmailOverview(), loadApps({ silent: true })])
    } catch (error) {
      handleApiError(error, setEmailErr)
    } finally {
      setEmailBusy('')
    }
  }

  async function onSaveEmailSettings(enabled, frequency) {
    setEmailBusy('settings')
    setEmailErr('')
    setEmailMsg('')
    try {
      const saved = await api.updateEmailSettings({ enabled, frequency })
      setEmailOverview((prev) => ({ ...(prev || {}), email_sync_enabled: saved.email_sync_enabled, email_sync_frequency: saved.email_sync_frequency }))
      setEmailMsg(saved.email_sync_enabled ? `Scheduled email sync enabled (${frequency}).` : 'Scheduled email sync disabled.')
      await loadAutomation()
    } catch (error) {
      handleApiError(error, setEmailErr)
    } finally {
      setEmailBusy('')
    }
  }

  async function onPauseAutomation() {
    setAutomationSaving(true); setAutomationErr(''); setAutomationMsg('')
    try { const s = await api.pauseAutomation(); setAutomation((p)=>({...(p||{}), settings:s})); setAutomationSettings((p)=>({...p, ...automationSettingsToForm(s)})); setAutomationMsg('Automation paused.'); }
    catch (e) { handleApiError(e, setAutomationErr) } finally { setAutomationSaving(false) }
  }
  async function onResumeAutomation() {
    setAutomationSaving(true); setAutomationErr(''); setAutomationMsg('')
    try { const s = await api.resumeAutomation(); setAutomation((p)=>({...(p||{}), settings:s})); setAutomationSettings((p)=>({...p, ...automationSettingsToForm(s)})); setAutomationMsg('Automation resumed.'); }
    catch (e) { handleApiError(e, setAutomationErr) } finally { setAutomationSaving(false) }
  }
  async function onStopAutomation() {
    setAutomationSaving(true); setAutomationErr(''); setAutomationMsg('')
    try { const s = await api.stopAutomation(); setAutomation((p)=>({...(p||{}), settings:s})); setAutomationSettings((p)=>({...p, ...automationSettingsToForm(s)})); setAutomationMsg('Emergency stop activated.'); }
    catch (e) { handleApiError(e, setAutomationErr) } finally { setAutomationSaving(false) }
  }

  const aiStatus = useMemo(() => {
    if (healthError) return { label: 'Backend not reachable', cls: 'bad' }
    if (!health) return { label: 'Checking backend', cls: 'warn' }
    if (health.ai_configured) return { label: `AI: ${health.ai_mode}`, cls: 'ok' }
    return { label: 'AI not configured', cls: 'warn' }
  }, [health, healthError])

  return {
    setTab,
    health, healthError, aiStatus,
    aiStatusDetail, aiStatusLoading, aiStatusErr, loadAiStatus,
    currentUser, authChecking, demoAvailable,
    authModalOpen, authMode, setAuthMode, authEmail, setAuthEmail, authPass, setAuthPass,
    authError, authPrompt, authLoading, openAuthModal, closeAuthModal, onSubmitAuth, onDemoLogin, onLogout,
    profile, setProfile, profileMsg, profileErr, profileSaving, onSaveProfile,
    query, setQuery, jobSuggestions, suggestionErr, roleSuggestions: ROLE_SUGGESTIONS, sourceStatuses,
    jobs, jobsLoading, jobsErr, jobWarnings, jobsSearched, hasSearched, savingJobId, onSearch, prepareJobAnalysis, saveJob,
    matchResults, matchLoadingIds, matchErrors, batchMatching, matchJobKey, onMatchJob, onMatchVisibleJobs,
    jobFilters, setJobFilters, jobPage, jobTotal, savedSearches, loadSavedSearches, onSaveSearch, onApplySavedSearch, onDeleteSavedSearch,
    selectedJob, setSelectedJob, jobDetailsLoading, openJobDetails, closeJobDetails,
    jdText, setJdText, analyzeResume, setAnalyzeResume, analyzeSkills, setAnalyzeSkills, analyzeInterests, setAnalyzeInterests,
    analysis, analyzeLoading, analyzeErr, onAnalyze, saveAnalysisToTracker,
    resumeTargetRole, setResumeTargetRole, resumeJd, setResumeJd, resumeText, setResumeText,
    resumeResult, resumeLoading, resumeUploadLoading, resumeDownloading, resumeDownloadFormat, resumeErr, resumeMsg, onResumeAssist, onResumeUpload, onDownloadTailoredPdf, onDownloadTailoredDocx,
    resumeFilename, resumeStructured, setResumeStructured, applyExtractedToProfile, resumeVersions, resumeVersionsLoading, resumeVersionsErr,
    resumeVersionSaving, loadResumeVersions, saveResumeVersion, restoreResumeVersion,
    resumePreview, resumePreviewLoading, onPreviewResume, runFitFromResume,
    resumeCompareLeft, setResumeCompareLeft, resumeCompareRight, setResumeCompareRight, resumeCompare, resumeCompareLoading, compareSelectedVersions,
    apps, setApps, appsLoading, appsErr, appsMsg, setAppsMsg, updatingAppId, loadApps, createManualApplication, updateApp, deleteApp, pendingDeleteId, setPendingDeleteId,
    automation, automationSettings, setAutomationSettings, automationLoading, automationSaving, automationQueueActingId, automationErr, automationMsg,
    loadAutomation, onSaveAutomationSettings, onRunAutomation, onPauseAutomation, onResumeAutomation, onStopAutomation,
    onApproveAutomationItem, onDismissAutomationItem,
    emailOverview, emailLoading, emailErr, emailMsg, emailBusy, loadEmailOverview,
    onConnectEmail, onSyncEmailAccount, onSyncAllEmails, onDisconnectEmail, onEmailMessageAction, onSaveEmailSettings,
  }
}
