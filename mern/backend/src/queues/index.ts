import { Queue, type JobsOptions } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from '../config/env.js';

export const QUEUE_NAMES = {
  automation: 'mern-automation',
  emailSync: 'mern-email-sync',
} as const;

let connection: Redis | null = null;
let automationQueue: Queue | null = null;
let emailQueue: Queue | null = null;

export function redisConfigured(): boolean {
  return Boolean(config.redisUrl);
}

function getConnection(): Redis | null {
  if (!config.redisUrl) return null;
  if (!connection) {
    connection = new Redis(config.redisUrl, { maxRetriesPerRequest: null, enableReadyCheck: false });
    connection.on('error', () => { /* Redis outages must not crash API responses. */ });
  }
  return connection;
}

export function getQueues(): { automation: Queue; emailSync: Queue } | null {
  const conn = getConnection();
  if (!conn) return null;
  if (!automationQueue) automationQueue = new Queue(QUEUE_NAMES.automation, { connection: conn });
  if (!emailQueue) emailQueue = new Queue(QUEUE_NAMES.emailSync, { connection: conn });
  return { automation: automationQueue, emailSync: emailQueue };
}

const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { count: 200 },
  removeOnFail: { count: 500 },
};

export async function triggerScheduledDiscoveryJob(input: { userId?: string; query?: string; limit?: number }) {
  const queues = getQueues();
  if (!queues) return null;
  return queues.automation.add(
    input.userId ? 'user-discovery' : 'scheduled-discovery',
    { user_id: input.userId || null, query: input.query || '', limit: input.limit || 10 },
    DEFAULT_JOB_OPTIONS,
  );
}

export async function enqueueEmailSync(input: { accountId?: string; userId?: string } = {}) {
  const queues = getQueues();
  if (!queues) return null;
  return queues.emailSync.add('scheduled-email-sync', { account_id: input.accountId || null, user_id: input.userId || null }, DEFAULT_JOB_OPTIONS);
}

/** Register repeatable jobs so persistent workers run schedules without a serverless in-process timer. */
export async function registerRepeatableJobs(): Promise<boolean> {
  const queues = getQueues();
  if (!queues) return false;
  const schedules = [
    { key: 'discovery-daily', queue: queues.automation, name: 'scheduled-discovery', pattern: '30 3 * * *', data: { user_id: null, query: '', limit: 10 } },
    { key: 'email-sync', queue: queues.emailSync, name: 'scheduled-email-sync', pattern: '0 */6 * * *', data: { account_id: null, user_id: null } },
  ];
  for (const item of schedules) {
    const q = item.queue as Queue & { upsertJobScheduler?: (id: string, repeat: { pattern: string }, data: Record<string, unknown>) => Promise<unknown> };
    if (typeof q.upsertJobScheduler === 'function') {
      await q.upsertJobScheduler(item.key, { pattern: item.pattern }, item.data);
    } else {
      await item.queue.add(item.name, item.data, { repeat: { pattern: item.pattern }, jobId: item.key, ...DEFAULT_JOB_OPTIONS });
    }
  }
  return true;
}

export async function closeQueues(): Promise<void> {
  try { await automationQueue?.close(); } catch { /* ignore */ }
  try { await emailQueue?.close(); } catch { /* ignore */ }
  try { connection?.disconnect(); } catch { /* ignore */ }
  automationQueue = null; emailQueue = null; connection = null;
}
