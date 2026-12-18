# MERN Architecture

## System overview

```
React + TS (Vite) ──REST /api, /api/v1──► Express + TS ──► MongoDB (Mongoose)
        │                                   │
        └──── Socket.IO (session auth) ◄────┤──► Redis + BullMQ (queues, repeatable schedules)
                                            ├──► AI providers (free-only router: Gemini/OpenRouter/NVIDIA/Ollama/LiteLLM)
                                            ├──► Gmail API / Microsoft Graph (read-only OAuth, AES-256-GCM tokens)
                                            └──► Public job feeds (Remotive, Arbeitnow, Jobicy)
```

The MERN stack is completely independent of the legacy FastAPI/PostgreSQL app. No Python or PostgreSQL runtime dependency exists in `mern/`; `pg` is used only by the migration CLI to export legacy data read-only.

## Backend layout (`mern/backend/src`)

- `config/` — env parsing and validated runtime config.
- `db/` — MongoDB connection with reconnect handling.
- `middleware/` — auth session loading, CSRF verification, Zod body validation, centralized error handling, request ID/logging.
- `models/` — Mongoose schemas and indexes (`index.ts`), runtime locks/rate-limit buckets (`runtime.ts`).
- `validators/` — Zod schemas per route group.
- `routes/` — thin Express routers (`auth`, `jobs`, `analyze`, `applications`, `resume`, `emails`, `automation`, `misc`).
- `services/` — business logic:
  - `authService` — PBKDF2-SHA512 password hashing (210,000 iterations) with legacy 200,000-iteration verification + transparent rehash; session tokens stored hashed.
  - `jobService`, `jobSources` — feed fetch/normalize/dedupe, search/filter/pagination, source status, saved searches.
  - `matchingService` — deterministic skill/project/education/location scoring + JD extraction (`computeMatch`, `extractJdDetails`).
  - `ai/policy`, `ai/providers`, `ai/service`, `ai/utils` — free-only candidate validation, five provider adapters, provider fallback, retries/backoff, daily quotas/circuit breaker, hashed cache keys, usage events. Parity details: `docs/mern/AI_PARITY.md`.
  - `emailClassifier`, `emailService`, `tokenCrypto` — deterministic classification, OAuth state, token encryption/refresh, incremental sync, review queue.
  - `applicationService`, `csvService` — tracker CRUD, normalized-URL dedupe, status history, CSV preview/import.
  - `resumeService` — PDF/DOCX/TXT extraction (PDF via `pdf-parse`, DOCX via `mammoth` with size guard), version diff, PDF/DOCX generation (`pdfkit`, `docx`), AI-assisted tailoring with deterministic fallback.
  - `automationService` — per-user settings, execution history, multi-user discovery queue, execution locks (`JobLock`), review queue approve/dismiss.
  - `rateLimit` — MongoDB-backed fixed-window counters for login/register.
  - `realtime` — Socket.IO setup; socket authenticates via session cookie and joins only `user:<id>` room; events emitted per user.
- `queues/` — BullMQ queues and repeatable jobs (discovery, email sync, automation, AI tasks); upserts repeatable schedules on worker start.
- `workers/` — persistent worker process consuming queues with retry policies and graceful shutdown.
- `app.ts` — Helmet, CORS allowlist with credentials, JSON limit, global `attachUser` + CSRF check for cookie-authenticated mutations, `/api` and `/api/v1` mounts, health endpoint, optional static frontend.
- `server.ts` — HTTP server + Socket.IO + graceful shutdown (HTTP, Mongo, Redis, queues).

### Request security flow

1. Login/register issues an `HttpOnly` session cookie (`SameSite` configurable, `Secure` in production) and a readable CSRF cookie.
2. `attachUser` resolves the hashed session token from MongoDB to `req.user`.
3. Unsafe methods (`POST/PUT/PATCH/DELETE`) with an authenticated cookie session require header `x-csrf-token` matching the `ih_mern_csrf` cookie. Scheduled endpoints authenticate with `X-Automation-Secret` and an empty cookie jar, so CSRF does not block them.
4. CORS only allows origins listed in `FRONTEND_ORIGINS`, with `credentials: true`.
5. Login/registration attempts are rate limited in MongoDB (`RateLimitBucket`).

## Frontend layout (`mern/frontend/src`)

- Ported from the legacy React UI with identical pages/components/styles (`.jsx/.js` → `.tsx/.ts`) to preserve visual identity and behavior.
- `api.ts` — centralized fetch client. Uses `VITE_API_BASE` or same-origin `/api`; on mutations reads the CSRF cookie and sends the configured header. No silent fallback to the legacy API.
- `hooks/useRealtime.ts` — Socket.IO client (same origin or API origin) that refreshes dashboard/application/email/automation state on user-scoped events.
- Existing pages: landing/auth, dashboard shell, job discovery, job fit/analysis, resume workspace, tracker table/kanban, email panel/review, automation panel, profile, AI status.
- Loading, empty, error states and responsive layout are preserved from the legacy UI; TypeScript build uses `strict: false` for the ported legacy code with targeted types added where needed.

## Background jobs and scheduling

- **Queues:** `job-discovery`, `email-sync`, `automation`, `ai-task` (BullMQ + ioredis).
- **Repeatable jobs:** discovery and email sync schedules registered via `queue.upsertJobScheduler`/repeatable options; worker owns scheduling so serverless/API instances are stateless.
- **Per-user isolation:** job payloads carry `userId`; services scope every query by user and use per-user `JobLock`/execution records.
- **Failure isolation:** one user's failure is recorded in automation logs and does not abort other users' runs.
- **Overlap protection:** atomic `JobLock` acquisition with expiry and run-level status checks.
- **Recovery:** retries with backoff; stuck locks expire; workers restart cleanly on process exit.

## Real-time events (user-room scoped)

`job:discovery_progress`, `email:sync_completed`, `application:updated`, `automation:run_updated`, `automation:completed`.

## Deployment topology

Independent of legacy Vercel/Postgres:

- API web service (Docker) + persistent Worker service (same image, `node dist/src/workers/index.js`).
- Managed MongoDB (e.g. Atlas) dedicated to MERN staging.
- Managed Redis (Render Key Value or equivalent).
- Static frontend (Render static site or nginx container) with `VITE_API_BASE` pointing at the staging API.

See `DEPLOYMENT_AND_STAGING.md` for exact staging blockers.
