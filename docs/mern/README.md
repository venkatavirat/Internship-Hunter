# Internship Hunter — MERN Implementation (Migration Branch)

> **Scope:** This documentation describes ONLY the new MERN application under `mern/` on branch `feature/mern-migration`.
> The legacy production application (`backend/` FastAPI + PostgreSQL, `frontend/` Vite JS, Vercel, `.github/workflows/scheduled-discovery.yml`) is unchanged and remains the source of truth until explicit cutover approval.

## What is in `mern/`

| Path | Purpose |
| --- | --- |
| `mern/backend` | Express 4 + TypeScript REST API, Mongoose 8 models, Zod validation, auth/CSRF/rate limiting, AI routing, Gmail/Outlook read-only OAuth, BullMQ workers, Socket.IO, PostgreSQL migration CLI. |
| `mern/frontend` | React + TypeScript + Vite UI ported from the existing frontend with the same visual identity, centralized API client with CSRF support, and Socket.IO realtime refresh. |
| `mern/docker-compose.yml` | Independent local stack: MongoDB 7, Redis 7, API, BullMQ worker, nginx-served frontend. |
| `mern/render.yaml` | Independent Render staging blueprint (staging only; never touches the legacy Vercel service). |
| `mern/deploy/` | Staging blocker and setup notes. |
| `docs/mern/` | Architecture, schema, API, parity checklist, audits, migration and deployment docs. |

## Local setup

Prerequisites: Node.js 22+, npm, and either Docker Desktop or local MongoDB + Redis.

### Option A — Docker Compose (recommended)

```bash
cp mern/backend/.env.example mern/backend/.env   # set SESSION/AUTOMATION/EMAIL_TOKEN_ENCRYPTION_KEY, provider keys if available
docker compose -f mern/docker-compose.yml up --build
# Frontend: http://localhost:8080   API health: http://127.0.0.1:4100/api/health
```

`EMAIL_TOKEN_ENCRYPTION_KEY` must be 64 hex characters (32 bytes) for AES-256-GCM token encryption.

### Option B — Run services directly

```bash
# terminal 1: MongoDB (e.g. mongod --dbpath ... or Atlas free tier), terminal 2: redis-server
cd mern/backend
npm ci
cp .env.example .env
npm run dev          # API on http://127.0.0.1:4100
npm run dev:worker   # BullMQ worker (separate terminal)

cd mern/frontend
npm ci
npm run dev          # Vite on http://127.0.0.1:5174, proxies /api and /socket.io to 4100
```

Never point `MONGODB_URI` or `MIGRATION_PG_URL` at production systems. `MIGRATION_PG_URL` is only read by the migration CLI using a read-only transaction.

## Environment variables

See `mern/backend/.env.example` and `mern/frontend/.env.example` for the complete list with defaults. Key groups:

- **Database:** `MONGODB_URI` (dev/staging/prod separate), `MONGODB_TEST_URI`, `MONGODB_DB_NAME`.
- **Redis/BullMQ:** `REDIS_URL`, `WORKER_ENABLED`, `SOCKET_IO_ENABLED`.
- **Auth/session/CSRF:** `SESSION_COOKIE_NAME`, `SESSION_TTL_DAYS`, `SESSION_COOKIE_SECURE` (`true` in staging/prod), `SESSION_COOKIE_SAMESITE`, `CSRF_COOKIE_NAME`, `CSRF_HEADER_NAME`.
- **CORS:** `FRONTEND_ORIGINS` (comma separated allowlist), `FRONTEND_ORIGIN`.
- **Automation:** `AUTOMATION_SECRET` (constant-time compared for scheduled calls).
- **AI (free-only policy):** `GEMINI_*`, `OPENROUTER_*`, `NVIDIA_*`, `OLLAMA_*`, `LITELLM_*`, `AI_*` routing/budget/cache/retry/circuit limits, `AI_PAID_USAGE_CEILING_INR=0`, `AI_PROMPT_VERSION=2026-12-15-v1`. See [AI parity and preservation](AI_PARITY.md).
- **Email OAuth (read-only):** `GMAIL_CLIENT_ID/SECRET`, `OUTLOOK_CLIENT_ID/SECRET`, `OUTLOOK_TENANT`, `OAUTH_REDIRECT_BASE`, `EMAIL_TOKEN_ENCRYPTION_KEY`, `EMAIL_SYNC_MAX_MESSAGES`.
- **Rate limits:** `LOGIN_MAX_FAILURES`, `LOGIN_WINDOW_SECONDS`, `REGISTER_MAX_ATTEMPTS`, `REGISTER_WINDOW_SECONDS`.
- **Migration CLI only:** `MIGRATION_PG_URL` / `--pg-url`, `MIGRATION_MONGODB_URI` / `--mongo-uri`, `--owner-email`, `--apply`.

Production secrets are never stored in the repo. Generate fresh secrets for each environment.

## Testing

```bash
cd mern/backend && npm run typecheck && npm test && npm run build
cd mern/frontend && npm run lint && npm run typecheck && npm test && npm run build
```

Backend tests use an ephemeral in-memory MongoDB (`mongodb-memory-server`), mocked external providers, and a legacy-vs-MERN AI regression suite built from golden fixtures (`tests/ai-parity.test.ts`). Frontend tests use Vitest + Testing Library. Playwright E2E specs exist under `mern/frontend/tests/e2e/` and require a running staging/development stack (`E2E_BASE_URL`, optional `E2E_USER_EMAIL`/`E2E_USER_PASSWORD`); see `docs/mern/DEPLOYMENT_AND_STAGING.md`.

## Related docs

- [Architecture](ARCHITECTURE.md)
- [MongoDB schema](MONGODB_SCHEMA.md)
- [REST API](API.md)
- [AI preservation and regression parity](AI_PARITY.md)
- [Feature parity checklist](FEATURE_PARITY.md)
- [Security and performance audit](SECURITY_AND_PERFORMANCE_AUDIT.md)
- [Migration guide](MIGRATION_GUIDE.md)
- [Deployment and staging](DEPLOYMENT_AND_STAGING.md)
