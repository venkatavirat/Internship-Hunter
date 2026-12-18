import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { config } from '../config/env.js';
import { resolveSession, sha256 } from '../services/authService.js';
import type { UserDoc } from '../models/index.js';
import { ApiError, forbidden, unauthorized } from '../utils/errors.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: UserDoc;
      csrfHash?: string;
      sessionId?: string;
    }
  }
}

export async function attachUser(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const token = req.cookies?.[config.sessionCookieName];
    if (!token) return next();
    const resolved = await resolveSession(token);
    if (resolved) {
      req.user = resolved.user;
      req.csrfHash = resolved.session.csrf_hash || '';
      req.sessionId = String(resolved.session._id);
    }
    next();
  } catch (error) {
    next(error);
  }
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) return next(unauthorized());
  next();
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) return next(unauthorized());
  if (req.user.role !== 'admin') return next(forbidden('Admin access required'));
  next();
}

/**
 * Double-submit CSRF check tied to the server-side session hash.
 * Required for cookie-authenticated state-changing requests.
 */
export function verifyCsrf(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) return next();
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const headerValue = req.header(config.csrfHeaderName) || '';
  const cookieValue = req.cookies?.[config.csrfCookieName] || '';
  if (!headerValue || !cookieValue || headerValue !== cookieValue) {
    return next(new ApiError(403, 'CSRF token missing or invalid.'));
  }
  if (!req.csrfHash || sha256(headerValue) !== req.csrfHash) {
    return next(new ApiError(403, 'CSRF token does not match the active session.'));
  }
  next();
}

/** Allows either an authenticated session user or the scheduler shared secret. */
export function schedulerAccess(req: Request): { scheduled: boolean; user?: UserDoc } {
  const secret = req.header('x-automation-secret') || '';
  if (secret && config.automationSecret) {
    const provided = Buffer.from(secret);
    const expected = Buffer.from(config.automationSecret);
    if (provided.length === expected.length && crypto.timingSafeEqual(provided, expected)) {
      return { scheduled: true };
    }
  }
  if (req.user) return { scheduled: false, user: req.user };
  throw unauthorized();
}
