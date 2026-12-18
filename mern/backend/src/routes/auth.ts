import { Router } from 'express';
import { z } from 'zod';
import { config, demoLoginEnabled } from '../config/env.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { clearAttempts, recordAttempt, retryAfter } from '../services/rateLimit.js';
import {
  authenticateUser, clearAuthCookies, createSession, createUser, ensureDemoUser,
  normalizeEmail, revokeSession, setAuthCookies,
} from '../services/authService.js';
import { emitToUser } from '../services/realtime.js';
import { serializeUser } from '../utils/serialize.js';
import { ApiError } from '../utils/errors.js';
import { User } from '../models/index.js';

export const authRouter = Router();

const registerSchema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(8).max(128),
});
const loginSchema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(1).max(128),
});

function clientIp(req: { ip?: string; socket?: { remoteAddress?: string } }): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

authRouter.get('/auth/status', (req, res) => {
  res.json({
    authenticated: Boolean(req.user),
    user: req.user ? serializeUser(req.user) : null,
    demo_available: demoLoginEnabled(),
  });
});

authRouter.post('/auth/demo', async (req, res, next) => {
  try {
    if (!demoLoginEnabled()) throw new ApiError(403, 'Demo login is only available in local development when AUTH_DEMO_ENABLED=true.');
    const user = await ensureDemoUser();
    const { token, csrfToken } = await createSession({ userId: user._id, userAgent: req.get('user-agent'), ip: clientIp(req) });
    setAuthCookies(res, token, csrfToken);
    res.json({ user: serializeUser(user) });
  } catch (error) { next(error); }
});

authRouter.post('/auth/register', validateBody(registerSchema), async (req, res, next) => {
  try {
    const email = normalizeEmail(req.body.email);
    const key = `register:${clientIp(req)}`;
    const wait = await retryAfter(key, config.registerMaxAttempts, config.registerWindowSeconds);
    if (wait !== null) throw new ApiError(429, 'Too many registration attempts. Try again later.', { 'Retry-After': String(wait) });
    if (await User.findOne({ email })) throw new ApiError(409, 'Email is already registered');
    await recordAttempt(key, config.registerWindowSeconds);
    const user = await createUser(email, req.body.password, 'user');
    const { token, csrfToken } = await createSession({ userId: user._id, userAgent: req.get('user-agent'), ip: clientIp(req) });
    setAuthCookies(res, token, csrfToken);
    res.json({ user: serializeUser(user) });
  } catch (error) { next(error); }
});

authRouter.post('/auth/login', validateBody(loginSchema), async (req, res, next) => {
  try {
    const normalizedEmail = normalizeEmail(req.body.email);
    const key = `login:${clientIp(req)}:${normalizedEmail}`;
    const wait = await retryAfter(key, config.loginMaxFailures, config.loginWindowSeconds);
    if (wait !== null) throw new ApiError(429, 'Too many failed login attempts. Try again later.', { 'Retry-After': String(wait) });
    const user = await authenticateUser(req.body.email, req.body.password);
    if (!user) {
      await recordAttempt(key, config.loginWindowSeconds);
      throw new ApiError(401, 'Invalid email or password');
    }
    await clearAttempts(key);
    const { token, csrfToken } = await createSession({ userId: user._id, userAgent: req.get('user-agent'), ip: clientIp(req) });
    setAuthCookies(res, token, csrfToken);
    res.json({ user: serializeUser(user) });
  } catch (error) { next(error); }
});

authRouter.post('/auth/logout', async (req, res, next) => {
  try {
    const token = req.cookies?.[config.sessionCookieName];
    await revokeSession(token);
    if (req.user) emitToUser(String(req.user._id), 'auth:logout', {});
    clearAuthCookies(res);
    res.json({ ok: true });
  } catch (error) { next(error); }
});

authRouter.get('/auth/me', requireAuth, (req, res) => {
  res.json({ user: serializeUser(req.user!) });
});
