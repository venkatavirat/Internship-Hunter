import { config } from '../../config/env.js';

export class AIServiceError extends Error {
  statusCode?: number;
  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'AIServiceError';
    this.statusCode = statusCode;
  }
}

export class AIFreePolicyError extends AIServiceError {
  constructor(message: string) { super(message); this.name = 'AIFreePolicyError'; }
}

export class AITransientError extends AIServiceError {
  constructor(message: string, statusCode?: number) { super(message, statusCode); this.name = 'AITransientError'; }
}

export const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

export function configuredSecrets(): string[] {
  return [
    config.ai.geminiApiKey, config.ai.openrouterApiKey, config.ai.nvidiaApiKey, config.ai.litellmMasterKey,
  ].filter(Boolean);
}

/** Redact configured secrets and key-like strings before logging or returning (legacy parity). */
export function redact(text: string, secrets: string[] = configuredSecrets()): string {
  let out = String(text ?? '');
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join('[REDACTED]');
  }
  out = out
    .replace(/AIza[0-9A-Za-z\-_]{10,}/g, '[REDACTED_KEY]')
    .replace(/nvapi-[0-9A-Za-z\-_]{10,}/g, '[REDACTED_KEY]')
    .replace(/sk-[0-9A-Za-z\-_]{10,}/g, '[REDACTED_KEY]')
    .replace(/(Bearer\s+)[^\s]+/gi, '$1[REDACTED]');
  out = out.split(/\s+/).filter(Boolean).join(' ');
  return out.slice(0, 240);
}

/** Parse a JSON object from a model response, including fenced/embedded JSON. */
export function extractJson(text: string): Record<string, unknown> {
  const raw = String(text || '').trim();
  if (!raw) throw new AITransientError('Empty AI response');
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // Try fenced/embedded object below.
  }
  if (raw.includes('```')) {
    for (let part of raw.split('```')) {
      part = part.trim();
      if (part.toLowerCase().startsWith('json')) part = part.slice(4).trim();
      try {
        const parsed = JSON.parse(part);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
      } catch {
        // continue with next fenced block
      }
    }
  }
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start !== -1 && end !== -1 && end > start) {
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // fall through
    }
  }
  throw new AITransientError('AI response was not valid JSON');
}

/** Retry transient failures with exponential backoff inside a request budget (legacy parity). */
export async function withRetries<T>(
  fn: () => Promise<T>,
  options: { attempts: number; delaySeconds: number; label?: string; deadline?: number; isRetryable?: (error: unknown) => boolean },
): Promise<T> {
  const label = options.label || 'AI provider';
  const attempts = Math.max(1, Math.floor(options.attempts || 1));
  let last: unknown;
  for (let index = 0; index < attempts; index += 1) {
    if (options.deadline && Date.now() >= options.deadline) {
      throw new AIServiceError(`${label} exceeded the request budget`);
    }
    try {
      return await fn();
    } catch (error) {
      last = error;
      const retryable = options.isRetryable ? options.isRetryable(error) : error instanceof AITransientError;
      if (!retryable) throw error;
      if (index + 1 >= attempts) {
        throw new AIServiceError(`${label} failed after ${attempts} attempt(s): ${error instanceof Error ? error.message : String(error)}`, error instanceof AIServiceError ? error.statusCode : undefined);
      }
      const wait = Math.max(0, options.delaySeconds) * (2 ** index);
      if (options.deadline && Date.now() + wait * 1000 >= options.deadline) {
        throw new AIServiceError(`${label} request budget reached before retry`, error instanceof AIServiceError ? error.statusCode : undefined);
      }
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait * 1000));
    }
  }
  throw new AIServiceError(`${label} failed: ${last instanceof Error ? last.name : 'unknown error'}`);
}

/** Build a sanitized error from an HTTP response without echoing raw bodies (legacy parity). */
export function safeHttpError(status: number, bodyText: string, label: string): AIServiceError {
  let detail = '';
  try {
    const payload = JSON.parse(bodyText || '{}') as Record<string, unknown>;
    if (payload && typeof payload === 'object') {
      const err = payload.error;
      if (err && typeof err === 'object') detail = String((err as Record<string, unknown>).message || '');
      else if (typeof err === 'string') detail = err;
      detail = detail || String(payload.message || '');
    }
  } catch {
    detail = '';
  }
  const msg = redact(detail || `HTTP ${status}`);
  const ErrorClass = RETRYABLE_STATUS.has(status) ? AITransientError : AIServiceError;
  return new ErrorClass(`${label} error (${status}): ${msg}`, status);
}
