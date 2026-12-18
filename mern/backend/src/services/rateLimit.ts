import { RateLimitBucket } from '../models/runtime.js';

/**
 * MongoDB-backed sliding-window limiter. Shared across processes/instances.
 * Used for login, registration, and API throttling.
 */
export async function retryAfter(key: string, limit: number, windowSeconds: number): Promise<number | null> {
  const now = new Date();
  const cutoff = new Date(now.getTime() - windowSeconds * 1000);
  const doc = await RateLimitBucket.findOne({ key }).lean();
  if (!doc) return null;
  const attempts = (doc.attempts || []).map((d) => new Date(d)).filter((d) => d > cutoff);
  if (attempts.length < limit) return null;
  const oldest = Math.min(...attempts.map((d) => d.getTime()));
  return Math.max(1, Math.ceil(windowSeconds - (now.getTime() - oldest) / 1000) + 1);
}

export async function recordAttempt(key: string, windowSeconds: number): Promise<void> {
  const now = new Date();
  const cutoff = new Date(now.getTime() - windowSeconds * 1000);
  const expires = new Date(now.getTime() + windowSeconds * 1000);
  await RateLimitBucket.updateOne(
    { key },
    {
      $push: { attempts: { $each: [now], $slice: -500 } },
      $set: { expires_at: expires },
      $setOnInsert: { key },
    },
    { upsert: true },
  );
  // Prune old timestamps opportunistically.
  await RateLimitBucket.updateOne({ key }, { $pull: { attempts: { $lte: cutoff } } });
}

export async function clearAttempts(key: string): Promise<void> {
  await RateLimitBucket.deleteOne({ key });
}

export async function clearAllRateLimits(): Promise<void> {
  await RateLimitBucket.deleteMany({});
}
