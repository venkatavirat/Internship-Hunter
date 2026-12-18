import { Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from '../config/env.js';
import { connectDb, disconnectDb } from '../db/connect.js';
import { AutomationSettings } from '../models/index.js';
import { runDiscoveryAndAutomation, runScheduledDiscoveryForAllUsers } from '../services/automationService.js';
import { syncDueAccounts } from '../services/emailService.js';
import { closeQueues, QUEUE_NAMES, registerRepeatableJobs, redisConfigured } from '../queues/index.js';

let workers: Worker[] = [];

async function start(): Promise<void> {
  if (!redisConfigured()) {
    console.error('REDIS_URL is not configured. Persistent MERN workers require Redis.');
    process.exitCode = 1;
    return;
  }
  await connectDb(config.mongodbUri);
  const connection = new Redis(config.redisUrl, { maxRetriesPerRequest: null, enableReadyCheck: false });
  const automationWorker = new Worker(QUEUE_NAMES.automation, async (job: Job) => {
    if (job.name === 'scheduled-discovery') {
      return runScheduledDiscoveryForAllUsers({ query: String(job.data?.query || ''), limit: Number(job.data?.limit || 10) });
    }
    if (job.name === 'user-discovery') {
      const userId = String(job.data?.user_id || '');
      if (!userId) throw new Error('user-discovery job requires user_id');
      const settings = await AutomationSettings.findOne({ user_id: userId }).lean();
      if (!settings) throw new Error('Automation settings not found for user');
      return runDiscoveryAndAutomation({ userId, query: String(job.data?.query || ''), limit: Number(job.data?.limit || 10), kind: 'scheduled' });
    }
    throw new Error(`Unknown automation job: ${job.name}`);
  }, { connection, concurrency: 2 });

  const emailWorker = new Worker(QUEUE_NAMES.emailSync, async (job: Job) => {
    if (job.name === 'scheduled-email-sync') {
      return syncDueAccounts(job.data?.user_id ? String(job.data.user_id) : undefined);
    }
    throw new Error(`Unknown email job: ${job.name}`);
  }, { connection, concurrency: 2 });

  for (const worker of [automationWorker, emailWorker]) {
    worker.on('failed', (job, error) => {
      // Log only job id/name and error type, never payload secrets or email bodies.
      console.error(`Worker job failed queue=${worker.name} job=${job?.id || 'unknown'} error=${error?.name || 'Error'}`);
    });
    workers.push(worker);
  }
  await registerRepeatableJobs();
  console.log('MERN workers started: automation + email sync');

  const shutdown = async () => {
    await Promise.all(workers.map((w) => w.close()));
    await connection.quit().catch(() => undefined);
    await closeQueues();
    await disconnectDb();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch((error) => {
  console.error('Worker startup failed:', error instanceof Error ? error.name : 'Error');
  process.exit(1);
});
