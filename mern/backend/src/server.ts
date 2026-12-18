import http from 'node:http';
import { createApp } from './app.js';
import { config } from './config/env.js';
import { connectDb, disconnectDb } from './db/connect.js';
import { attachSocketIo, closeSocketIo } from './services/realtime.js';
import { closeQueues, registerRepeatableJobs } from './queues/index.js';

async function main(): Promise<void> {
  await connectDb(config.mongodbUri);
  const app = createApp();
  const server = http.createServer(app);
  await attachSocketIo(server);
  if (config.workerEnabled) {
    await registerRepeatableJobs();
  }
  server.listen(config.port, '127.0.0.1', () => {
    console.log(`${config.appName} API listening on http://127.0.0.1:${config.port}`);
    console.log(`API routes: /api and /api/v1; Socket.IO: /socket.io`);
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down gracefully.`);
    closeSocketIo();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeQueues();
    await disconnectDb();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error('MERN API startup failed:', error instanceof Error ? error.message : 'Unknown error');
  process.exit(1);
});
