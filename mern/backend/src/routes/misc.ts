import { Router } from 'express';
import { config } from '../config/env.js';
import { dbReady } from '../db/connect.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { getAiStatus } from '../services/ai/service.js';
import { serializeUser } from '../utils/serialize.js';

export const healthRouter = Router();
export const adminRouter = Router();
export const aiRouter = Router();
export const profileRouter = Router();

const MODE_LABELS: Record<string, string> = {
  gemini: 'gemini_direct', openrouter: 'openrouter_free', ollama: 'ollama_local', litellm: 'litellm_proxy',
};

healthRouter.get('/health', async (_req, res) => {
  let ai: Record<string, unknown> = { providers: {}, primary_provider: 'none' };
  try { ai = await getAiStatus(); } catch { /* health must not fail if optional tables are unavailable */ }
  const providers = (ai.providers || {}) as Record<string, { available?: boolean; configured?: boolean }>;
  const available = Object.keys(providers).filter((name) => providers[name].available);
  const configured = Object.keys(providers).filter((name) => providers[name].configured);
  let primary = String(ai.primary_provider || '');
  if (primary === 'none') primary = '';
  if (!primary && available.length) primary = available[0];
  if (!primary && configured.length) primary = configured[0];
  let ai_mode = 'none'; let ai_status = 'none'; let ai_verified = false;
  if (available.length) { ai_mode = MODE_LABELS[primary] || `${primary}_verified`; ai_status = 'verified'; ai_verified = true; }
  else if (configured.length) { ai_mode = `${primary}_unverified`; ai_status = 'unverified'; }
  res.json({
    status: 'ok', app: config.appName, env: config.nodeEnv,
    ai_configured: configured.length > 0, ai_mode, ai_provider_mode: 'auto',
    litellm_enabled: config.ai.litellmEnabled, ai_status, ai_verified,
    primary_provider: primary || 'none', database_connected: dbReady(), architecture: 'mern',
  });
});

adminRouter.get('/admin/session', requireAdmin, (req, res) => {
  res.json({ user: serializeUser(req.user!) });
});

aiRouter.get('/ai/status', requireAuth, async (_req, res, next) => {
  try { res.json(await getAiStatus()); } catch (error) { next(error); }
});

const PROFILE_FIELDS = ['name', 'email', 'location', 'education', 'skills', 'interests', 'resume_text', 'phone', 'links', 'projects', 'experience', 'certifications'] as const;

profileRouter.get('/profile', requireAuth, async (req, res, next) => {
  try {
    const userId = req.user!._id;
    let profile = await (await import('../models/index.js')).Profile.findOne({ user_id: userId }).lean();
    if (!profile) {
      const created = await (await import('../models/index.js')).Profile.create({ user_id: userId, email: req.user!.role === 'user' ? req.user!.email : '' });
      profile = created.toObject();
    }
    const raw = profile as Record<string, any>;
    res.json({
      id: String(raw._id), ...Object.fromEntries(PROFILE_FIELDS.map((field) => [field, raw[field] || ''])),
      updated_at: raw.updated_at || raw.created_at,
    });
  } catch (error) { next(error); }
});

profileRouter.put('/profile', requireAuth, async (req, res, next) => {
  try {
    const limits: Record<string, number> = {
      name: 200, email: 200, location: 200, education: 4000, skills: 4000, interests: 4000,
      resume_text: 50000, phone: 100, links: 2000, projects: 8000, experience: 8000, certifications: 4000,
    };
    const update: Record<string, string> = {};
    for (const field of PROFILE_FIELDS) {
      const value = req.body?.[field] ?? '';
      if (typeof value !== 'string') return res.status(422).json({ detail: [{ msg: 'Must be a string', loc: [field] }] });
      if (value.length > limits[field]) return res.status(422).json({ detail: [{ msg: `Must be at most ${limits[field]} characters`, loc: [field] }] });
      update[field] = value;
    }
    const { Profile } = await import('../models/index.js');
    const saved = await Profile.findOneAndUpdate(
      { user_id: req.user!._id },
      { $set: update, $setOnInsert: { user_id: req.user!._id } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).lean();
    const raw = saved as Record<string, any>;
    res.json({
      id: String(raw._id), ...Object.fromEntries(PROFILE_FIELDS.map((field) => [field, raw[field] || ''])),
      updated_at: raw.updated_at || raw.created_at,
    });
  } catch (error) { next(error); }
});
