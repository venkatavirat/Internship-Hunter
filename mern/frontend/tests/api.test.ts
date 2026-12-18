import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, AuthRequiredError, getCsrfToken } from '../src/api'

function mockFetch(status: number, body: any) {
  const fn = vi.fn().mockResolvedValue({
    status,
    ok: status >= 200 && status < 300,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

describe('MERN API client', () => {
  beforeEach(() => {
    document.cookie = 'ih_mern_csrf=csrf-token-123; path=/'
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    document.cookie = 'ih_mern_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
  })

  it('reads the CSRF cookie', () => {
    expect(getCsrfToken()).toBe('csrf-token-123')
  })

  it('sends CSRF header on authenticated mutations and uses credentials include', async () => {
    const fetchMock = mockFetch(200, { id: 'abc', title: 'Intern' })
    await api.createApplication({ title: 'Intern', company: 'Acme' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toContain('/api/applications')
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('include')
    expect(init.headers['x-csrf-token']).toBe('csrf-token-123')
    expect(init.headers['Content-Type']).toBe('application/json')
  })

  it('does not send CSRF header on GET requests', async () => {
    const fetchMock = mockFetch(200, [])
    await api.listApplications()
    const [, init] = fetchMock.mock.calls[0]
    expect(init.headers['x-csrf-token']).toBeUndefined()
  })

  it('throws AuthRequiredError on 401 responses', async () => {
    mockFetch(401, { detail: 'Authentication required' })
    await expect(api.automationStatus()).rejects.toBeInstanceOf(AuthRequiredError)
  })

  it('surfaces backend error details', async () => {
    mockFetch(422, { detail: [{ msg: 'Invalid date', loc: ['deadline_date'] }] })
    await expect(api.updateApplication('id', { deadline_date: 'bad' })).rejects.toThrow(/Invalid date/)
  })

  it('calls the new Express endpoints for automation, emails and resume', async () => {
    const fetchMock = mockFetch(200, { ok: true })
    await api.automationStatus()
    await api.emailOverview()
    await api.pauseAutomation()
    await api.resumeAssist({ job_description: 'x'.repeat(30), resume_text: 'y'.repeat(30), target_role: 'Intern' })
    const calls = fetchMock.mock.calls.map(([url, init]) => `${init?.method || 'GET'} ${url}`)
    expect(calls).toEqual([
      'GET /api/automation/status',
      'GET /api/emails/overview',
      'POST /api/automation/pause',
      'POST /api/resume/assist',
    ])
  })
})
