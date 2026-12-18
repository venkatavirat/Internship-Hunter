import { Router } from 'express';
import { z } from 'zod';
import { attachUser, requireAuth, schedulerAccess } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { AutomationSettings } from '../models/index.js';
import {
  approveQueueItem, buildStatus, dismissQueueItem, getOrCreateSettings, logEvent,
  runDiscoveryAndAutomation, runScheduledDiscoveryForAllUsers, serializeSettings, summarizeScheduledRuns,
} from '../services/automationService.js';
import { triggerScheduledDiscoveryJob } from '../queues/index.js';
import { ApiError } from '../utils/errors.js';

export const automationRouter = Router();

const settingsSchema = z.object({
  enabled: z.boolean().default(false),
  paused: z.boolean().default(false),
  emergency_stop: z.boolean().default(false),
  daily_limit: z.number().int().min(1).max(50).default(5),
  min_match_score: z.number().int().min(0).max(100).default(70),
  allowed_locations: z.string().max(2000).default(''),
  allowed_roles: z.string().max(2000).default(''),
  excluded_companies: z.string().max(2000).default(''),
  mode: z.enum(['mock', 'manual_review_only']).default('manual_review_only'),
  default_query: z.string().max(120).default('software engineering intern'),
  schedule_frequency: z.enum(['manual', 'every_6h', 'every_12h', 'daily', 'weekly']).default('daily'),
  schedule_timezone: z.string().max(64).default('UTC'),
  email_sync_enabled: z.boolean().default(false),
  email_sync_frequency: z.enum(['manual', 'every_6h', 'every_12h', 'daily', 'weekly']).default('every_6h'),
});
const runSchema = z.object({
  query: z.string().max(100).default(''),
  limit: z.number().int().min(1).max(20).default(10),
});
const actionSchema = z.object({
  target_status: z.enum(['interested', 'applied', 'preparing']).default('interested'),
  notes: z.string().max(1000).default(''),
});

automationRouter.get('/automation/status', requireAuth, async (req, res, next) => {
  try { res.json(await buildStatus(String(req.user!._id))); } catch (error) { next(error); }
});

automationRouter.put('/automation/settings', requireAuth, validateBody(settingsSchema), async (req, res, next) => {
  try {
    let timezone: string;
    try {
      timezone = req.body.schedule_timezone?.trim() || 'UTC';
      new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date());
    } catch { throw new ApiError(422, `Unknown timezone: ${req.body.schedule_timezone}`); }
    const data = { ...req.body, schedule_timezone: timezone, default_query: (req.body.default_query || '').trim() || 'software engineering intern' };
    const settings = await getOrCreateSettings(String(req.user!._id));
    Object.assign(settings, data);
    await settings.save();
    await logEvent({ userId: String(req.user!._id), runId: null, level: 'info', event: 'settings_updated', message: 'Automation settings updated.' });
    res.json(serializeSettings(settings.toObject()));
  } catch (error) { next(error); }
});

automationRouter.post('/automation/run', attachUser, validateBody(runSchema), async (req, res, next) => {
  try {
    const access = schedulerAccess(req);
    if (access.scheduled) {
      const runs = await runScheduledDiscoveryForAllUsers({ query: req.body.query, limit: req.body.limit });
      const summary = summarizeScheduledRuns(runs);
      const status = runs.length === 1 && runs[0].user_id ? await buildStatus(runs[0].user_id) : await buildStatus(null);
      return res.json({ run: summary, status, runs });
    }
    const userId = String(access.user!._id);
    const run = await runDiscoveryAndAutomation({ userId, query: req.body.query, limit: req.body.limit, kind: 'manual' });
    return res.json({ run, status: await buildStatus(userId), runs: [run] });
  } catch (error) { next(error); }
});

async function control(req: any, action: 'pause' | 'resume' | 'stop') {
  const userId = String(req.user!._id);
  const settings = await getOrCreateSettings(userId);
  if (action === 'stop') { settings.enabled = false; settings.paused = true; settings.emergency_stop = true; }
  else if (action === 'pause') settings.paused = true;
  else { settings.paused = false; settings.emergency_stop = false; }
  await settings.save();
  const labels = { pause: ['info', 'paused', 'Automation paused.'], resume: ['info', 'resumed', 'Automation resumed.'], stop: ['warning', 'emergency_stop', 'Emergency stop activated.'] } as const;
  await logEvent({ userId, runId: null, level: labels[action][0], event: labels[action][1], message: labels[action][2] });
  return settings.toObject();
}

automationRouter.post('/automation/pause', requireAuth, async (req, res, next) => {
  try { res.json(serializeSettings(await control(req, 'pause'))); } catch (error) { next(error); }
});
automationRouter.post('/automation/resume', requireAuth, async (req, res, next) => {
  try { res.json(serializeSettings(await control(req, 'resume'))); } catch (error) { next(error); }
});
automationRouter.post('/automation/stop', requireAuth, async (req, res, next) => {
  try { res.json(serializeSettings(await control(req, 'stop'))); } catch (error) { next(error); }
});

automationRouter.post('/automation/queue/:itemId/approve', requireAuth, async (req, res, next) => {
  try {
    const parsed = actionSchema.safeParse(req.body || {});
    if (!parsed.success) throw new ApiError(422, 'Invalid approval payload.');
    const item = await approveQueueItem(String(req.user!._id), req.params.itemId, parsed.data.target_status, parsed.data.notes);
    if (!item) throw new ApiError(404, 'Queue item not found');
    res.json(item);
  } catch (error) { next(error); }
});

automationRouter.post('/automation/queue/:itemId/dismiss', requireAuth, async (req, res, next) => {
  try {
    const item = await dismissQueueItem(String(req.user!._id), req.params.itemId);
    if (!item) throw new ApiError(404, 'Queue item not found');
    res.json(item);
  } catch (error) { next(error); }
});

// Enqueue a durable background discovery job (requires Redis/BullMQ worker).
automationRouter.post('/automation/jobs', requireAuth, validateBody(runSchema), async (req, res, next) => {
  try {
    const job = await triggerScheduledDiscoveryJob({ userId: String(req.user!._id), query: req.body.query, limit: req.body.limit });
    if (!job) throw new ApiError(503, 'Background queue is not available because REDIS_URL is not configured.');
    res.status(202).json({ queued: true, job_id: job.id });
  } catch (error) { next(error); }
});

// Avoid unused import warning for AutomationSettings type usage while keeping model registered.
void AutomationSettings;
