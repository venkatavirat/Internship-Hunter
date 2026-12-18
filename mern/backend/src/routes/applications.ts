import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { Application, ApplicationEvent, EmailMessage } from '../models/index.js';
import {
  INACTIVE_STATUSES, INTERESTED_STATUSES, addApplicationEvent, computeApplicationStats,
  serializeApplication, serializeEvent,
} from '../services/applicationService.js';
import { MAX_CSV_ROWS, validateCsvRows } from '../services/csvService.js';
import { serializeMessage } from '../services/emailService.js';
import { normalizeUrl } from '../services/jobSources.js';
import { emitToUser } from '../services/realtime.js';
import { ApiError } from '../utils/errors.js';

export const applicationsRouter = Router();
const csvUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1_000_000 } });

const STATUSES = ['interested', 'preparing', 'saved', 'queued', 'manual_review', 'applied', 'application_received', 'assessment', 'interview', 'shortlisted', 'offer', 'rejected', 'withdrawn', 'no_response', 'failed'] as const;

const optionalDate = z.string().max(32).optional();

const applicationSchema = z.object({
  job_id: z.string().max(200).default(''),
  source: z.string().max(100).default(''),
  title: z.string().min(1).max(300),
  company: z.string().max(300).default(''),
  location: z.string().max(200).default(''),
  url: z.string().max(2000).default(''),
  status: z.enum(STATUSES).default('interested'),
  notes: z.string().max(10000).default(''),
  origin: z.string().max(30).default(''),
  job_description: z.string().max(30000).default(''),
  match_score: z.number().int().min(0).max(100).nullable().optional(),
  applied_date: optionalDate,
  deadline_date: optionalDate,
  follow_up_date: optionalDate,
  employment_type: z.string().max(80).default(''),
  salary_text: z.string().max(300).default(''),
  resume_used: z.string().max(300).default(''),
  cover_letter: z.string().max(20000).default(''),
  recruiter_name: z.string().max(200).default(''),
  recruiter_email: z.string().max(200).default(''),
  next_action: z.string().max(500).default(''),
  interview_date: z.string().max(64).default(''),
  assessment_deadline: z.string().max(64).default(''),
  follow_up_done: z.boolean().default(false),
});

const patchSchema = applicationSchema.partial();

function cleanDate(value?: string | null): string {
  const raw = (value || '').trim();
  if (!raw) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new ApiError(422, 'Dates must use YYYY-MM-DD format.');
  const d = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) throw new ApiError(422, 'Invalid calendar date.');
  return raw;
}

function todayIso(): string { return new Date().toISOString().slice(0, 10); }

function normalizedUrl(value?: string | null): string {
  const raw = (value || '').trim();
  if (!raw) return '';
  return normalizeUrl(raw) || raw;
}

function norm(value?: string | null): string { return String(value || '').trim().toLowerCase().replace(/\s+/g, ' '); }

function recordDate(row: Record<string, any>): Date | null {
  if (row.applied_date) {
    const d = new Date(`${row.applied_date}T00:00:00Z`);
    if (!Number.isNaN(d.getTime())) return d;
  }
  if (row.created_at) {
    const c = new Date(row.created_at);
    if (!Number.isNaN(c.getTime())) return new Date(Date.UTC(c.getUTCFullYear(), c.getUTCMonth(), c.getUTCDate()));
  }
  return null;
}

applicationsRouter.get('/applications/stats', requireAuth, async (req, res, next) => {
  try {
    const [rows, events] = await Promise.all([
      Application.find({ user_id: req.user!._id }).lean(),
      ApplicationEvent.find({ user_id: req.user!._id }).lean(),
    ]);
    res.json(computeApplicationStats(rows, events));
  } catch (error) { next(error); }
});

applicationsRouter.get('/applications', requireAuth, async (req, res, next) => {
  try {
    const query = req.query as Record<string, string | undefined>;
    const sort = query.sort || 'updated_desc';
    if (!['updated_desc', 'created_desc', 'deadline_asc', 'follow_up_asc', 'match_desc', 'company_asc', 'title_asc'].includes(sort)) {
      throw new ApiError(422, 'Invalid sort option.');
    }
    const offset = Math.max(0, Number(query.offset) || 0);
    const limitRaw = query.limit;
    const limit = limitRaw ? Math.max(1, Math.min(500, Number(limitRaw) || 1)) : null;
    const mongoFilter: Record<string, unknown> = { user_id: req.user!._id };
    if (query.status) {
      mongoFilter.status = query.status === 'interested' ? { $in: [...INTERESTED_STATUSES] } : query.status;
    }
    if (query.company?.trim()) mongoFilter.company = new RegExp(`^${escapeRegex(query.company.trim())}$`, 'i');
    if (query.source?.trim()) mongoFilter.source = new RegExp(`^${escapeRegex(query.source.trim())}$`, 'i');
    const needle = (query.q || '').trim();
    if (needle) {
      const regex = new RegExp(escapeRegex(needle), 'i');
      mongoFilter.$or = ['title', 'company', 'location', 'notes', 'source', 'next_action', 'recruiter_name'].map((field) => ({ [field]: regex }));
    }
    let rows = await Application.find(mongoFilter).sort({ updated_at: -1, _id: -1 }).lean();
    const start = query.date_from ? new Date(`${query.date_from.slice(0, 10)}T00:00:00Z`) : null;
    const end = query.date_to ? new Date(`${query.date_to.slice(0, 10)}T00:00:00Z`) : null;
    if (start || end) {
      rows = rows.filter((row) => {
        const rec = recordDate(row);
        if (!rec) return false;
        if (start && !Number.isNaN(start.getTime()) && rec < start) return false;
        if (end && !Number.isNaN(end.getTime()) && rec > end) return false;
        return true;
      });
    }
    const sorters: Record<string, (a: Record<string, any>, b: Record<string, any>) => number> = {
      updated_desc: (a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime() || String(b._id).localeCompare(String(a._id)),
      created_desc: (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime() || String(b._id).localeCompare(String(a._id)),
      match_desc: (a, b) => (b.match_score ?? -1) - (a.match_score ?? -1) || String(b._id).localeCompare(String(a._id)),
      company_asc: (a, b) => String(a.company || '').toLowerCase().localeCompare(String(b.company || '').toLowerCase()) || String(a.title || '').toLowerCase().localeCompare(String(b.title || '').toLowerCase()),
      title_asc: (a, b) => String(a.title || '').toLowerCase().localeCompare(String(b.title || '').toLowerCase()) || String(a.company || '').toLowerCase().localeCompare(String(b.company || '').toLowerCase()),
      deadline_asc: (a, b) => (a.deadline_date ? 0 : 1) - (b.deadline_date ? 0 : 1) || String(a.deadline_date || '9999-99-99').localeCompare(String(b.deadline_date || '9999-99-99')),
      follow_up_asc: (a, b) => (a.follow_up_date ? 0 : 1) - (b.follow_up_date ? 0 : 1) || String(a.follow_up_date || '9999-99-99').localeCompare(String(b.follow_up_date || '9999-99-99')),
    };
    rows.sort(sorters[sort]);
    if (offset) rows = rows.slice(offset);
    if (limit !== null) rows = rows.slice(0, limit);
    res.json(rows.map((row) => serializeApplication(row)));
  } catch (error) { next(error); }
});

function escapeRegex(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

async function historyFor(appId: unknown, userId: unknown, app: Record<string, any>) {
  const events = await ApplicationEvent.find({ application_id: appId, user_id: userId }).sort({ occurred_at: 1, _id: 1 }).lean();
  if (!events.length) {
    return [{
      id: '0', application_id: String(app._id), event_type: 'created', previous_status: '',
      new_status: app.status, source: app.origin || 'manual', email_message_id: null,
      note: 'Application record created.', occurred_at: app.created_at, created_at: app.created_at,
    }];
  }
  return events.map(serializeEvent);
}

applicationsRouter.get('/applications/:appId/history', requireAuth, async (req, res, next) => {
  try {
    if (!/^[a-f0-9]{24}$/i.test(req.params.appId)) throw new ApiError(404, 'Application not found');
    const app = await Application.findOne({ _id: req.params.appId, user_id: req.user!._id }).lean();
    if (!app) throw new ApiError(404, 'Application not found');
    res.json(await historyFor(app._id, req.user!._id, app));
  } catch (error) { next(error); }
});

applicationsRouter.get('/applications/:appId', requireAuth, async (req, res, next) => {
  try {
    if (!/^[a-f0-9]{24}$/i.test(req.params.appId)) throw new ApiError(404, 'Application not found');
    const app = await Application.findOne({ _id: req.params.appId, user_id: req.user!._id }).lean();
    if (!app) throw new ApiError(404, 'Application not found');
    const [history, linked] = await Promise.all([
      historyFor(app._id, req.user!._id, app),
      EmailMessage.find({ application_id: app._id, user_id: req.user!._id }).sort({ received_at: -1, _id: -1 }).lean(),
    ]);
    res.json({
      ...serializeApplication(app),
      history,
      linked_emails: linked.map((m) => ({
        id: String(m._id), subject: m.subject, sender: m.sender, received_at: m.received_at,
        classification: m.classification, confidence_band: m.confidence_band,
        status: m.status, platform: m.platform,
      })),
    });
  } catch (error) { next(error); }
});

applicationsRouter.post('/applications', requireAuth, validateBody(applicationSchema), async (req, res, next) => {
  try {
    const payload = req.body as z.infer<typeof applicationSchema>;
    const userId = req.user!._id;
    const normUrl = normalizedUrl(payload.url);
    let appliedDate = cleanDate(payload.applied_date);
    const deadlineDate = cleanDate(payload.deadline_date);
    const followUpDate = cleanDate(payload.follow_up_date);
    if (payload.status === 'applied' && !appliedDate) appliedDate = todayIso();

    let existing: any = null;
    if (normUrl) {
      const candidates = await Application.find({ user_id: userId, url: { $ne: '' } }).sort({ updated_at: -1 }).lean();
      existing = candidates.find((cand) => normalizedUrl(cand.url) === normUrl) || null;
    } else if (payload.company.trim()) {
      const candidates = await Application.find({ user_id: userId, url: '' }).sort({ updated_at: -1 }).lean();
      existing = candidates.find((cand) => norm(cand.title) === norm(payload.title) && norm(cand.company) === norm(payload.company)) || null;
    }
    if (existing) {
      const update: Record<string, unknown> = {};
      for (const [field, incoming] of Object.entries({
        company: payload.company.trim(), location: payload.location.trim(), source: payload.source.trim(),
        job_id: payload.job_id.trim(), job_description: payload.job_description,
        employment_type: payload.employment_type.trim(), salary_text: payload.salary_text.trim(),
        resume_used: payload.resume_used.trim(), cover_letter: payload.cover_letter,
        recruiter_name: payload.recruiter_name.trim(), recruiter_email: payload.recruiter_email.trim(),
        next_action: payload.next_action.trim(), interview_date: payload.interview_date.trim(),
        assessment_deadline: payload.assessment_deadline.trim(),
      })) {
        if (incoming && !String(existing[field] || '').trim()) update[field] = incoming;
      }
      if (existing.match_score == null && payload.match_score != null) update.match_score = payload.match_score;
      if (!String(existing.notes || '').trim() && payload.notes.trim()) update.notes = payload.notes;
      if (!String(existing.deadline_date || '').trim() && deadlineDate) update.deadline_date = deadlineDate;
      if (!String(existing.follow_up_date || '').trim() && followUpDate) update.follow_up_date = followUpDate;
      let saved = existing;
      if (Object.keys(update).length) {
        saved = await Application.findOneAndUpdate({ _id: existing._id, user_id: userId }, { $set: update }, { new: true }).lean();
      }
      return res.json(serializeApplication(saved, { duplicate_existing: true }));
    }

    const whateverOrigin = (payload.origin || '').trim().toLowerCase();
    let origin = 'manual';
    if (['manual', 'discovery', 'automation', 'email', 'csv'].includes(whateverOrigin)) origin = whateverOrigin;
    else if (payload.job_id.trim() || ['remotive', 'arbeitnow', 'jobicy', 'analysis'].includes(payload.source.trim().toLowerCase())) origin = 'discovery';

    const created = await Application.create({
      user_id: userId, job_id: payload.job_id.trim(), source: payload.source.trim(), title: payload.title.trim(),
      company: payload.company.trim(), location: payload.location.trim(), url: normUrl, status: payload.status,
      notes: payload.notes, origin, job_description: payload.job_description,
      match_score: payload.match_score ?? null, applied_date: appliedDate,
      deadline_date: deadlineDate, follow_up_date: followUpDate,
      employment_type: payload.employment_type.trim(), salary_text: payload.salary_text.trim(),
      resume_used: payload.resume_used.trim(), cover_letter: payload.cover_letter,
      recruiter_name: payload.recruiter_name.trim(), recruiter_email: payload.recruiter_email.trim(),
      next_action: payload.next_action.trim(), interview_date: payload.interview_date.trim(),
      assessment_deadline: payload.assessment_deadline.trim(), follow_up_done: payload.follow_up_done,
    });
    await addApplicationEvent({ userId, applicationId: created._id, eventType: 'created', previousStatus: '', newStatus: created.status, source: origin, note: 'Application added to tracker.' });
    emitToUser(String(userId), 'application:created', { application_id: String(created._id), status: created.status });
    res.json(serializeApplication(created.toObject()));
  } catch (error) { next(error); }
});

applicationsRouter.patch('/applications/:appId', requireAuth, validateBody(patchSchema), async (req, res, next) => {
  try {
    if (!/^[a-f0-9]{24}$/i.test(req.params.appId)) throw new ApiError(404, 'Application not found');
    const userId = req.user!._id;
    const app = await Application.findOne({ _id: req.params.appId, user_id: userId }).lean();
    if (!app) throw new ApiError(404, 'Application not found');
    const payload = req.body as z.infer<typeof patchSchema>;
    const update: Record<string, unknown> = {};
    const stringFields = ['job_id', 'source', 'title', 'company', 'location', 'notes', 'origin', 'job_description', 'employment_type', 'salary_text', 'resume_used', 'cover_letter', 'recruiter_name', 'recruiter_email', 'next_action', 'interview_date', 'assessment_deadline'] as const;
    for (const field of stringFields) {
      if (payload[field] !== undefined) update[field] = String(payload[field] ?? '').trim();
    }
    if (payload.url !== undefined) {
      const normUrl = normalizedUrl(payload.url);
      if (normUrl) {
        const others = await Application.find({ user_id: userId, _id: { $ne: app._id }, url: { $ne: '' } }).lean();
        if (others.some((other) => normalizedUrl(other.url) === normUrl)) throw new ApiError(409, 'Another tracked application already uses this URL.');
      }
      update.url = normUrl;
    }
    if (payload.applied_date !== undefined) update.applied_date = cleanDate(payload.applied_date);
    if (payload.deadline_date !== undefined) update.deadline_date = cleanDate(payload.deadline_date);
    if (payload.follow_up_date !== undefined) update.follow_up_date = cleanDate(payload.follow_up_date);
    if (payload.follow_up_done !== undefined) update.follow_up_done = payload.follow_up_done;
    if (payload.match_score !== undefined) update.match_score = payload.match_score;
    if (payload.status !== undefined && payload.status !== app.status) {
      update.status = payload.status;
      if (payload.status === 'applied' && !String(update.applied_date ?? app.applied_date ?? '').trim()) update.applied_date = todayIso();
    }
    const updated = await Application.findOneAndUpdate({ _id: app._id, user_id: userId }, { $set: update }, { new: true }).lean();
    if (update.status && update.status !== app.status) {
      await addApplicationEvent({
        userId, applicationId: app._id, eventType: 'status_changed', previousStatus: app.status,
        newStatus: String(update.status), source: 'manual',
        note: payload.notes !== undefined && payload.notes !== app.notes ? 'Updated from application tracker.' : 'Status updated in application tracker.',
      });
    }
    emitToUser(String(userId), 'application:updated', { application_id: String(app._id), status: updated?.status || app.status });
    res.json(serializeApplication(updated as Record<string, any>));
  } catch (error) { next(error); }
});

applicationsRouter.delete('/applications/:appId', requireAuth, async (req, res, next) => {
  try {
    if (!/^[a-f0-9]{24}$/i.test(req.params.appId)) throw new ApiError(404, 'Application not found');
    const userId = req.user!._id;
    const deleted = await Application.findOneAndDelete({ _id: req.params.appId, user_id: userId }).lean();
    if (!deleted) throw new ApiError(404, 'Application not found');
    await Promise.all([
      ApplicationEvent.deleteMany({ application_id: deleted._id, user_id: userId }),
      EmailMessage.updateMany({ application_id: deleted._id, user_id: userId }, { $set: { application_id: null } }),
    ]);
    emitToUser(String(userId), 'application:deleted', { application_id: String(deleted._id) });
    res.json({ ok: true });
  } catch (error) { next(error); }
});

applicationsRouter.post('/applications/import', requireAuth, csvUpload.single('file'), async (req, res, next) => {
  try {
    const file = req.file;
    if (!file) throw new ApiError(400, 'CSV file is required.');
    if (file.size > 1_000_000) throw new ApiError(400, 'CSV file is too large (max 1MB).');
    const dryRun = String(req.query.dry_run ?? 'true').toLowerCase() !== 'false';
    const userId = req.user!._id;
    let text = file.buffer.toString('utf8');
    if (text.includes('\u0000')) throw new ApiError(400, 'Upload a valid UTF-8 CSV file.');
    const existing = await Application.find({ user_id: userId }).select('url title company').lean();
    let validation;
    try { validation = validateCsvRows(text, existing.map((e) => ({ url: e.url || '', title: e.title || '', company: e.company || '' }))); }
    catch (error) { throw new ApiError(400, error instanceof Error ? error.message : 'Invalid CSV'); }
    let importedCount = 0;
    if (!dryRun) {
      const freshExisting = await Application.find({ user_id: userId }).select('url title company').lean();
      const existingUrls = new Set(freshExisting.map((e) => normalizedUrl(e.url)).filter(Boolean));
      const existingTc = new Set(freshExisting.map((e) => `${norm(e.title)}::${norm(e.company)}`).filter((k) => !k.startsWith('::')));
      for (const row of validation.rows) {
        if (row.status !== 'valid' || !row.data) continue;
        const data = row.data as Record<string, any>;
        const url = normalizedUrl(data.url);
        const tc = `${norm(data.title)}::${norm(data.company)}`;
        if ((url && existingUrls.has(url)) || (data.title && data.company && existingTc.has(tc))) {
          row.status = 'duplicate';
          row.message = 'Duplicate of an existing application.';
          continue;
        }
        const created = await Application.create({
          user_id: userId, ...data, url, origin: 'csv',
          status: data.status || 'interested',
          applied_date: data.status === 'applied' && !data.applied_date ? todayIso() : data.applied_date || '',
        });
        await addApplicationEvent({ userId, applicationId: created._id, eventType: 'created', previousStatus: '', newStatus: created.status, source: 'csv', note: 'Imported from CSV.' });
        if (url) existingUrls.add(url);
        if (data.title && data.company) existingTc.add(tc);
        importedCount += 1;
      }
      validation.valid_count = validation.rows.filter((r) => r.status === 'valid').length;
      validation.duplicate_count = validation.rows.filter((r) => r.status === 'duplicate').length;
      emitToUser(String(userId), 'applications:imported', { imported: importedCount });
    }
    res.json({
      dry_run: dryRun, imported_count: importedCount,
      total_rows: validation.total_rows, valid_count: validation.valid_count,
      duplicate_count: validation.duplicate_count, error_count: validation.error_count,
      rows: validation.rows,
    });
  } catch (error) {
    if (error instanceof multer.MulterError) return next(new ApiError(400, error.code === 'LIMIT_FILE_SIZE' ? 'CSV file is too large (max 1MB).' : error.message));
    next(error);
  }
});
