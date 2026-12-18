const API_BASE: string = import.meta.env.VITE_API_BASE || '/api';
const DEFAULT_TIMEOUT_MS = 90000;
const CSRF_COOKIE = 'ih_mern_csrf';
const CSRF_HEADER = 'x-csrf-token';

export function getCsrfToken(): string {
  if (typeof document === 'undefined') return '';
  const match = document.cookie.split('; ').find((row) => row.startsWith(`${CSRF_COOKIE}=`));
  return match ? decodeURIComponent(match.slice(CSRF_COOKIE.length + 1)) : '';
}

function csrfHeaders(method: string): Record<string, string> {
  if (['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())) return {};
  const token = getCsrfToken();
  return token ? { [CSRF_HEADER]: token } : {};
}

export function apiBaseUrl(): string {
  if (API_BASE.startsWith('http')) return API_BASE.replace(/\/api$/, '');
  return window.location.origin;
}

export class AuthRequiredError extends Error {
  status: number;
  constructor(message = 'Authentication required') {
    super(message);
    this.name = 'AuthRequiredError';
    this.status = 401;
  }
}

function normalizeError(data, status) {
  const detail = data && (data.detail || data.message);
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail) && detail.length > 0) {
    const first = detail[0];
    if (typeof first === 'string') return first;
    if (first && typeof first === 'object' && first.msg) {
      return `${first.msg}${first.loc ? ` (${first.loc.join('.')})` : ''}`;
    }
  }
  if (detail && typeof detail === 'object') {
    const msg = detail.msg || detail.message;
    if (msg) return `${msg}${detail.loc ? ` (${detail.loc.join('.')})` : ''}`;
  }
  if (typeof data === 'string' && data.trim()) return data.slice(0, 300);
  return `Request failed (${status})`;
}

async function request(path: string, options: any = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  const hasBody = options.body !== undefined;
  const method = String(options.method || 'GET').toUpperCase();
  const headers = { ...(hasBody ? { 'Content-Type': 'application/json' } : {}), ...csrfHeaders(method) };

  try {
    const res = await fetch(`${API_BASE}${path}`, {
      credentials: 'include',
      ...options,
      headers: { ...headers, ...(options.headers || {}) },
      signal: controller.signal,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (res.status === 401) throw new AuthRequiredError(normalizeError(data, 401));
    if (!res.ok) throw new Error(normalizeError(data, res.status));
    return data;
  } catch (err) {
    if (err instanceof AuthRequiredError) throw err;
    if (err.name === 'AbortError') throw new Error('Request timed out. Please try again.');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export const api = {
  health: () => request('/health'),
  authStatus: () => request('/auth/status'),
  me: () => request('/auth/me'),
  login: (payload) => request('/auth/login', { method: 'POST', body: JSON.stringify(payload) }),
  register: (payload) => request('/auth/register', { method: 'POST', body: JSON.stringify(payload) }),
  demoLogin: () => request('/auth/demo', { method: 'POST' }),
  logout: () => request('/auth/logout', { method: 'POST' }),
  getProfile: () => request('/profile'),
  saveProfile: (payload) => request('/profile', { method: 'PUT', body: JSON.stringify(payload) }),
  searchJobs: (q, opts: any = {}) => {
    const o = (typeof opts === 'number') ? { limit: opts } : (opts || {});
    const params = new URLSearchParams();
    params.set('q', q || '');
    params.set('limit', String(o.limit ?? 20));
    params.set('page', String(o.page ?? 1));
    if (o.source) params.set('source', o.source);
    if (o.location) params.set('location', o.location);
    if (o.country) params.set('country', o.country);
    if (o.skills) params.set('skills', o.skills);
    if (o.work_mode) params.set('work_mode', o.work_mode);
    if (o.category) params.set('category', o.category);
    if (o.sort) params.set('sort', o.sort);
    if (o.include_expired) params.set('include_expired', 'true');
    if (o.discover === false) params.set('discover', 'false');
    return request(`/jobs/search?${params.toString()}`);
  },
  jobSuggestions: (q, opts: any = {}) => {
    const params = new URLSearchParams({ q, limit: String(opts.limit ?? 8) });
    return request(`/jobs/suggestions?${params.toString()}`);
  },
  getJob: (id) => request(`/jobs/${id}`),
  matchJob: (id: string, payload: any = {}) => request(`/jobs/${id}/match`, { method: 'POST', body: JSON.stringify(payload) }),
  matchJobsBatch: (payload) => request('/jobs/match/batch', { method: 'POST', body: JSON.stringify(payload) }),
  listSavedSearches: () => request('/saved-searches'),
  createSavedSearch: (payload) => request('/saved-searches', { method: 'POST', body: JSON.stringify(payload) }),
  updateSavedSearch: (id, payload) => request(`/saved-searches/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteSavedSearch: (id) => request(`/saved-searches/${id}`, { method: 'DELETE' }),
  analyze: (payload) => request('/analyze', { method: 'POST', body: JSON.stringify(payload) }),
  resumeAssist: (payload) => request('/resume/assist', { method: 'POST', body: JSON.stringify(payload) }),
  extractResume: async (file) => {
    const form = new FormData();
    form.append('file', file);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const res = await fetch(`${API_BASE}/resume/extract`, {
        method: 'POST',
        credentials: 'include',
        headers: csrfHeaders('POST'),
        body: form,
        signal: controller.signal,
      });
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      if (res.status === 401) throw new AuthRequiredError(normalizeError(data, 401));
      if (!res.ok) throw new Error(normalizeError(data, res.status));
      return data;
    } catch (err) {
      if (err instanceof AuthRequiredError) throw err;
      if (err.name === 'AbortError') throw new Error('Upload timed out. Please try again.');
      throw err;
    } finally {
      clearTimeout(timer);
    }
  },
  listResumeVersions: () => request('/resume/versions'),
  getResumeVersion: (id) => request(`/resume/versions/${id}`),
  createResumeVersion: (payload) => request('/resume/versions', { method: 'POST', body: JSON.stringify(payload) }),
  compareResumeVersions: (leftId, rightId) => request(`/resume/versions/compare?left_id=${encodeURIComponent(leftId)}&right_id=${encodeURIComponent(rightId)}`),
  previewResume: (payload) => request('/resume/preview', { method: 'POST', body: JSON.stringify(payload) }),
  listApplications: (opts: any = {}) => {
    const params = new URLSearchParams();
    if (opts.q) params.set('q', opts.q);
    if (opts.status) params.set('status', opts.status);
    if (opts.company) params.set('company', opts.company);
    if (opts.source) params.set('source', opts.source);
    if (opts.date_from) params.set('date_from', opts.date_from);
    if (opts.date_to) params.set('date_to', opts.date_to);
    if (opts.sort) params.set('sort', opts.sort);
    if (opts.offset) params.set('offset', String(opts.offset));
    if (opts.limit) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return request(qs ? `/applications?${qs}` : '/applications');
  },
  getApplication: (id) => request(`/applications/${id}`),
  applicationHistory: (id) => request(`/applications/${id}/history`),
  applicationStats: () => request('/applications/stats'),
  createApplication: (payload) => request('/applications', { method: 'POST', body: JSON.stringify(payload) }),
  updateApplication: (id, payload) => request(`/applications/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteApplication: (id) => request(`/applications/${id}`, { method: 'DELETE' }),
  importApplicationsCsv: async (file, dryRun = true) => {
    const form = new FormData();
    form.append('file', file);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
      const res = await fetch(`${API_BASE}/applications/import?dry_run=${dryRun ? 'true' : 'false'}`, {
        method: 'POST',
        credentials: 'include',
        headers: csrfHeaders('POST'),
        body: form,
        signal: controller.signal,
      });
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      if (res.status === 401) throw new AuthRequiredError(normalizeError(data, 401));
      if (!res.ok) throw new Error(normalizeError(data, res.status));
      return data;
    } catch (err) {
      if (err instanceof AuthRequiredError) throw err;
      if (err.name === 'AbortError') throw new Error('CSV import timed out. Please try again.');
      throw err;
    } finally {
      clearTimeout(timer);
    }
  },
  emailOverview: () => request('/emails/overview'),
  emailStatus: () => request('/emails/status'),
  emailConnect: (provider) => request(`/emails/connect/${provider}`, { method: 'POST' }),
  emailSyncAccount: (id) => request(`/emails/accounts/${id}/sync`, { method: 'POST' }),
  emailDisconnectAccount: (id) => request(`/emails/accounts/${id}`, { method: 'DELETE' }),
  emailMessages: (opts: any = {}) => {
    const params = new URLSearchParams();
    if (opts.status) params.set('status', opts.status);
    if (opts.classification) params.set('classification', opts.classification);
    if (opts.limit) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return request(qs ? `/emails/messages?${qs}` : '/emails/messages');
  },
  emailMessageAction: (id, payload) => request(`/emails/messages/${id}/action`, { method: 'POST', body: JSON.stringify(payload) }),
  emailSyncAll: () => request('/emails/sync', { method: 'POST' }),
  updateEmailSettings: (payload) => request('/emails/settings', { method: 'PUT', body: JSON.stringify(payload) }),
  automationStatus: () => request('/automation/status'),
  updateAutomationSettings: (payload) => request('/automation/settings', { method: 'PUT', body: JSON.stringify(payload) }),
  runAutomation: (payload) => request('/automation/run', { method: 'POST', body: JSON.stringify(payload) }),
  pauseAutomation: () => request('/automation/pause', { method: 'POST' }),
  resumeAutomation: () => request('/automation/resume', { method: 'POST' }),
  stopAutomation: () => request('/automation/stop', { method: 'POST' }),
  approveAutomationItem: (id: string, payload: any = { target_status: 'interested' }) =>
    request(`/automation/queue/${id}/approve`, { method: 'POST', body: JSON.stringify(payload) }),
  dismissAutomationItem: (id) => request(`/automation/queue/${id}/dismiss`, { method: 'POST' }),
  aiStatus: () => request('/ai/status'),
  downloadTailoredPdf: async (payload) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90000);
    try {
      const res = await fetch(`${API_BASE}/resume/tailored-pdf`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', ...csrfHeaders('POST') },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (res.status === 401) throw new AuthRequiredError();
      if (!res.ok) {
        const text = await res.text();
        let data = null; try { data = JSON.parse(text); } catch { data = text; }
        throw new Error(normalizeError(data, res.status));
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'profile_resume.pdf'; a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      if (err instanceof AuthRequiredError) throw err;
      if (err.name === 'AbortError') throw new Error('PDF generation timed out. Please try again.');
      throw err;
    } finally { clearTimeout(timer); }
  },
  downloadTailoredDocx: async (payload) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90000);
    try {
      const res = await fetch(`${API_BASE}/resume/tailored-docx`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', ...csrfHeaders('POST') },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (res.status === 401) throw new AuthRequiredError();
      if (!res.ok) {
        const text = await res.text();
        let data = null; try { data = JSON.parse(text); } catch { data = text; }
        throw new Error(normalizeError(data, res.status));
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'profile_resume.docx'; a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      if (err instanceof AuthRequiredError) throw err;
      if (err.name === 'AbortError') throw new Error('DOCX generation timed out. Please try again.');
      throw err;
    } finally { clearTimeout(timer); }
  },
};
