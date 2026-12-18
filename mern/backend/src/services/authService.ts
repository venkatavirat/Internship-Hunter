import crypto from 'node:crypto';
import type { Response } from 'express';
import { config, demoLoginEnabled } from '../config/env.js';
import { Profile, User, UserSession, type UserDoc } from '../models/index.js';

export const PASSWORD_ITERATIONS = 210_000;
export const LEGACY_PASSWORD_ITERATIONS = 200_000;

export function normalizeEmail(email: string): string {
  return (email || '').trim().toLowerCase();
}

export function hashPassword(password: string, saltHex?: string, iterations = PASSWORD_ITERATIONS): { hash: string; salt: string } {
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256').toString('hex');
  return { hash, salt: salt.toString('hex') };
}

function digestMatches(candidateHex: string, hashHex: string): boolean {
  const a = Buffer.from(candidateHex, 'hex');
  const b = Buffer.from(hashHex, 'hex');
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

/** Verifies current hashes and legacy FastAPI PBKDF2 hashes (200k iterations) migrated from PostgreSQL. */
export function verifyPassword(password: string, hash: string, saltHex: string): boolean {
  if (!hash || !saltHex) return false;
  if (digestMatches(hashPassword(password, saltHex).hash, hash)) return true;
  return digestMatches(hashPassword(password, saltHex, LEGACY_PASSWORD_ITERATIONS).hash, hash);
}

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function fingerprint(value?: string | null): string {
  return value ? sha256(value) : '';
}

export async function ensureProfileForUser(user: UserDoc) {
  const existing = await Profile.findOne({ user_id: user._id });
  if (existing) return existing;
  return Profile.create({ user_id: user._id, email: user.role === 'user' ? user.email : '' });
}

export async function createUser(email: string, password: string, role: 'user' | 'admin' = 'user') {
  const normalized = normalizeEmail(email);
  const existing = await User.findOne({ email: normalized });
  if (existing) throw new Error('Email is already registered');
  const { hash, salt } = hashPassword(password);
  const user = await User.create({
    email: normalized,
    password_hash: hash,
    password_salt: salt,
    role,
    is_active: true,
  });
  await ensureProfileForUser(user);
  return user;
}

export async function authenticateUser(email: string, password: string) {
  const normalized = normalizeEmail(email);
  const user = await User.findOne({ email: normalized });
  if (!user || !user.is_active) return null;
  if (!verifyPassword(password, user.password_hash || '', user.password_salt || '')) return null;
  // Upgrade migrated legacy hashes to the current iteration count on successful login.
  if (!digestMatches(hashPassword(password, user.password_salt || '').hash, user.password_hash || '')) {
    const upgraded = hashPassword(password);
    user.password_hash = upgraded.hash;
    user.password_salt = upgraded.salt;
  }
  user.last_login_at = new Date();
  await user.save();
  return user;
}

export async function createSession(input: {
  userId: unknown;
  userAgent?: string | null;
  ip?: string | null;
}): Promise<{ token: string; csrfToken: string }> {
  const token = crypto.randomBytes(48).toString('base64url');
  const csrfToken = crypto.randomBytes(24).toString('base64url');
  const now = new Date();
  const expires = new Date(now.getTime() + Math.max(1, config.sessionTtlDays) * 24 * 60 * 60 * 1000);
  await UserSession.create({
    token_hash: sha256(token),
    csrf_hash: sha256(csrfToken),
    user_id: input.userId,
    expires_at: expires,
    last_seen_at: now,
    user_agent_hash: fingerprint(input.userAgent),
    ip_hash: fingerprint(input.ip),
  });
  return { token, csrfToken };
}

export async function resolveSession(token?: string | null) {
  if (!token) return null;
  const session = await UserSession.findOne({ token_hash: sha256(token) }).lean();
  if (!session || session.revoked_at) return null;
  if (new Date(session.expires_at).getTime() <= Date.now()) return null;
  const user = await User.findById(session.user_id);
  if (!user || !user.is_active) return null;
  if (!session.last_seen_at || Date.now() - new Date(session.last_seen_at).getTime() >= 5 * 60 * 1000) {
    await UserSession.updateOne({ _id: session._id }, { $set: { last_seen_at: new Date() } });
  }
  return { session, user };
}

export async function revokeSession(token?: string | null): Promise<void> {
  if (!token) return;
  await UserSession.updateOne({ token_hash: sha256(token), revoked_at: null }, { $set: { revoked_at: new Date() } });
}

function cookieSecure(): boolean {
  return config.isProduction ? true : config.sessionCookieSecure;
}

export function setAuthCookies(res: Response, token: string, csrfToken: string): void {
  const maxAge = Math.max(1, config.sessionTtlDays) * 24 * 60 * 60 * 1000;
  res.cookie(config.sessionCookieName, token, {
    httpOnly: true,
    secure: cookieSecure(),
    sameSite: config.sessionCookieSameSite as 'lax' | 'strict' | 'none',
    path: '/',
    maxAge,
  });
  res.cookie(config.csrfCookieName, csrfToken, {
    httpOnly: false,
    secure: cookieSecure(),
    sameSite: config.sessionCookieSameSite as 'lax' | 'strict' | 'none',
    path: '/',
    maxAge,
  });
}

export function clearAuthCookies(res: Response): void {
  res.clearCookie(config.sessionCookieName, { path: '/', httpOnly: true, secure: cookieSecure(), sameSite: config.sessionCookieSameSite as 'lax' | 'strict' | 'none' });
  res.clearCookie(config.csrfCookieName, { path: '/', httpOnly: false, secure: cookieSecure(), sameSite: config.sessionCookieSameSite as 'lax' | 'strict' | 'none' });
}

export async function ensureDemoUser() {
  if (!demoLoginEnabled()) throw new Error('Demo login is disabled');
  const email = normalizeEmail(config.authDemoEmail) || 'demo@internshiphunter.local';
  const configuredPassword = config.authDemoPassword.trim();
  let user = await User.findOne({ email });
  if (!user) {
    const password = configuredPassword || crypto.randomBytes(18).toString('base64url');
    user = await createUser(email, password, 'user');
  } else if (configuredPassword && !verifyPassword(configuredPassword, user.password_hash, user.password_salt)) {
    const { hash, salt } = hashPassword(configuredPassword);
    user.password_hash = hash;
    user.password_salt = salt;
    await user.save();
  }
  return user;
}
