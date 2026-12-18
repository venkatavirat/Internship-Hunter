import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config/env.js';
import { attachUser, requireAuth, schedulerAccess } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { EmailAccount, EmailMessage } from '../models/index.js';
import {
  EmailIntegrationError, buildEmailOverview, completeOauthCallback, createConnectUrl, disconnectAccount,
  frontendRedirectUrl, providerInfo, resolveMessageAction, serializeAccount, serializeMessage,
  serializeSyncRun, syncAccount, syncDueAccounts, updateSyncSettings,
} from '../services/emailService.js';
import { encryptionConfigured } from '../services/tokenCrypto.js';
import { ApiError } from '../utils/errors.js';

export const emailsRouter = Router();

const actionSchema = z.object({
  action: z.enum(['accept', 'dismiss', 'reassign', 'correct']),
  application_id: z.string().nullable().optional(),
  apply_status: z.boolean().default(true),
  override_classification: z.string().max(80).nullable().optional(),
  override_status: z.enum(['interested', 'preparing', 'saved', 'applied', 'application_received', 'assessment', 'interview', 'shortlisted', 'offer', 'rejected', 'withdrawn', 'no_response']).nullable().optional(),
  note: z.string().max(1000).default(''),
});
const settingsSchema = z.object({
  enabled: z.boolean().default(false),
  frequency: z.enum(['manual', 'every_6h', 'every_12h', 'daily', 'weekly']).default('every_6h'),
});

emailsRouter.get('/emails/overview', requireAuth, async (req, res, next) => {
  try { res.json(await buildEmailOverview(String(req.user!._id))); } catch (error) { next(error); }
});

emailsRouter.get('/emails/accounts', requireAuth, async (req, res, next) => {
  try {
    const rows = await EmailAccount.find({ user_id: req.user!._id }).sort({ connected_at: -1 }).lean();
    res.json(rows.map(serializeAccount));
  } catch (error) { next(error); }
});

emailsRouter.get('/emails/status', requireAuth, async (_req, res, next) => {
  try {
    res.json({
      providers: providerInfo(), token_encryption_configured: encryptionConfigured(),
      max_messages_per_sync: config.email.syncMaxMessages,
      scheduler_note: 'Scheduled sync runs through BullMQ workers/Redis or the external scheduler endpoint /api/emails/sync-scheduled with X-Automation-Secret.',
    });
  } catch (error) { next(error); }
});

emailsRouter.post('/emails/connect/:provider', requireAuth, async (req, res, next) => {
  try {
    res.json(await createConnectUrl(String(req.user!._id), req.params.provider, { protocol: req.protocol, get: (name) => req.get(name) }));
  } catch (error) {
    if (error instanceof EmailIntegrationError || (error instanceof Error && error.message.includes('encryption'))) return next(new ApiError(400, error.message));
    next(error);
  }
});

emailsRouter.get('/emails/oauth/:provider/callback', async (req, res, next) => {
  try {
    const state = String(req.query.state || '');
    const code = String(req.query.code || '');
    const error = String(req.query.error || '');
    let target: string;
    try {
      await completeOauthCallback(req.params.provider, state, code, error);
      target = frontendRedirectUrl(true);
    } catch (err) {
      target = frontendRedirectUrl(false, err instanceof EmailIntegrationError ? err.message : 'Could not connect the email account.');
    }
    res.redirect(302, target);
  } catch (error) { next(error); }
});

emailsRouter.post('/emails/accounts/:accountId/sync', requireAuth, async (req, res, next) => {
  try {
    if (!/^[a-f0-9]{24}$/i.test(req.params.accountId)) throw new ApiError(404, 'Connected email account not found.');
    const account = await EmailAccount.findOne({ _id: req.params.accountId, user_id: req.user!._id });
    if (!account) throw new ApiError(404, 'Connected email account not found.');
    const run = await syncAccount(account, 'manual');
    const fresh = await EmailAccount.findById(account._id).lean();
    const reviewCount = await EmailMessage.countDocuments({ user_id: req.user!._id, status: 'needs_review' });
    res.json({ run: serializeSyncRun(run), account: fresh ? serializeAccount(fresh) : null, needs_review_count: reviewCount });
  } catch (error) { next(error); }
});

emailsRouter.delete('/emails/accounts/:accountId', requireAuth, async (req, res, next) => {
  try {
    if (!/^[a-f0-9]{24}$/i.test(req.params.accountId)) throw new ApiError(404, 'Connected email account not found.');
    const account = await EmailAccount.findOne({ _id: req.params.accountId, user_id: req.user!._id });
    if (!account) throw new ApiError(404, 'Connected email account not found.');
    const updated = await disconnectAccount(account);
    res.json(serializeAccount(updated as Record<string, any>));
  } catch (error) { next(error); }
});

emailsRouter.get('/emails/messages', requireAuth, async (req, res, next) => {
  try {
    const query = req.query as Record<string, string | undefined>;
    const limit = Math.max(1, Math.min(200, Number(query.limit) || 100));
    const filter: Record<string, unknown> = { user_id: req.user!._id };
    if (query.status) filter.status = query.status;
    if (query.classification) filter.classification = query.classification;
    const rows = await EmailMessage.find(filter).sort({ received_at: -1, _id: -1 }).limit(limit).lean();
    res.json(rows.map(serializeMessage));
  } catch (error) { next(error); }
});

emailsRouter.post('/emails/messages/:messageId/action', requireAuth, validateBody(actionSchema), async (req, res, next) => {
  try {
    const payload = req.body as z.infer<typeof actionSchema>;
    const result = await resolveMessageAction({
      userId: String(req.user!._id), messageId: req.params.messageId, action: payload.action,
      applicationId: payload.application_id, applyStatus: payload.apply_status,
      overrideClassification: payload.override_classification || undefined,
      overrideStatus: payload.override_status || undefined, note: payload.note,
    });
    if (!result) throw new ApiError(404, 'Email message not found.');
    res.json(serializeMessage(result));
  } catch (error) {
    if (error instanceof EmailIntegrationError) return next(new ApiError(422, error.message));
    next(error);
  }
});

emailsRouter.put('/emails/settings', requireAuth, validateBody(settingsSchema), async (req, res, next) => {
  try {
    const settings = await updateSyncSettings(String(req.user!._id), req.body.enabled, req.body.frequency);
    res.json({ email_sync_enabled: Boolean(settings.email_sync_enabled), email_sync_frequency: settings.email_sync_frequency || 'every_6h' });
  } catch (error) { next(error); }
});

emailsRouter.post('/emails/sync', requireAuth, async (req, res, next) => {
  try {
    const userId = String(req.user!._id);
    const rows = await EmailAccount.find({ user_id: userId, status: { $in: ['connected', 'error'] } }).sort({ connected_at: 1 });
    const results = [];
    for (const account of rows) {
      if (account.status !== 'connected') { account.status = 'connected'; await account.save(); }
      const run = await syncAccount(account, 'manual');
      const fresh = await EmailAccount.findById(account._id).lean();
      const reviewCount = await EmailMessage.countDocuments({ user_id: userId, status: 'needs_review' });
      results.push({ run: serializeSyncRun(run), account: fresh ? serializeAccount(fresh) : null, needs_review_count: reviewCount });
    }
    res.json({ results, overview: await buildEmailOverview(userId) });
  } catch (error) { next(error); }
});

emailsRouter.post('/emails/sync-scheduled', attachUser, async (req, res, next) => {
  try {
    const access = schedulerAccess(req);
    const runs = await syncDueAccounts(access.user ? String(access.user._id) : undefined);
    res.json({ kind: access.scheduled ? 'scheduled' : 'manual', runs: runs.map(serializeSyncRun), count: runs.length });
  } catch (error) { next(error); }
});
