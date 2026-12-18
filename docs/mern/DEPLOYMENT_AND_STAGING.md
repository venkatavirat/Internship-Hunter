# Deployment and Independent Staging

## Deployment status (honest)

- **Legacy production app:** untouched. Vercel deployment, domain `https://internship-hunter-jet.vercel.app`, production PostgreSQL, and `.github/workflows/scheduled-discovery.yml` were not modified.
- **MERN staging deployment:** **blocked / not deployed.** There are no independent staging credentials or infrastructure available in this environment (Render account/API key + deploy hook, managed MongoDB Atlas URI, managed Redis URL, fresh SESSION/AUTOMATION/EMAIL_TOKEN_ENCRYPTION_KEY secrets, optional AI/OAuth credentials). Nothing was faked.
- **Prepared for deployment:** `mern/render.yaml` (independent Render blueprint: API web service, persistent BullMQ worker, Redis Key Value, static frontend), backend/frontend Dockerfiles, `mern/docker-compose.yml`, and `.github/workflows/mern-staging.yml`.

## Exact blockers

1. No Render API key or `MERN_RENDER_DEPLOY_HOOK` secret configured in the repository/GitHub; no Render Blueprint access from this session.
2. No dedicated MERN staging MongoDB connection string (`MONGODB_URI`, e.g. MongoDB Atlas free/shared cluster separate from production).
3. No Redis URL provisioned for staging (blueprint provisions Render Key Value if applied).
4. No staging-only application secrets set: `AUTOMATION_SECRET`, `EMAIL_TOKEN_ENCRYPTION_KEY` (64 hex chars), `FRONTEND_ORIGINS`, `FRONTEND_ORIGIN`, and optional `GEMINI_API_KEY`, Gmail/Outlook OAuth client IDs/secrets, `OAUTH_REDIRECT_BASE`.
5. No staging DNS/frontend URL to set `VITE_API_BASE` and CORS allowlist, and no OAuth redirect URIs registered with Google/Microsoft for staging.
6. Local environment has no `docker`, `mongod`, or `redis-server` on PATH, so the Compose stack could not be started here. `mongodb-memory-server` worked for tests.

## How to deploy staging when credentials are available

1. Create an independent MongoDB database (never production).
2. In Render, create a Blueprint pointing at `mern/render.yaml` on `feature/mern-migration`.
3. Fill the `sync: false` env vars: `MONGODB_URI`, `FRONTEND_ORIGINS`, `FRONTEND_ORIGIN`, `EMAIL_TOKEN_ENCRYPTION_KEY`, optional provider OAuth/AI keys, and set `VITE_API_BASE` on the static frontend to `https://<api-service>.onrender.com/api` (frontend URL must also be listed in `FRONTEND_ORIGINS`).
4. Set `SESSION_COOKIE_SECURE=true` (already in blueprint). If frontend and API are on different registrable domains, review `SameSite`/proxy setup.
5. Register OAuth redirect URIs for staging only:
   - Gmail: `https://<api-service>.onrender.com/api/emails/oauth/gmail/callback`
   - Outlook: `https://<api-service>.onrender.com/api/emails/oauth/outlook/callback`
   Set `OAUTH_REDIRECT_BASE=https://<api-service>.onrender.com`.
6. Add GitHub repository secrets (Settings → Secrets and variables → Actions):
   - `MERN_RENDER_DEPLOY_HOOK` — Render deploy hook for the staging API/worker (optional, enables auto-deploy job).
   - `MERN_AUTOMATION_URL` — staging API base URL (e.g. `https://<api-service>.onrender.com`).
   - `MERN_AUTOMATION_SECRET` — same value as `AUTOMATION_SECRET`.
7. Verify:
   - `GET <api>/api/health` → `200`.
   - `GET <api>/api/jobs/search?q=intern` → listings or source-status response.
   - Register/login through the static frontend; confirm cookies/CSRF work.
   - Run one manual discovery and email sync in staging; confirm Socket.IO updates in browser devtools.
   - Run the migration dry-run against a **copy** of legacy PostgreSQL data, then apply to staging Mongo and record validation.
   - Run Playwright E2E with `E2E_BASE_URL=<frontend staging URL>` plus `E2E_USER_EMAIL`/`E2E_USER_PASSWORD`.

## Local stack

```bash
cp mern/backend/.env.example mern/backend/.env
# edit secrets in .env
docker compose -f mern/docker-compose.yml up --build
```

Endpoints: frontend `http://localhost:8080`, API `http://127.0.0.1:4100`, MongoDB/Redis bound to localhost only.

## E2E testing note

Playwright config/spec are present (`mern/frontend/playwright.config.ts`, `mern/frontend/tests/e2e/mern-smoke.spec.ts`). They are **not executed** here because no staging/development MERN stack is running and Playwright browsers are not installed. The spec skips itself when `E2E_BASE_URL` is unset.

## Production cutover (NOT performed)

Production cutover requires explicit user approval and a separate plan: backup/snapshot verification, maintenance window, final delta migration, DNS/env cutover, monitoring, and rollback plan. None of those steps were executed.
