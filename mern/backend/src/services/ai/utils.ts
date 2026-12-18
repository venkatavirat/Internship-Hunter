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

export function redact(text: string, secrets: string[] = []): string {
  let out = String(text || '');
  for (const secret of secrets) {
    if (secret && secret.length >= 6) out = out.split(secret).join('[redacted]');
  }
  return out
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[redacted]')
    .replace(/sk-[0-9A-Za-z\-_]{16,}/g, '[redacted]')
    .replace(/(?:api[_-]?key|authorization|bearer|token|secret)\s*[:=]\s*\S+/gi, '[redacted]')
    .slice(0, 500);
}

export function extractJson(text: string): Record<string, unknown> {
  const trimmed = String(text || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // Try extracting the first object block.
  }
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(candidate.slice(start, end + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // fall through
    }
  }
  throw new AITransientError('AI provider returned invalid JSON');
}

export async function withRetries<T>(
  fn: () => Promise<T>,
  options: { attempts: number; delaySeconds: number; deadline?: number; isRetryable?: (error: unknown) => boolean },
): Promise<T> {
  let lastError: unknown;
  const attempts = Math.max(1, options.attempts || 1);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (options.deadline && Date.now() >= options.deadline) {
      throw new AIServiceError('AI request budget exceeded before a free provider responded');
    }
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      const retryable = options.isRetryable ? options.isRetryable(error) : (error instanceof AITransientError);
      if (!retryable || attempt === attempts - 1) break;
      const remaining = options.deadline ? options.deadline - Date.now() : Infinity;
      if (remaining <= 0) break;
      await new Promise((resolve) => setTimeout(resolve, Math.min(options.delaySeconds * 1000 * (attempt + 1), Math.max(0, remaining))));
    }
  }
  throw lastError;
}

export function safeHttpError(status: number, bodyText: string, label: string): AIServiceError {
  if (status === 429) return new AITransientError(`${label} rate-limited the request (HTTP 429).`, 429);
  if (status === 401 || status === 403) return new AIServiceError(`${label} rejected the configured API key (HTTP ${status}).`, status);
  if (status >= 500) return new AITransientError(`${label} is unavailable (HTTP ${status}).`, status);
  return new AIServiceError(`${label} request failed (HTTP ${status}).`, status);
}
