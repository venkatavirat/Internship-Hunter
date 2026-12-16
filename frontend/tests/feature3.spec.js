import { test, expect } from '@playwright/test'

const initialProfile = {
  name: 'Alex Kumar',
  email: 'alex@example.com',
  phone: '',
  location: 'Bangalore',
  links: '',
  education: 'B.Tech Computer Science',
  skills: 'Python, SQL, FastAPI, React',
  interests: 'Remote backend internships',
  resume_text: 'Python backend intern with REST API experience',
  projects: 'FastAPI inventory API using Python and SQL',
  experience: 'Software intern building REST APIs',
  certifications: 'Python certification',
}

function job(id, title = `Backend Intern ${id}`) {
  return {
    id: String(id),
    db_id: Number(id),
    source: 'remotive',
    title,
    company: 'Acme Labs',
    location: 'Bangalore',
    country: 'India',
    work_mode: 'remote',
    url: `https://example.com/jobs/${id}`,
    application_url: `https://example.com/jobs/${id}`,
    description: 'Required: Python and SQL. Preferred: Docker and React. Work authorization may be required.',
    tags: ['Python', 'Docker'],
    required_skills: ['Python', 'SQL'],
    salary_text: '',
    posted_at: '2026-12-16',
    discovered_at: '',
    last_seen_at: '',
    is_expired: false,
    job_type: 'internship',
    category: 'internship',
  }
}

function matchResult(id, { profile, revision, useAi, cached = false }) {
  const hasProfile = Boolean(profile.skills.trim() || profile.resume_text.trim() || profile.projects.trim())
  const hasJava = /(^|[,\s])java([,\s]|$)/i.test(profile.skills)
  const score = hasProfile ? (hasJava ? (revision > 1 ? 91 : 82) : 65) : 0
  const category = !hasProfile || (!profile.education && !profile.projects && !profile.experience)
    ? 'insufficient_data'
    : 'good_match'
  const components = [
    { key: 'required_technical_skills', label: 'Required technical skills', weight: 35, points_earned: hasProfile ? (hasJava ? 35 : 18) : 0, points_possible: hasProfile ? 35 : 0, status: hasProfile ? 'evaluated' : 'insufficient_candidate_data', notes: ['Matched 1 of 2 explicit required skills.'], matched: hasProfile ? ['Python'] : [], missing: hasProfile ? ['Java'] : [], concerns: [] },
    { key: 'preferred_skills', label: 'Preferred skills', weight: 10, points_earned: 5, points_possible: 10, status: 'evaluated', notes: ['Matched 1 of 2 preferred skills.'], matched: ['React'], missing: ['Docker'], concerns: [] },
    { key: 'relevant_projects', label: 'Relevant projects', weight: 15, points_earned: profile.projects ? 12 : 0, points_possible: profile.projects ? 15 : 0, status: profile.projects ? 'evaluated' : 'insufficient_candidate_data', notes: [], matched: profile.projects ? [profile.projects] : [], missing: [], concerns: [] },
    { key: 'relevant_experience', label: 'Relevant experience', weight: 15, points_earned: profile.experience ? 10 : 0, points_possible: profile.experience ? 15 : 0, status: profile.experience ? 'evaluated' : 'insufficient_candidate_data', notes: [], matched: profile.experience ? [profile.experience] : [], missing: [], concerns: [] },
    { key: 'education_compatibility', label: 'Education compatibility', weight: 10, points_earned: profile.education ? 10 : 0, points_possible: profile.education ? 10 : 0, status: profile.education ? 'evaluated' : 'insufficient_job_data', notes: [], matched: profile.education ? [profile.education] : [], missing: [], concerns: [] },
    { key: 'internship_eligibility', label: 'Internship eligibility / constraints', weight: 5, points_earned: 0, points_possible: 0, status: 'insufficient_candidate_data', notes: ['Verify on original posting.'], matched: [], missing: [], concerns: ['Verify work authorization against the original posting.'] },
    { key: 'location_work_mode', label: 'Location & work-mode preferences', weight: 10, points_earned: 10, points_possible: 10, status: 'evaluated', notes: [], matched: ['Work mode matches stated preference.'], missing: [], concerns: [] },
  ]
  return {
    job_id: Number(id),
    overall_score: score,
    match_category: category,
    score_breakdown: components,
    matching_skills: hasProfile ? ['Python', 'React'] : [],
    missing_required_skills: hasProfile ? ['Java'] : [],
    missing_preferred_skills: ['Docker'],
    relevant_projects: profile.projects ? [profile.projects] : [],
    relevant_experience: profile.experience ? [profile.experience] : [],
    eligibility_concerns: ['Verify work authorization against the original posting.'],
    evidence: [],
    explanation: `Overall deterministic match score: ${score}/100 (${category.replaceAll('_', ' ')}). This estimate does not guarantee selection.`,
    confidence: {
      label: hasProfile ? 'medium' : 'low',
      overall: hasProfile ? 0.72 : 0.1,
      profile_completeness: hasProfile ? 0.71 : 0,
      job_completeness: 0.8,
      insufficient_candidate_components: hasProfile ? [] : ['Required technical skills'],
      insufficient_job_components: [],
    },
    method: 'deterministic_v3',
    weights: {},
    insufficient_data: { candidate: hasProfile ? [] : ['Required technical skills'], job: [] },
    ai_used: false,
    ai_provider: '',
    ai_model: '',
    ai_status: useAi ? 'unavailable' : 'skipped',
    ai_note: useAi ? 'Deterministic score shown. AI explanation unavailable.' : 'Deterministic-only result.',
    cached,
    profile_fingerprint: `profile-${profile.skills || 'empty'}`,
    job_fingerprint: `job-${revision}`,
    computed_at: new Date().toISOString(),
  }
}

async function installApiMocks(page, { incompleteProfile = false } = {}) {
  let profile = incompleteProfile ? { ...initialProfile, skills: '', education: '', projects: '', experience: '', resume_text: '', interests: '', location: '' } : { ...initialProfile }
  let revision = 1
  let jobs = [job(1, 'Backend Python Intern')]
  let applications = []
  let savedSearches = []
  let nextSavedSearchId = 1
  const cache = new Map()
  const seenSearches = []
  const batchCalls = []
  let failApplicationsList = false
  let automationSettings = {
    enabled: false,
    paused: false,
    emergency_stop: false,
    daily_limit: 5,
    min_match_score: 70,
    allowed_locations: '',
    allowed_roles: '',
    excluded_companies: '',
    mode: 'manual_review_only',
  }
  let automationLastRun = null
  let automationRunCount = 0
  let nextMatchGate = null

  function automationStatus() {
    return {
      settings: { ...automationSettings },
      last_run: automationLastRun,
      counts: { saved: 0, queued: 0, manual_review: automationLastRun?.queued || 0, applied: 0, failed: 0 },
      queue_size: automationLastRun?.queued || 0,
      recent_logs: [],
      worker_note: 'Automation only queues jobs for human review and never submits applications.',
    }
  }

  function persistMatchScore(result) {
    const matchedJob = jobs.find((item) => item.db_id === result.job_id)
    if (!matchedJob) return
    applications = applications.map((application) => {
      const sameUrl = matchedJob.url && application.url === matchedJob.url
      const sameExternalId = matchedJob.id && application.source === matchedJob.source && application.job_id === matchedJob.id
      return sameUrl || sameExternalId
        ? { ...application, match_score: result.overall_score, updated_at: new Date().toISOString() }
        : application
    })
  }

  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace(/^\/api/, '')
    const method = request.method()
    let body = {}
    try { body = request.postDataJSON() || {} } catch { body = {} }
    let response = {}
    let status = 200

    if (path === '/health' && method === 'GET') {
      response = { status: 'ok', app: 'Internship Hunter', env: 'test', ai_configured: false, ai_mode: 'none', ai_provider_mode: 'auto', litellm_enabled: false, ai_status: 'none', ai_verified: false, primary_provider: 'none' }
    } else if (path === '/profile' && method === 'GET') {
      response = profile
    } else if (path === '/profile' && method === 'PUT') {
      profile = { ...profile, ...body }
      response = profile
    } else if (path === '/applications' && method === 'GET') {
      if (failApplicationsList) {
        status = 503
        response = { detail: 'Tracker temporarily unavailable.' }
      } else {
        response = applications
      }
    } else if (path === '/applications' && method === 'POST') {
      const existing = body.url && applications.find((item) => item.url === body.url)
      if (existing) {
        response = existing
      } else {
        const application = { ...body, id: applications.length + 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }
        applications = [...applications, application]
        response = application
      }
    } else if (/^\/applications\/\d+$/.test(path) && method === 'PATCH') {
      const id = Number(path.split('/').pop())
      applications = applications.map((app) => app.id === id ? { ...app, ...body } : app)
      response = applications.find((app) => app.id === id) || {}
    } else if (path === '/automation/status' && method === 'GET') {
      response = automationStatus()
    } else if (path === '/automation/settings' && method === 'PUT') {
      automationSettings = { ...automationSettings, ...body }
      response = { ...automationSettings, id: 1 }
    } else if (path === '/automation/run' && method === 'POST') {
      automationRunCount += 1
      const status = automationSettings.emergency_stop
        ? 'stopped'
        : automationSettings.paused
          ? 'skipped'
          : 'completed'
      const queued = status === 'completed' && automationSettings.enabled ? 1 : 0
      automationLastRun = {
        id: automationRunCount,
        kind: 'manual',
        status,
        discovered: status === 'completed' ? 1 : 0,
        evaluated: status === 'completed' ? 1 : 0,
        queued,
        submitted: 0,
        failed: 0,
        message: status === 'stopped'
          ? 'Emergency stop is enabled.'
          : status === 'skipped'
            ? 'Automation is paused.'
            : 'Discovery/evaluation run completed.',
        created_at: new Date().toISOString(),
      }
      response = { run: automationLastRun, status: automationStatus() }
    } else if (path === '/automation/pause' && method === 'POST') {
      automationSettings = { ...automationSettings, paused: true }
      response = { ...automationSettings, id: 1 }
    } else if (path === '/automation/resume' && method === 'POST') {
      automationSettings = { ...automationSettings, paused: false, emergency_stop: false }
      response = { ...automationSettings, id: 1 }
    } else if (path === '/automation/stop' && method === 'POST') {
      automationSettings = { ...automationSettings, enabled: false, paused: true, emergency_stop: true }
      response = { ...automationSettings, id: 1 }
    } else if (path === '/ai/status' && method === 'GET') {
      response = { primary_provider: 'none', fallback_provider: 'none', usage: { day: 'test' }, providers: {}, routes: {}, free_models: {}, paid_usage_ceiling_inr: 0, notes: 'No provider configured.' }
    } else if (path === '/saved-searches' && method === 'GET') {
      response = savedSearches
    } else if (path === '/saved-searches' && method === 'POST') {
      const saved = { ...body, id: nextSavedSearchId++, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }
      savedSearches = [...savedSearches, saved]
      response = saved
    } else if (/^\/saved-searches\/\d+$/.test(path) && method === 'DELETE') {
      savedSearches = savedSearches.filter((item) => item.id !== Number(path.split('/').pop()))
      response = { ok: true }
    } else if (path === '/jobs/search' && method === 'GET') {
      seenSearches.push({ q: url.searchParams.get('q'), page: Number(url.searchParams.get('page') || 1), work_mode: url.searchParams.get('work_mode') || '' })
      const pageNum = Number(url.searchParams.get('page') || 1)
      const matchingJobs = jobs.filter((item) => !url.searchParams.get('work_mode') || item.work_mode === url.searchParams.get('work_mode'))
      response = {
        query: url.searchParams.get('q') || '',
        count: matchingJobs.length,
        total: matchingJobs.length,
        page: pageNum,
        limit: 20,
        page_size: 20,
        warnings: [],
        filters_applied: { work_mode: url.searchParams.get('work_mode') || '' },
        results: matchingJobs,
      }
    } else if (/^\/jobs\/\d+$/.test(path) && method === 'GET') {
      response = jobs.find((item) => item.db_id === Number(path.split('/')[2])) || {}
    } else if (path === '/jobs/match/batch' && method === 'POST') {
      batchCalls.push(body)
      const results = (body.job_ids || []).map((id) => {
        const key = `${id}:${profile.skills}:${revision}`
        if (!cache.has(key)) cache.set(key, matchResult(id, { profile, revision, useAi: false }))
        const result = { ...cache.get(key), cached: true }
        persistMatchScore(result)
        return result
      })
      response = {
        profile_fingerprint: `profile-${profile.skills || 'empty'}`,
        results,
        warnings: [],
      }
    } else if (/^\/jobs\/\d+\/match$/.test(path) && method === 'POST') {
      const id = Number(path.split('/')[2])
      const key = `${id}:${profile.skills}:${revision}`
      const existing = cache.get(key)
      if (existing && !body.force_refresh && existing.ai_status !== 'skipped') {
        response = { ...existing, cached: true }
      } else {
        response = matchResult(id, { profile, revision, useAi: body.use_ai !== false, cached: false })
        cache.set(key, response)
      }
      persistMatchScore(response)
    } else if (path === '/resume/extract' && method === 'POST') {
      response = {
        filename: 'resume.txt',
        content_type: 'text/plain',
        characters: 45,
        text: 'Alex Kumar\nPython and SQL\nB.Tech Computer Science',
        structured: { name: 'Alex Kumar', email: 'alex@example.com', phone: '', location: '', skills: ['Python', 'SQL'], education: ['B.Tech Computer Science'], projects: [], experience: [], certifications: [], links: [], warnings: [] },
        extraction_method: 'text',
      }
    } else if (path === '/resume/versions' && method === 'GET') {
      response = []
    } else if (path === '/resume/versions' && method === 'POST') {
      response = { ...body, id: 1, created_at: new Date().toISOString() }
    }

    if (/^\/jobs\/\d+\/match$/.test(path) && method === 'POST' && nextMatchGate) {
      const gate = nextMatchGate
      nextMatchGate = null
      gate.started()
      await gate.promise
    }
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(response) })
  })

  return {
    get profile() { return profile },
    set profile(value) { profile = value },
    get jobs() { return jobs },
    set jobs(value) { jobs = value },
    get revision() { return revision },
    set revision(value) { revision = value },
    get applications() { return applications },
    get automationSettings() { return automationSettings },
    get automationLastRun() { return automationLastRun },
    set failApplicationsList(value) { failApplicationsList = value },
    get savedSearches() { return savedSearches },
    delayNextMatch() {
      let release
      let started
      const promise = new Promise((resolve) => { release = resolve })
      const startedPromise = new Promise((resolve) => { started = resolve })
      nextMatchGate = { promise, started }
      return { started: startedPromise, release }
    },
    seenSearches,
    batchCalls,
  }
}

test('Feature 3 individual match, details, refresh, batch, reload and cache invalidation', async ({ page }) => {
  const mocks = await installApiMocks(page)
  await page.goto('/app')
  await expect(page.getByRole('button', { name: 'Discover' })).toBeVisible()

  await page.getByRole('searchbox').fill('Backend Python Intern')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Backend Python Intern' })).toBeVisible()
  await expect(page.getByText('Cached', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: /Match job|Match again/ }).click()
  await expect(page.getByText('65/100', { exact: true })).toBeVisible()
  await expect(page.getByText('Matched skills', { exact: true })).toBeVisible()
  await expect(page.getByText('Missing required skills', { exact: true })).toBeVisible()
  await expect(page.getByText('Java', { exact: true })).toBeVisible()
  await expect(page.getByText('Missing preferred skills', { exact: true })).toBeVisible()
  await expect(page.getByText('Eligibility concerns', { exact: true })).toBeVisible()

  await page.getByText('Score breakdown').click()
  await expect(page.getByText(/Required technical skills:/)).toBeVisible()

  await page.getByRole('button', { name: 'Refresh match' }).click()
  await expect(page.getByText('65/100', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Match visible jobs' }).click()
  await expect(page.getByText('65/100', { exact: true })).toBeVisible()

  await page.reload()
  await page.getByRole('searchbox').fill('Backend Python Intern')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await expect(page.getByText('65/100', { exact: true })).toBeVisible()
  await expect(page.getByText('Cached', { exact: true })).toBeVisible()

  const delayedMatch = mocks.delayNextMatch()
  await page.getByRole('button', { name: 'Match again' }).click()
  await delayedMatch.started
  await page.getByRole('button', { name: 'Profile' }).click()
  await page.getByLabel('Skills (comma or line separated)').fill('Python, SQL, FastAPI, React, Java')
  await page.getByRole('button', { name: 'Save profile' }).click()
  await expect(page.getByText('Profile saved locally.')).toBeVisible()
  delayedMatch.release()
  await page.getByRole('button', { name: 'Discover' }).click()
  await expect(page.getByRole('button', { name: 'Match job' })).toBeVisible()
  await expect(page.getByText('65/100', { exact: true })).not.toBeVisible()
  await page.getByRole('button', { name: /Match job|Match again/ }).click()
  await expect(page.getByText('82/100', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Save to tracker' }).first().click()
  await expect(page.getByRole('heading', { name: 'Application tracker' })).toBeVisible()
  await expect(page.getByText('82', { exact: true })).toBeVisible()
  const statusRequest = page.waitForResponse((response) => (
    response.url().includes('/api/applications/') && response.request().method() === 'PATCH'
  ))
  await page.getByLabel('Status for Backend Python Intern').selectOption('applied')
  await statusRequest
  const notesRequest = page.waitForResponse((response) => (
    response.url().includes('/api/applications/') && response.request().method() === 'PATCH'
  ))
  const trackerNotes = page.getByLabel('Notes for Backend Python Intern')
  await trackerNotes.fill('Applied through the original posting')
  await trackerNotes.blur()
  await notesRequest
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(page.getByLabel('Status for Backend Python Intern')).toHaveValue('applied')
  await expect(page.getByLabel('Notes for Backend Python Intern')).toHaveValue('Applied through the original posting')
  await page.reload()
  await page.getByRole('button', { name: 'Tracker', exact: true }).click()
  await expect(page.getByLabel('Status for Backend Python Intern')).toHaveValue('applied')
  await expect(page.getByLabel('Notes for Backend Python Intern')).toHaveValue('Applied through the original posting')
  await expect(page.getByText('82', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Discover' }).click()
  await page.getByRole('searchbox').fill('Backend Python Intern')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Backend Python Intern' })).toBeVisible()
  await page.getByRole('button', { name: 'Save to tracker' }).first().click()
  expect(mocks.applications).toHaveLength(1)
  await page.getByRole('button', { name: 'Discover' }).click()

  mocks.revision = 2
  mocks.jobs = [job(1, 'Backend Python Intern')]
  mocks.jobs[0].description = 'Updated: Required: Python, Java, and SQL. Preferred: Docker.'
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await expect(page.getByText('91/100', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Refresh match' }).click()
  await expect(page.getByText('91/100', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Tracker', exact: true }).click()
  await expect(page.getByText('91', { exact: true })).toBeVisible()
  expect(mocks.batchCalls.length).toBeGreaterThan(1)
})

test('Feature 4 tracker empty and error states, job details, duplicate save and reload persistence', async ({ page }) => {
  const mocks = await installApiMocks(page)
  await page.goto('/app')
  await page.getByRole('button', { name: 'Tracker', exact: true }).click()
  await expect(page.getByText('No tracked applications yet')).toBeVisible()

  mocks.failApplicationsList = true
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(page.getByText('Tracker temporarily unavailable.')).toBeVisible()
  mocks.failApplicationsList = false
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(page.getByText('No tracked applications yet')).toBeVisible()

  await page.getByRole('button', { name: 'Discover', exact: true }).click()
  await page.getByRole('searchbox').fill('Backend Python Intern')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Backend Python Intern' })).toBeVisible()
  await page.getByRole('button', { name: /Match job|Match again/ }).click()
  await expect(page.getByText('65/100', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Save to tracker' }).first().click()
  await expect(page.getByRole('heading', { name: 'Application tracker' })).toBeVisible()
  await expect(page.getByText('65', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Discover', exact: true }).click()
  await page.getByRole('button', { name: 'Save to tracker' }).first().click()
  expect(mocks.applications).toHaveLength(1)
  await page.getByRole('button', { name: 'Tracker', exact: true }).click()

  const role = page.getByLabel('Role for Backend Python Intern')
  const waitForApplicationUpdate = () => page.waitForResponse((response) => (
    response.url().includes('/api/applications/') && response.request().method() === 'PATCH'
  ))
  let updateRequest = waitForApplicationUpdate()
  await role.fill('Backend Engineering Intern')
  await page.getByLabel('Role for Backend Engineering Intern').blur()
  await updateRequest
  updateRequest = waitForApplicationUpdate()
  await page.getByLabel('Company for Backend Engineering Intern').fill('Example Labs')
  await page.getByLabel('Company for Backend Engineering Intern').blur()
  await updateRequest
  updateRequest = waitForApplicationUpdate()
  await page.getByLabel('Location for Backend Engineering Intern').fill('Remote - India')
  await page.getByLabel('Location for Backend Engineering Intern').blur()
  await updateRequest
  updateRequest = waitForApplicationUpdate()
  await page.getByLabel('Posting URL for Backend Engineering Intern').fill('https://example.com/jobs/updated')
  await page.getByLabel('Posting URL for Backend Engineering Intern').blur()
  await updateRequest
  const statusRequest = page.waitForResponse((response) => (
    response.url().includes('/api/applications/') && response.request().method() === 'PATCH'
  ))
  await page.getByLabel('Status for Backend Engineering Intern').selectOption('interview')
  await statusRequest
  const notesRequest = page.waitForResponse((response) => (
    response.url().includes('/api/applications/') && response.request().method() === 'PATCH'
  ))
  const notes = page.getByLabel('Notes for Backend Engineering Intern')
  await notes.fill('Interview scheduled')
  await notes.blur()
  await notesRequest
  await page.reload()
  await page.getByRole('button', { name: 'Tracker', exact: true }).click()
  await expect(page.getByLabel('Role for Backend Engineering Intern')).toHaveValue('Backend Engineering Intern')
  await expect(page.getByLabel('Company for Backend Engineering Intern')).toHaveValue('Example Labs')
  await expect(page.getByLabel('Location for Backend Engineering Intern')).toHaveValue('Remote - India')
  await expect(page.getByLabel('Posting URL for Backend Engineering Intern')).toHaveValue('https://example.com/jobs/updated')
  await expect(page.getByLabel('Status for Backend Engineering Intern')).toHaveValue('interview')
  await expect(page.getByLabel('Notes for Backend Engineering Intern')).toHaveValue('Interview scheduled')
  await expect(page.getByText('65', { exact: true })).toBeVisible()
})

test('Feature 5 Automation settings, human-review queue, pause/resume and emergency stop', async ({ page }) => {
  const mocks = await installApiMocks(page)
  await page.goto('/app')
  await page.getByRole('button', { name: 'Automation', exact: true }).click()
  await expect(page.getByText(/never submits applications/i)).toBeVisible()
  await expect(page.getByText('No runs yet.')).toBeVisible()

  await page.getByLabel('Daily limit').fill('3')
  await page.getByLabel('Min match score').fill('75')
  await page.getByLabel('Allowed locations (comma-separated)').fill('Remote, Bengaluru')
  await page.getByLabel('Allowed roles (comma-separated)').fill('intern, backend')
  await page.getByLabel('Excluded companies (comma-separated)').fill('Unsafe Co')
  await page.getByLabel('Mode').selectOption('manual_review_only')
  await page.getByLabel('Automation enabled').check()
  await page.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.getByText('Automation settings saved.')).toBeVisible()
  expect(mocks.automationSettings.enabled).toBe(true)
  expect(mocks.automationSettings.daily_limit).toBe(3)
  expect(mocks.automationSettings.min_match_score).toBe(75)

  await page.getByRole('button', { name: 'Run discovery/evaluation' }).click()
  await expect(page.getByText('Run completed: discovered 1, evaluated 1, queued 1, failed 0.')).toBeVisible()
  await expect(page.getByText(/#1 completed/)).toBeVisible()
  expect(mocks.automationLastRun.queued).toBe(1)
  expect(mocks.automationLastRun.submitted).toBe(0)

  await page.getByRole('button', { name: 'Pause' }).click()
  expect(mocks.automationSettings.paused).toBe(true)
  await page.getByRole('button', { name: 'Run discovery/evaluation' }).click()
  await expect(page.getByText('Automation is paused.', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Resume', exact: true }).click()
  expect(mocks.automationSettings.paused).toBe(false)
  await page.getByRole('button', { name: 'Emergency stop' }).click()
  expect(mocks.automationSettings.emergency_stop).toBe(true)
  await page.getByRole('button', { name: 'Run discovery/evaluation' }).click()
  await expect(page.getByText('Emergency stop is enabled.', { exact: true })).toBeVisible()
  expect(mocks.automationLastRun.submitted).toBe(0)
})

test('Feature 3 incomplete profile and deterministic fallback when AI is unavailable', async ({ page }) => {
  await installApiMocks(page, { incompleteProfile: true })
  await page.goto('/app')
  await page.getByRole('searchbox').fill('Backend Python Intern')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await page.getByRole('button', { name: /Match job|Match again/ }).click()
  await expect(page.getByText('0/100', { exact: true })).toBeVisible()
  await expect(page.getByText('insufficient data', { exact: true })).toBeVisible()
  await expect(page.getByText('Deterministic-only', { exact: true })).toBeVisible()
  await expect(page.getByText(/AI explanation unavailable/)).toBeVisible()
})

test('Feature 2 Discover filters, pagination, saved searches, details and tracker plus Feature 1 resume extraction', async ({ page }) => {
  const mocks = await installApiMocks(page)
  const firstPage = Array.from({ length: 20 }, (_, index) => job(index + 1, `Engineering Intern ${index + 1}`))
  const secondPageJob = job(21, 'Data Science Intern')
  mocks.jobs = firstPage
  const observedSearches = []
  await page.route('**/api/jobs/search**', async (route) => {
    const url = new URL(route.request().url())
    const pageNum = Number(url.searchParams.get('page') || 1)
    const workMode = url.searchParams.get('work_mode') || ''
    observedSearches.push({ page: pageNum, work_mode: workMode })
    const items = pageNum === 2 ? [secondPageJob] : firstPage
    const filtered = workMode ? items.filter((item) => item.work_mode === workMode) : items
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        query: url.searchParams.get('q') || '',
        count: filtered.length,
        total: 21,
        page: pageNum,
        limit: 20,
        page_size: 20,
        warnings: [],
        filters_applied: { work_mode: workMode },
        results: filtered,
      }),
    })
  })

  await page.goto('/app')
  await page.getByRole('searchbox').fill('intern')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Engineering Intern 1', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page.getByRole('heading', { name: 'Data Science Intern' })).toBeVisible()
  expect(observedSearches.some((item) => item.page === 2)).toBe(true)

  await page.getByRole('button', { name: 'Prev' }).click()
  await page.getByLabel('Work mode').selectOption('remote')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  expect(observedSearches.some((item) => item.work_mode === 'remote')).toBe(true)

  page.once('dialog', (dialog) => dialog.accept('Remote internships'))
  await page.getByRole('button', { name: 'Save search' }).click()
  await expect(page.getByRole('button', { name: 'Remote internships', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Delete Remote internships' }).click()

  await page.getByRole('button', { name: 'Details' }).first().click()
  await expect(page.getByText('Work mode: remote')).toBeVisible()
  await page.getByRole('button', { name: 'Save to tracker' }).first().click()
  await expect(page.getByRole('heading', { name: 'Application tracker' })).toBeVisible()
  await expect(page.getByLabel('Role for Engineering Intern 1')).toHaveValue('Engineering Intern 1')

  await page.getByRole('button', { name: 'Profile' }).click()
  await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible()
  await page.locator('#profile-name').fill('Alex Kumar')
  await page.getByRole('button', { name: 'Save profile' }).click()
  await expect(page.getByText('Profile saved locally.')).toBeVisible()
  await page.getByRole('button', { name: 'Resume Assist' }).click()
  await page.locator('#resume-file').setInputFiles({ name: 'resume.txt', mimeType: 'text/plain', buffer: Buffer.from('Alex Kumar\nPython and SQL') })
  await expect(page.getByText(/Extracted text from resume.txt/)).toBeVisible()
  await expect(page.getByText('Extracted fields (review)')).toBeVisible()
})
