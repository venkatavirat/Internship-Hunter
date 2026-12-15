const API_BASE = import.meta.env.VITE_API_BASE || '/api';
const DEFAULT_TIMEOUT_MS = 90000;

let credentialsHeader = '';

export class AuthRequiredError extends Error {
  constructor(message = 'Authentication required') {
    super(message);
    this.name = 'AuthRequiredError';
    this.status = 401;
  }
}

export function setApiCredentials(username, password) {
  if (!username || !password) {
    credentialsHeader = '';
    return;
  }
  credentialsHeader = `Basic ${btoa(`${username}:${password}`)}`;
}

export function clearApiCredentials() {
  credentialsHeader = '';
}

function authHeaders() {
  return credentialsHeader ? { Authorization: credentialsHeader } : {};
}

function normalizeError(data, status) {
  const detail = data && (data.detail || data.message);
  if (typeof detail === 'string') return detail;
  if (detail && typeof detail === 'object') {
    const msg = detail.msg || detail.message;
    if (msg) return `${msg}${detail.loc ? ` (${detail.loc.join('.')})` : ''}`;
  }
  if (typeof data === 'string' && data.trim()) return data.slice(0, 300);
  return `Request failed (${status})`;
}

async function request(path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  const hasBody = options.body !== undefined;
  const headers = hasBody ? { 'Content-Type': 'application/json' } : {};

  try {
    const res = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers: { ...headers, ...authHeaders(), ...(options.headers || {}) },
      signal: controller.signal,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (res.status === 401) throw new AuthRequiredError();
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
  getProfile: () => request('/profile'),
  saveProfile: (payload) => request('/profile', { method: 'PUT', body: JSON.stringify(payload) }),
  searchJobs: (q, limit = 20) => request(`/jobs/search?q=${encodeURIComponent(q)}&limit=${limit}`),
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
        body: form,
        headers: authHeaders(),
        signal: controller.signal,
      });
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      if (res.status === 401) throw new AuthRequiredError();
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
  listApplications: () => request('/applications'),
  createApplication: (payload) => request('/applications', { method: 'POST', body: JSON.stringify(payload) }),
  updateApplication: (id, payload) => request(`/applications/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteApplication: (id) => request(`/applications/${id}`, { method: 'DELETE' }),
  automationStatus: () => request('/automation/status'),
  updateAutomationSettings: (payload) => request('/automation/settings', { method: 'PUT', body: JSON.stringify(payload) }),
  runAutomation: (payload) => request('/automation/run', { method: 'POST', body: JSON.stringify(payload) }),
  pauseAutomation: () => request('/automation/pause', { method: 'POST' }),
  resumeAutomation: () => request('/automation/resume', { method: 'POST' }),
  stopAutomation: () => request('/automation/stop', { method: 'POST' }),
  downloadTailoredPdf: async (payload) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90000);
    try {
      const res = await fetch(`${API_BASE}/resume/tailored-pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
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
      a.href = url; a.download = 'tailored_resume.pdf'; a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      if (err instanceof AuthRequiredError) throw err;
      if (err.name === 'AbortError') throw new Error('PDF generation timed out. Please try again.');
      throw err;
    } finally { clearTimeout(timer); }
  },
};
