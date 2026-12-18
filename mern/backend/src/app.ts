import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { allowedOrigins, config } from './config/env.js';
import { attachUser, verifyCsrf } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import { analyzeRouter } from './routes/analyze.js';
import { applicationsRouter } from './routes/applications.js';
import { authRouter } from './routes/auth.js';
import { automationRouter } from './routes/automation.js';
import { emailsRouter } from './routes/emails.js';
import { adminRouter, aiRouter, healthRouter, profileRouter } from './routes/misc.js';
import { jobsRouter } from './routes/jobs.js';
import { resumeRouter } from './routes/resume.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.isProduction) app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: false }));
  app.use(cors({
    origin: allowedOrigins(),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Automation-Secret', 'x-csrf-token', config.csrfHeaderName],
  }));
  app.use(cookieParser());
  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  // Safe request logging: method, path, status, duration only. No bodies/cookies/tokens.
  app.use((req, res, next) => {
    const started = Date.now();
    res.on('finish', () => {
      if (req.path.startsWith('/api')) {
        console.log(`${req.method} ${req.path} ${res.statusCode} ${Date.now() - started}ms`);
      }
    });
    next();
  });

  const api = express.Router();
  api.use(attachUser, verifyCsrf);
  api.use(healthRouter);
  api.use(authRouter);
  api.use(adminRouter);
  api.use(aiRouter);
  api.use(profileRouter);
  api.use(jobsRouter);
  api.use(analyzeRouter);
  api.use(resumeRouter);
  api.use(applicationsRouter);
  api.use(automationRouter);
  api.use(emailsRouter);
  api.use(notFoundHandler);

  app.use('/api/v1', api);
  app.use('/api', api);

  // Optional single-service static frontend (build output), when present.
  const frontendDist = path.resolve(__dirname, '../../frontend/dist');
  if (fs.existsSync(path.join(frontendDist, 'index.html'))) {
    app.use(express.static(frontendDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) return next();
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}
