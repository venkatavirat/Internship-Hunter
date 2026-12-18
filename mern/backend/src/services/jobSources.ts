import crypto from 'node:crypto';

export interface NormalizedJob {
  external_id: string;
  source: string;
  title: string;
  company: string;
  location: string;
  country: string;
  work_mode: string;
  url: string;
  application_url: string;
  description: string;
  tags: string[];
  required_skills: string[];
  salary_text: string;
  posted_at: string;
  job_type: string;
  category: string;
}

export interface SourceStatus {
  source: string;
  status: string;
  result_count: number;
  checked_at: string;
  warning: string;
}

export interface SourceSearchResult {
  jobs: NormalizedJob[];
  status: SourceStatus;
}

export const USER_AGENT = 'InternshipHunter-MERN/1.0 (+https://github.com/venkatavirat/Internship-Hunter)';

const COUNTRY_HINTS: Record<string, string> = {
  india: 'India', 'united states': 'United States', usa: 'United States', us: 'United States',
  uk: 'United Kingdom', 'united kingdom': 'United Kingdom', canada: 'Canada', germany: 'Germany',
  australia: 'Australia', singapore: 'Singapore', ireland: 'Ireland', france: 'France',
};

const SKILL_PATTERNS = [
  'python', 'java', 'javascript', 'typescript', 'react', 'next.js', 'node', 'node.js',
  'fastapi', 'django', 'flask', 'spring', 'sql', 'postgresql', 'postgres', 'mysql',
  'mongodb', 'redis', 'graphql', 'aws', 'gcp', 'azure', 'docker', 'kubernetes',
  'git', 'linux', 'c++', 'c#', 'go', 'rust', 'pandas', 'numpy', 'scikit-learn',
  'pytorch', 'tensorflow', 'machine learning', 'data analysis', 'excel', 'tableau',
  'power bi', 'figma', 'ci/cd', 'terraform',
];

export function cleanText(value: unknown): string {
  if (!value) return '';
  return String(value).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
}

export function normalizeUrl(value: string): string {
  const raw = (value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    for (const key of [...url.searchParams.keys()]) {
      if (key.toLowerCase().startsWith('utm_') || ['ref', 'fbclid', 'gclid'].includes(key.toLowerCase())) {
        url.searchParams.delete(key);
      }
    }
    return `${url.protocol.toLowerCase()}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, '')}${url.search}${url.hash}`;
  } catch {
    return raw;
  }
}

export function idFor(source: string, ...parts: string[]): string {
  return crypto.createHash('sha1').update([source, ...parts].join('|')).digest('hex').slice(0, 16);
}

export function inferCountry(location: string): string {
  const value = (location || '').toLowerCase();
  for (const [hint, country] of Object.entries(COUNTRY_HINTS)) {
    if (new RegExp(`\\b${hint.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(value)) return country;
  }
  if (location.includes(',')) {
    const tail = location.split(',').pop()?.trim() || '';
    if (tail.length >= 2 && tail.length <= 40 && !/\d/.test(tail)) return tail;
  }
  return '';
}

export function inferWorkMode(location = '', jobType = '', description = ''): string {
  const primary = `${location} ${jobType}`.toLowerCase();
  if (primary.includes('hybrid')) return 'hybrid';
  if (['remote', 'work from home', 'anywhere', 'worldwide'].some((t) => primary.includes(t))) return 'remote';
  if (['on-site', 'onsite', 'in office', 'in-person'].some((t) => primary.includes(t))) return 'onsite';
  const desc = (description || '').toLowerCase();
  if (/\bhybrid\s+(?:work|role|model|schedule|position|environment|office|setup)\b/.test(desc)) return 'hybrid';
  if (['fully remote', '100% remote', 'work from home', 'remote position', 'remote role', 'remote'].some((t) => desc.includes(t))) return 'remote';
  if (['on-site', 'onsite', 'in-office', 'in person'].some((t) => desc.includes(t))) return 'onsite';
  return 'unknown';
}

export function inferCategory(title: string, tags: string[], jobType: string, jobLevel = ''): string {
  const value = `${title} ${tags.join(' ')} ${jobType} ${jobLevel}`.toLowerCase();
  if (['intern', 'co-op', 'coop', 'apprentice', 'trainee'].some((t) => value.includes(t))) return 'internship';
  if (['junior', 'entry', 'graduate', 'new grad', 'early career', 'fresher'].some((t) => value.includes(t))) return 'entry_level';
  return 'job';
}

export function extractSkills(tags: string[], description: string): string[] {
  const skills: string[] = [];
  const seen = new Set<string>();
  for (const tag of tags) {
    const value = String(tag).trim().slice(0, 60);
    if (value && !seen.has(value.toLowerCase())) { skills.push(value); seen.add(value.toLowerCase()); }
  }
  const text = (description || '').toLowerCase();
  for (const token of SKILL_PATTERNS) {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = token.length <= 3 || /[+#./]/.test(token)
      ? new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`)
      : new RegExp(`\\b${escaped}\\b`);
    if (pattern.test(text) && !seen.has(token.toLowerCase())) {
      skills.push(token); seen.add(token.toLowerCase());
    }
  }
  return skills.slice(0, 20);
}

export function parsePostedAt(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'number') {
    const date = new Date(value * 1000);
    return Number.isNaN(date.getTime()) ? '' : date.toISOString();
  }
  return String(value).trim().slice(0, 100);
}

export function salaryText(value: unknown): string {
  if (value === null || value === undefined || typeof value === 'boolean') return '';
  const text = String(value).trim();
  if (!text || ['0', 'none', 'null', 'nan'].includes(text.toLowerCase())) return '';
  return text.slice(0, 120);
}

export function formatSalaryRange(min?: unknown, max?: unknown, currency?: unknown): string {
  const num = (val: unknown) => {
    if (val === null || val === undefined || val === '') return '';
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return '';
    return Number.isInteger(n) ? n.toLocaleString('en-US') : String(val);
  };
  const lo = num(min);
  const hi = num(max);
  let cur = String(currency || '').trim().toUpperCase();
  if (['NONE', 'NULL', 'NAN'].includes(cur)) cur = '';
  const out = lo && hi && lo !== hi ? `${lo} - ${hi}` : (lo || hi);
  if (!out) return '';
  return `${out} ${cur}`.trim().slice(0, 120);
}

export function queryMatches(query: string, haystack: string): boolean {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const normalized = haystack.toLowerCase();
  return terms.every((term) => normalized.includes(term));
}

async function fetchJson(url: string, params: Record<string, string | number> = {}): Promise<{ data: Record<string, unknown> | null; warning: string; status: number }> {
  const target = new URL(url);
  for (const [key, value] of Object.entries(params)) target.searchParams.set(key, String(value));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(target, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: controller.signal,
    });
    if (response.status === 429) {
      const retry = response.headers.get('retry-after');
      return { data: null, status: 429, warning: `rate-limited this request.${retry ? ` Retry after ${retry}.` : ''}` };
    }
    if (!response.ok) return { data: null, status: response.status, warning: `returned HTTP ${response.status}; saved listings are still available.` };
    const data = (await response.json()) as unknown;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { data: null, status: response.status, warning: 'returned an unexpected response; saved listings are still available.' };
    }
    return { data: data as Record<string, unknown>, status: response.status, warning: '' };
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'AbortError';
    return {
      data: null,
      status: 0,
      warning: aborted ? 'timed out; saved listings are still available.' : 'could not be reached; saved listings are still available.',
    };
  } finally {
    clearTimeout(timer);
  }
}

function safeNormalize(items: unknown[], normalizer: (item: Record<string, unknown>) => NormalizedJob | null): NormalizedJob[] {
  const normalized: NormalizedJob[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    try {
      const job = normalizer(item as Record<string, unknown>);
      if (job) normalized.push(job);
    } catch {
      // Isolate malformed entries.
    }
  }
  return normalized;
}

export function normalizeRemotive(item: Record<string, unknown>): NormalizedJob | null {
  const title = cleanText(item.title);
  const url = normalizeUrl(String(item.url || ''));
  if (!title || !url) return null;
  const company = cleanText(item.company_name);
  const description = cleanText(item.description).slice(0, 12000);
  const location = cleanText(item.candidate_required_location) || 'Remote';
  const rawTags = Array.isArray(item.tags) ? item.tags : [];
  const tags = rawTags.map(cleanText).filter(Boolean).slice(0, 12);
  const jobType = cleanText(item.job_type);
  let workMode = inferWorkMode(location, jobType, description);
  if (workMode === 'unknown') workMode = 'remote';
  return {
    external_id: idFor('remotive', String(item.id || ''), title, company, url),
    source: 'remotive', title, company, location, country: inferCountry(location), work_mode: workMode,
    url, application_url: url, description, tags, required_skills: extractSkills(tags, description),
    salary_text: salaryText(item.salary), posted_at: parsePostedAt(item.publication_date), job_type: jobType,
    category: inferCategory(title, tags, jobType),
  };
}

export function normalizeArbeitnow(item: Record<string, unknown>): NormalizedJob | null {
  const title = cleanText(item.title);
  const url = normalizeUrl(String(item.url || ''));
  if (!title || !url) return null;
  const company = cleanText(item.company_name);
  const description = cleanText(item.description).slice(0, 12000);
  let location = cleanText(item.location);
  const remote = Boolean(item.remote);
  if (remote && !location) location = 'Remote';
  const rawTags = Array.isArray(item.tags) ? item.tags : [];
  const tags = rawTags.map(cleanText).filter(Boolean).slice(0, 12);
  const jobTypes = Array.isArray(item.job_types) ? item.job_types : [];
  const jobType = cleanText(jobTypes[0]);
  return {
    external_id: idFor('arbeitnow', String(item.slug || ''), title, company, url),
    source: 'arbeitnow', title, company, location, country: inferCountry(location),
    work_mode: inferWorkMode(location, remote ? 'remote' : '', description),
    url, application_url: url, description, tags, required_skills: extractSkills(tags, description),
    salary_text: '', posted_at: parsePostedAt(item.created_at), job_type: jobType,
    category: inferCategory(title, tags, jobType),
  };
}

export function normalizeJobicy(item: Record<string, unknown>): NormalizedJob | null {
  const title = cleanText(item.jobTitle || item.title);
  const url = normalizeUrl(String(item.url || item.jobUrl || ''));
  if (!title || !url) return null;
  const company = cleanText(item.companyName || item.company);
  const description = cleanText(item.jobDescription || item.description || item.jobExcerpt).slice(0, 12000);
  const location = cleanText(item.jobGeo || item.location);
  const rawTags = Array.isArray(item.jobIndustry) ? item.jobIndustry : [];
  const tags = rawTags.map(cleanText).filter(Boolean).slice(0, 12);
  const jobTypeRaw = item.jobType;
  const jobType = Array.isArray(jobTypeRaw) ? jobTypeRaw.map(cleanText).filter(Boolean).join(', ') : cleanText(jobTypeRaw);
  const levelRaw = item.jobLevel || item.jobLevelSlugs;
  const jobLevel = Array.isArray(levelRaw) ? levelRaw.map(cleanText).filter(Boolean).join(', ') : cleanText(levelRaw);
  let workMode = inferWorkMode(location, jobType, description);
  if (workMode === 'unknown') workMode = 'remote';
  return {
    external_id: idFor('jobicy', String(item.id || item.jobId || ''), title, company, url),
    source: 'jobicy', title, company, location, country: inferCountry(location), work_mode: workMode,
    url, application_url: url, description, tags, required_skills: extractSkills(tags, description),
    salary_text: formatSalaryRange(item.annualSalaryMin || item.salaryMin, item.annualSalaryMax || item.salaryMax, item.salaryCurrency),
    posted_at: parsePostedAt(item.pubDate || item.publishedAt), job_type: jobType,
    category: inferCategory(title, tags, jobType, jobLevel),
  };
}

export const SOURCE_NAMES = ['remotive', 'arbeitnow', 'jobicy'] as const;

function checkedAt() {
  return new Date().toISOString();
}

export async function searchRemotive(): Promise<SourceSearchResult> {
  const { data, warning } = await fetchJson('https://remotive.com/api/remote-jobs', { limit: 100 });
  if (warning || !data) {
    return { jobs: [], status: { source: 'remotive', status: 'unavailable', result_count: 0, checked_at: checkedAt(), warning: `Remotive ${warning}` } };
  }
  const items = data.jobs;
  const jobs = Array.isArray(items) ? safeNormalize(items, normalizeRemotive) : [];
  if (!Array.isArray(items)) {
    return { jobs: [], status: { source: 'remotive', status: 'unavailable', result_count: 0, checked_at: checkedAt(), warning: 'Remotive returned an unexpected job list; saved listings are still available.' } };
  }
  return { jobs, status: { source: 'remotive', status: 'available', result_count: jobs.length, checked_at: checkedAt(), warning: '' } };
}

export async function searchArbeitnow(): Promise<SourceSearchResult> {
  const jobs: NormalizedJob[] = [];
  const warnings: string[] = [];
  for (let page = 1; page <= 2; page += 1) {
    const { data, warning } = await fetchJson('https://www.arbeitnow.com/api/job-board-api', { page });
    if (warning || !data) { warnings.push(`Arbeitnow ${warning}`); break; }
    const items = data.data;
    if (!Array.isArray(items)) { warnings.push('Arbeitnow returned an unexpected job list; saved listings are still available.'); break; }
    jobs.push(...safeNormalize(items, normalizeArbeitnow));
    const links = data.links as { next?: string } | undefined;
    if (!links || !links.next) break;
  }
  const status = warnings.length && !jobs.length ? 'unavailable' : warnings.length ? 'partial' : 'available';
  return { jobs, status: { source: 'arbeitnow', status, result_count: jobs.length, checked_at: checkedAt(), warning: warnings.join(' ') } };
}

export async function searchJobicy(): Promise<SourceSearchResult> {
  const jobs: NormalizedJob[] = [];
  const warnings: string[] = [];
  let cursor = '';
  for (let page = 0; page < 2; page += 1) {
    const params: Record<string, string | number> = { count: 100 };
    if (cursor) params.cursor = cursor;
    const { data, warning } = await fetchJson('https://jobicy.com/api/jobs', params);
    if (warning || !data) { warnings.push(`Jobicy ${warning}`); break; }
    const items = data.jobs;
    if (!Array.isArray(items)) { warnings.push('Jobicy returned an unexpected job list; saved listings are still available.'); break; }
    jobs.push(...safeNormalize(items, normalizeJobicy));
    cursor = String(data.nextCursor || '');
    if (!cursor) break;
  }
  const status = warnings.length && !jobs.length ? 'unavailable' : warnings.length ? 'partial' : 'available';
  return { jobs, status: { source: 'jobicy', status, result_count: jobs.length, checked_at: checkedAt(), warning: warnings.join(' ') } };
}

export const SOURCE_SEARCHERS: Record<string, () => Promise<SourceSearchResult>> = {
  remotive: searchRemotive,
  arbeitnow: searchArbeitnow,
  jobicy: searchJobicy,
};
