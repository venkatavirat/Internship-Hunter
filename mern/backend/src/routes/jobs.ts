import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { validateBody, validateQuery } from '../middleware/validate.js';
import { SavedSearch } from '../models/index.js';
import {
  discoverAndStoreJobs, getJob, getSourceStatuses, jobDedupeKey, jobSuggestions, queryJobs, serializeJob,
} from '../services/jobService.js';
import { matchJob, matchJobs } from '../services/matchService.js';
import { ApiError } from '../utils/errors.js';

export const jobsRouter = Router();

const queryBool = (fallback: boolean) => z.preprocess((value) => {
  if (value === undefined || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}, z.boolean());

const searchSchema = z.object({
  q: z.string().max(100).default(''),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  page: z.coerce.number().int().min(1).max(100).default(1),
  source: z.string().regex(/^(remotive|arbeitnow|jobicy)?$/).default(''),
  location: z.string().max(100).default(''),
  country: z.string().max(100).default(''),
  skills: z.string().max(500).default(''),
  work_mode: z.string().max(20).default(''),
  category: z.string().max(100).default(''),
  sort: z.enum(['relevance', 'recent', 'company', 'title']).default('relevance'),
  include_expired: queryBool(false),
  discover: queryBool(true),
});
const suggestionsSchema = z.object({
  q: z.string().min(1).max(80),
  limit: z.coerce.number().int().min(1).max(12).default(8),
});
const matchSchema = z.object({
  force_refresh: z.boolean().default(false),
  use_ai: z.boolean().default(true),
});
const matchQuerySchema = z.object({
  force_refresh: queryBool(false),
  use_ai: queryBool(true),
});
const batchSchema = z.object({
  job_ids: z.array(z.string()).max(100),
  force_refresh: z.boolean().default(false),
  use_ai: z.boolean().default(true),
});
const savedSearchSchema = z.object({
  name: z.string().trim().min(1).max(200),
  query: z.string().max(100).default(''),
  filters: z.record(z.unknown()).default({}),
});

function serializeSaved(row: Record<string, any>) {
  return {
    id: String(row._id), name: row.name || '', query: row.query || '',
    filters: row.filters && typeof row.filters === 'object' ? row.filters : {},
    created_at: row.created_at, updated_at: row.updated_at,
  };
}

jobsRouter.get('/jobs/search', validateQuery(searchSchema), async (req, res, next) => {
  try {
    const params = (req as any).validatedQuery as z.infer<typeof searchSchema>;
    let warnings: string[] = [];
    let sourceStatuses: unknown[] = [];
    let freshKeys = new Set<string>();
    if (params.discover) {
      try {
        const result = await discoverAndStoreJobs({ query: params.q, limit: params.limit, location: params.location, country: params.country, source: params.source });
        warnings = result.warnings;
        sourceStatuses = result.statuses;
        freshKeys = result.freshKeys;
      } catch (error) {
        warnings = [`Live job source refresh failed (${error instanceof Error ? error.name : 'Error'}); showing saved listings where available.`];
        sourceStatuses = (await getSourceStatuses(params.source)).map((s) => ({ ...s, status: 'unavailable', warning: s.warning || warnings[0] }));
      }
    } else {
      sourceStatuses = await getSourceStatuses(params.source, true);
    }
    let results; let total;
    try {
      const queried = await queryJobs({
        q: params.q, source: params.source, location: params.location, country: params.country,
        skills: params.skills, work_mode: params.work_mode, category: params.category,
        sort: params.sort, include_expired: params.include_expired,
        limit: params.limit, offset: (params.page - 1) * params.limit,
      });
      results = queried.rows; total = queried.total;
    } catch (error) {
      throw new ApiError(503, 'Job discovery storage is temporarily unavailable; please retry.');
    }
    const serialized = results.map((row: any) => {
      const freshness = row.is_expired ? 'expired' : freshKeys.has(jobDedupeKey(row.source, row.title, row.company, row.url)) ? 'freshly_fetched' : 'previously_stored';
      return serializeJob(row, freshness);
    });
    if (params.discover && total === 0 && !warnings.length) warnings.push('No matching listings were found in the selected public sources or saved results.');
    res.json({
      query: params.q, count: serialized.length, results: serialized, warnings, total,
      page: params.page, limit: params.limit, page_size: params.limit,
      filters_applied: {
        source: params.source, location: params.location, country: params.country, skills: params.skills,
        work_mode: params.work_mode, category: params.category, sort: params.sort, include_expired: params.include_expired,
      },
      source_statuses: sourceStatuses,
    });
  } catch (error) { next(error); }
});

jobsRouter.get('/jobs/suggestions', validateQuery(suggestionsSchema), async (req, res, next) => {
  try {
    const params = (req as any).validatedQuery as z.infer<typeof suggestionsSchema>;
    res.json(await jobSuggestions(params.q, params.limit));
  } catch (error) { next(error); }
});

jobsRouter.post('/jobs/match/batch', requireAuth, validateBody(batchSchema), async (req, res, next) => {
  try {
    res.json(await matchJobs({ userId: String(req.user!._id), jobIds: req.body.job_ids, forceRefresh: req.body.force_refresh, useAi: req.body.use_ai }));
  } catch (error) {
    if (error instanceof Error && error.message.includes('Too many')) return next(new ApiError(409, error.message));
    next(error);
  }
});

jobsRouter.get('/jobs/:jobId', async (req, res, next) => {
  try {
    const job = await getJob(req.params.jobId);
    if (!job) throw new ApiError(404, 'Job not found');
    res.json(serializeJob(job));
  } catch (error) { next(error); }
});

jobsRouter.post('/jobs/:jobId/match', requireAuth, validateBody(matchSchema), async (req, res, next) => {
  try {
    res.json(await matchJob({ userId: String(req.user!._id), jobId: req.params.jobId, forceRefresh: req.body.force_refresh, useAi: req.body.use_ai }));
  } catch (error) {
    if (error instanceof Error && error.message === 'JOB_NOT_FOUND') return next(new ApiError(404, 'Job not found'));
    next(error);
  }
});

jobsRouter.get('/jobs/:jobId/match', requireAuth, validateQuery(matchQuerySchema), async (req, res, next) => {
  try {
    const params = (req as any).validatedQuery as z.infer<typeof matchQuerySchema>;
    res.json(await matchJob({ userId: String(req.user!._id), jobId: req.params.jobId, forceRefresh: params.force_refresh, useAi: params.use_ai }));
  } catch (error) {
    if (error instanceof Error && error.message === 'JOB_NOT_FOUND') return next(new ApiError(404, 'Job not found'));
    next(error);
  }
});

jobsRouter.get('/saved-searches', requireAuth, async (req, res, next) => {
  try {
    const rows = await SavedSearch.find({ user_id: req.user!._id }).sort({ updated_at: -1, _id: -1 }).lean();
    res.json(rows.map(serializeSaved));
  } catch (error) { next(error); }
});

jobsRouter.post('/saved-searches', requireAuth, validateBody(savedSearchSchema), async (req, res, next) => {
  try {
    const created = await SavedSearch.create({ user_id: req.user!._id, name: req.body.name, query: req.body.query, filters: req.body.filters });
    res.json(serializeSaved(created.toObject()));
  } catch (error) { next(error); }
});

jobsRouter.put('/saved-searches/:searchId', requireAuth, validateBody(savedSearchSchema), async (req, res, next) => {
  try {
    if (!/^[a-f0-9]{24}$/i.test(req.params.searchId)) throw new ApiError(404, 'Saved search not found');
    const updated = await SavedSearch.findOneAndUpdate(
      { _id: req.params.searchId, user_id: req.user!._id },
      { $set: { name: req.body.name, query: req.body.query, filters: req.body.filters } },
      { new: true },
    ).lean();
    if (!updated) throw new ApiError(404, 'Saved search not found');
    res.json(serializeSaved(updated));
  } catch (error) { next(error); }
});

jobsRouter.delete('/saved-searches/:searchId', requireAuth, async (req, res, next) => {
  try {
    if (!/^[a-f0-9]{24}$/i.test(req.params.searchId)) throw new ApiError(404, 'Saved search not found');
    const deleted = await SavedSearch.findOneAndDelete({ _id: req.params.searchId, user_id: req.user!._id }).lean();
    if (!deleted) throw new ApiError(404, 'Saved search not found');
    res.json({ ok: true });
  } catch (error) { next(error); }
});
