import crypto from 'node:crypto';
import { JobListing, JobSourceState } from '../models/index.js';
import type { NormalizedJob, SourceStatus } from './jobSources.js';
import { SOURCE_NAMES, SOURCE_SEARCHERS, cleanText, normalizeUrl, queryMatches } from './jobSources.js';

export const UNAVAILABLE_RETRY_SECONDS = 60;

const REFRESH_AFTER: Record<string, number> = {
  remotive: 6 * 60 * 60,
  arbeitnow: 60 * 60,
  jobicy: 60 * 60,
};

function norm(text: string): string {
  return cleanText(text || '').toLowerCase();
}

export function jobDedupeKey(source: string, title: string, company: string, url: string): string {
  const normalizedUrl = normalizeUrl(url);
  const raw = normalizedUrl
    ? `url::${normalizedUrl.toLowerCase()}`
    : `tc::${norm(title)}::${norm(company)}::${norm(source)}`;
  if (raw.length <= 295) return raw;
  return `urlh::${crypto.createHash('sha256').update(raw).digest('hex')}`;
}

export function serializeJob(job: Record<string, any>, freshness = 'previously_stored') {
  const tags = Array.isArray(job.tags) ? job.tags : String(job.tags || '').split(',').map((s) => s.trim()).filter(Boolean);
  const skills = Array.isArray(job.required_skills) ? job.required_skills : String(job.required_skills || '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    id: job.external_id || String(job._id),
    db_id: String(job._id),
    source: job.source || '',
    title: job.title || '',
    company: job.company || '',
    location: job.location || '',
    country: job.country || '',
    work_mode: job.work_mode || 'unknown',
    url: job.url || '',
    application_url: job.application_url || job.url || '',
    description: job.description || '',
    tags: tags.slice(0, 20),
    required_skills: skills.slice(0, 20),
    salary_text: job.salary_text || '',
    posted_at: job.posted_at || '',
    discovered_at: job.discovered_at instanceof Date ? job.discovered_at.toISOString() : (job.discovered_at || ''),
    last_seen_at: job.last_seen_at instanceof Date ? job.last_seen_at.toISOString() : (job.last_seen_at || ''),
    is_expired: Boolean(job.is_expired),
    job_type: job.job_type || '',
    category: job.category || '',
    freshness: job.is_expired ? 'expired' : freshness,
  };
}

interface FetchResult {
  jobs: NormalizedJob[];
  warnings: string[];
  statuses: SourceStatus[];
  freshKeys: Set<string>;
}

export async function fetchNormalized(options: { query: string; limit: number; source?: string; useCache?: boolean }): Promise<FetchResult> {
  const selected = SOURCE_NAMES.filter((name) => !options.source || name === options.source);
  const now = new Date();
  const statuses: Record<string, SourceStatus> = {};
  const warnings: string[] = [];
  for (const name of SOURCE_NAMES) statuses[name] = { source: name, status: 'not_requested', result_count: 0, checked_at: '', warning: '' };

  const toFetch: string[] = [];
  for (const name of selected) {
    const state = options.useCache === false ? null : await JobSourceState.findOne({ source: name }).lean();
    const age = state?.last_attempt_at ? (now.getTime() - new Date(state.last_attempt_at).getTime()) / 1000 : null;
    const freshAvailable = state && ['available', 'partial'].includes(state.status) && (state.last_success_at || state.last_attempt_at);
    if (state && age !== null && ((['available', 'partial'].includes(state.status) && age < REFRESH_AFTER[name]) || (state.status === 'unavailable' && age < UNAVAILABLE_RETRY_SECONDS))) {
      if (freshAvailable) {
        statuses[name] = {
          source: name,
          status: 'cached',
          result_count: state.result_count || 0,
          checked_at: (state.last_success_at || state.last_attempt_at)?.toISOString?.() || '',
          warning: state.warning || '',
        };
      } else {
        statuses[name] = {
          source: name, status: 'unknown', result_count: 0,
          checked_at: state.last_attempt_at?.toISOString?.() || '',
          warning: state.warning || '',
        };
      }
      if (state.status === 'unavailable' && state.warning) warnings.push(state.warning);
      continue;
    }
    toFetch.push(name);
  }

  const fetchedJobs: NormalizedJob[] = [];
  const results = await Promise.all(toFetch.map(async (name) => ({ name, result: await SOURCE_SEARCHERS[name]() })));
  for (const { name, result } of results) {
    statuses[name] = result.status;
    if (result.status.warning) warnings.push(result.status.warning);
    if (['available', 'partial'].includes(result.status.status)) fetchedJobs.push(...result.jobs);
    await JobSourceState.updateOne(
      { source: name },
      {
        $set: {
          last_attempt_at: now,
          status: result.status.status,
          result_count: result.status.result_count,
          warning: result.status.warning.slice(0, 1000),
          ...( ['available', 'partial'].includes(result.status.status) ? { last_success_at: now } : {}),
        },
        $setOnInsert: { source: name },
      },
      { upsert: true },
    );
  }

  const seen = new Set<string>();
  const seenTc = new Set<string>();
  const deduped: NormalizedJob[] = [];
  const freshKeys = new Set<string>();
  for (const job of fetchedJobs) {
    if (!String(job.title || '').trim() || !String(job.url || '').trim()) continue;
    const key = jobDedupeKey(job.source, job.title, job.company, job.url);
    const tc = `${norm(job.title)}::${norm(job.company)}`;
    if (seen.has(key)) continue;
    if (norm(job.title) && norm(job.company) && seenTc.has(tc)) continue;
    seen.add(key);
    if (norm(job.title) && norm(job.company)) seenTc.add(tc);
    deduped.push(job);
    freshKeys.add(key);
  }
  return { jobs: deduped, warnings, statuses: SOURCE_NAMES.map((name) => statuses[name]), freshKeys };
}

export function filterAndRank(jobs: NormalizedJob[], query: string, limit: number): NormalizedJob[] {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matched = jobs.filter((job) => queryMatches(query, `${job.title} ${job.company} ${job.description} ${job.location} ${job.country} ${job.source} ${job.tags.join(' ')}`));
  const relevance = (job: NormalizedJob) => {
    const title = job.title.toLowerCase();
    const tags = job.tags.join(' ').toLowerCase();
    const description = job.description.toLowerCase();
    return terms.reduce((sum, term) => sum + (title.includes(term) ? 8 : 0) + (tags.includes(term) ? 3 : 0) + (description.includes(term) ? 1 : 0), 0);
  };
  matched.sort((a, b) => (String(b.posted_at || '')).localeCompare(String(a.posted_at || '')));
  matched.sort((a, b) => relevance(b) - relevance(a));
  return matched.slice(0, Math.max(1, Math.min(limit, 100)));
}

export async function searchJobsDetailed(query: string, limit = 20): Promise<{ jobs: ReturnType<typeof serializeJob>[]; warnings: string[] }> {
  const fetched = await fetchNormalized({ query, limit, useCache: false });
  const ranked = filterAndRank(fetched.jobs, query, limit);
  return {
    jobs: ranked.map((job) => serializeJob({ ...job, _id: job.external_id, freshness: 'freshly_fetched' }, 'freshly_fetched')),
    warnings: fetched.warnings,
  };
}

export async function discoverAndStoreJobs(options: {
  query: string; limit?: number; location?: string; country?: string; source?: string;
}): Promise<{ created: number; warnings: string[]; statuses: SourceStatus[]; freshKeys: Set<string> }> {
  const fetched = await fetchNormalized({
    query: options.query,
    limit: options.limit ?? 20,
    source: options.source,
    useCache: true,
  });
  return { created: await upsertJobs(fetched.jobs), warnings: fetched.warnings, statuses: fetched.statuses, freshKeys: fetched.freshKeys };
}

export async function upsertJobs(fetched: NormalizedJob[]): Promise<number> {
  const now = new Date();
  let created = 0;
  const unique = new Map<string, NormalizedJob>();
  for (const job of fetched) {
    if (!String(job.title || '').trim() || !String(job.url || '').trim()) continue;
    const key = String((job as { dedupe_key?: string }).dedupe_key || jobDedupeKey(job.source, job.title, job.company, job.url));
    if (!unique.has(key)) unique.set(key, job);
  }
  for (const [key, job] of unique) {
    const update = {
      external_id: String(job.external_id || '').slice(0, 200),
      source: String(job.source || '').slice(0, 100),
      title: String(job.title || '').slice(0, 300),
      company: String(job.company || '').slice(0, 300),
      location: String(job.location || '').slice(0, 200),
      country: String(job.country || '').slice(0, 120),
      work_mode: String(job.work_mode || 'unknown').slice(0, 40),
      url: String(job.url || ''),
      application_url: String(job.application_url || job.url || ''),
      description: String(job.description || ''),
      tags: job.tags.slice(0, 30),
      required_skills: job.required_skills.slice(0, 30),
      salary_text: String(job.salary_text || '').slice(0, 300),
      posted_at: String(job.posted_at || '').slice(0, 100),
      job_type: String(job.job_type || '').slice(0, 100),
      category: String(job.category || '').slice(0, 100),
      last_seen_at: now,
      is_expired: false,
      expires_at: null,
    };
    const result = await JobListing.updateOne(
      { dedupe_key: key.slice(0, 300) },
      {
        $set: update,
        $setOnInsert: {
          dedupe_key: key.slice(0, 300),
          discovered_at: now,
          status: 'discovered',
          source: job.source,
        },
      },
      { upsert: true },
    );
    if (result.upsertedCount > 0) created += 1;
  }
  const staleCutoff = new Date(now.getTime() - 45 * 24 * 60 * 60 * 1000);
  await JobListing.updateMany(
    { is_expired: false, last_seen_at: { $lt: staleCutoff } },
    { $set: { is_expired: true, expires_at: now } },
  );
  return created;
}

export function buildJobQuery(options: {
  source?: string; location?: string; country?: string; skills?: string; work_mode?: string; category?: string;
  q?: string; include_expired?: boolean;
}) {
  const filter: Record<string, unknown> = {};
  if (!options.include_expired) filter.is_expired = false;
  if (options.source) filter.source = options.source;
  if (options.location) filter.location = { $regex: escapeRegex(options.location), $options: 'i' };
  if (options.country) filter.country = { $regex: escapeRegex(options.country), $options: 'i' };
  if (options.work_mode) filter.work_mode = options.work_mode;
  if (options.category) filter.category = options.category;
  const skills = (options.skills || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (skills.length) filter.required_skills = { $all: skills.map((s) => new RegExp(escapeRegex(s), 'i')) };
  const q = (options.q || '').trim();
  if (q) {
    const terms = q.split(/\s+/).slice(0, 8);
    filter.$and = terms.map((term) => ({
      $or: ['title', 'company', 'description', 'location', 'country', 'source', 'tags'].map((field) => ({
        [field]: { $regex: escapeRegex(term), $options: 'i' },
      })),
    }));
  }
  return filter;
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function queryJobs(options: {
  q?: string; source?: string; location?: string; country?: string; skills?: string; work_mode?: string; category?: string;
  sort?: string; include_expired?: boolean; limit: number; offset: number;
}) {
  const filter = buildJobQuery(options);
  const sort: Record<string, 1 | -1> = {};
  if (options.sort === 'recent') sort.last_seen_at = -1;
  else if (options.sort === 'company') sort.company = 1;
  else if (options.sort === 'title') sort.title = 1;
  else { sort.last_seen_at = -1; sort._id = -1; }
  const [rows, total] = await Promise.all([
    JobListing.find(filter).sort(sort).skip(options.offset).limit(options.limit).lean(),
    JobListing.countDocuments(filter),
  ]);
  return { rows, total };
}

export async function getJob(jobId: string) {
  if (!/^[a-f0-9]{24}$/i.test(jobId)) return null;
  return JobListing.findById(jobId).lean();
}

export async function getSourceStatuses(source = '', cached = false): Promise<SourceStatus[]> {
  const names = SOURCE_NAMES.filter((name) => !source || name === source);
  const states = await JobSourceState.find({ source: { $in: names } }).lean();
  const bySource = new Map(states.map((s) => [s.source, s]));
  const out: SourceStatus[] = [];
  for (const name of SOURCE_NAMES) {
    if (source && name !== source) continue;
    const state = bySource.get(name);
    if (!state) {
      out.push({ source: name, status: 'unknown', result_count: 0, checked_at: '', warning: '' });
      continue;
    }
    const successful = ['available', 'partial'].includes(state.status) && Boolean(state.last_success_at);
    const status = cached && successful ? 'cached' : state.status;
    const checked = successful ? (state.last_success_at || state.last_attempt_at) : (state.last_attempt_at || state.last_success_at);
    out.push({
      source: name,
      status: ['available', 'partial', 'unavailable', 'cached'].includes(status) ? status : 'unknown',
      result_count: state.result_count || 0,
      checked_at: checked ? new Date(checked).toISOString() : '',
      warning: state.warning || '',
    });
  }
  return out;
}

export async function jobSuggestions(prefix: string, limit = 8): Promise<string[]> {
  const terms = prefix.trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
  const match: Record<string, unknown> = { is_expired: false };
  if (terms.length) {
    match.$and = terms.map((term) => ({ title: { $regex: escapeRegex(term), $options: 'i' } }));
  }
  const rows = await JobListing.aggregate([
    { $match: match },
    { $group: { _id: { $toLower: '$title' }, title: { $first: '$title' }, last_seen_at: { $max: '$last_seen_at' } } },
    { $sort: { last_seen_at: -1, title: 1 } },
    { $limit: limit },
  ]);
  return rows.map((row) => String(row.title || '')).filter(Boolean);
}
