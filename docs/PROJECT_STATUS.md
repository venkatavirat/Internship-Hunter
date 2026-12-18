# Internship Hunter — Project Status

Last updated: 2026-12-17

This is the authoritative handoff document for Internship Hunter.

## Current production state

- **Latest verified code commit:** `738ad72` (`Process scheduled discovery for all users and harden auth and database startup`) on `main`.
- **Production URL:** `https://internship-hunter-jet.vercel.app`
- **Latest production deployment:** `https://internship-hunter-lhymamhdb-vvenkatavirat-1131s-projects.vercel.app` — `Ready`, alias updated. Built from commit `738ad72`.
- **Health after deploy:** `GET /api/health` → `200`, `status=ok`, `env=production`, `ai_configured=true`, `ai_mode=gemini_direct`.
- **Auth status:** `GET /api/auth/status` → `200`, `authenticated=false`, `demo_available=false`.
- **Public job data:** `GET /api/jobs/suggestions?q=intern` → `200` with 8 suggestions.
- **Protected routes:** `/api/applications`, `/api/emails/overview`, `/api/automation/status`, `/api/profile` return `401` without authentication.
- **Root page:** `GET /` → `200`.
- **Scheduled automation verification:** GitHub Actions workflow run `50188933972` (`workflow_dispatch` on `main`) completed with conclusion `success`.
  - Step `Trigger automation run` — `success`.
  - Step `Trigger scheduled email sync` — `success`.
  - Run URL: `https://github.com/venkatavirat/Internship-Hunter/actions/runs/50188933972`
- No secrets are recorded here. No production application was submitted and no user application record was changed by the sprint verification.

## Completed features

1. **Public job discovery:** Remotive, Arbeitnow, and Jobicy adapters; normalized listings; deduplication; keyword search, suggestions, filters, sorting, pagination, source status/freshness, and saved searches.
2. **Job Fit and AI intelligence:** deterministic weighted matching with transparent score breakdowns, required/preferred skill gaps, eligibility concerns, confidence labels, versioned cache, and optional free-only AI explanation. AI cannot change deterministic scores.
3. **Profile and resume workspace:** per-user profile, PDF/DOCX/TXT resume extraction, scanned-PDF detection, resume history/restore, previews, profile-only PDF/DOCX exports, and AI-assisted resume suggestions with deterministic fallback.
4. **Complete Application Tracker:** lifecycle statuses, table and Kanban views, search/filter/company/source/date filters, sorting, pagination, detail view with edit/delete confirmation, status timeline, linked email timeline, follow-ups, real statistics/conversion rates, manual add, and CSV import with preview, validation, duplicate detection, and URL duplicate protection.
5. **External applications and read-only email sync:** Gmail API and Microsoft Graph OAuth 2.0 code with read-only scopes, multiple accounts per user, one-time user-bound state, Fernet-encrypted tokens, refresh/expiry handling, disconnect/revoke, deterministic classification/extraction, duplicate protection, high-confidence auto-linking/advancement, and a medium-confidence review queue with accept/dismiss/reassign/correct. Email content never goes to AI providers.
6. **Human-reviewed automation:** scheduled discovery/evaluation queues roles for explicit human approval; pause, resume, emergency stop, daily limits, schedule frequency/timezone, logs, run history, queue review, and duplicate-run prevention. Automation never submits applications automatically.
7. **Multi-user scheduled discovery (new in `738ad72`):** a scheduler-secret call now processes every eligible user with automation enabled, not paused, and not in emergency stop. Each user has isolated settings, runs, queue items, applications, logs, and cooldown checks. A failure for one user is recorded on that user's run and does not stop other users. Overlapping runs for the same user are skipped with a duplicate-run record. If no user is eligible, one skipped run is recorded for scheduler visibility.
8. **Authentication and isolation:** HTTP-only session cookies, PBKDF2 password hashes, hashed session tokens, session expiry/revocation, demo login disabled in production, user-scoped data access across all features, and `Secure` cookies forced when `APP_ENV=production`.

## Architecture

- **Frontend:** React 19, Vite 6, React Router 7, Phosphor Icons, custom CSS (`frontend/src`). API calls use the credentialed fetch wrapper in `frontend/src/api.js`; dashboard state lives in `frontend/src/hooks/useDashboardState.js`.
- **Backend:** Python FastAPI, Pydantic, SQLAlchemy 2, Uvicorn (`backend/app`). Services contain job discovery, matching, analysis, resume, automation, email sync, token encryption, and auth logic.
- **Database:** SQLite locally; PostgreSQL in production through `POSTGRES_URL`/`DATABASE_URL` with psycopg v3 and server-side prepared statements disabled for pooled connections. Startup `init_db()` uses idempotent additive statements. SQLite uses an in-process lock. PostgreSQL uses `pg_advisory_lock` to serialize schema initialization across concurrent cold starts.
- **AI routing:** backend-only free-first orchestration with a hard zero-paid policy. Direct provider HTTP calls are used for Gemini (configured in production), OpenAI-compatible/OpenRouter free-allowlisted models, NVIDIA (disabled by default), local Ollama (disabled by default), and an optional LiteLLM proxy for allowlisted free models (disabled by default). JSON output is validated, retries/fallbacks are bounded, and deterministic logic is used when AI fails or is unavailable.
- **Deployment:** Vercel Services (`vercel.json`) with `web` (Vite) and `api` (FastAPI) services and `/api` rewrites.
- **Scheduling:** `.github/workflows/scheduled-discovery.yml` runs daily and on manual dispatch. It calls `/api/automation/run` and `/api/emails/sync-scheduled` with `X-Automation-Secret`, validates responses, and fails on unsuccessful runs or any non-zero `submitted` count.

## Production configuration

Stored in Vercel Production (values hidden):

- Core: `APP_ENV=production`, `DB_AUTO_CREATE=true`, `FRONTEND_ORIGINS`, `VITE_API_BASE=/api`, PostgreSQL/Supabase connection variables.
- AI: `AI_PROVIDER_MODE`, Gemini model/fallback settings, `GEMINI_API_KEY`, timeout/budget settings.
- Email: `EMAIL_TOKEN_ENCRYPTION_KEY`, `OAUTH_REDIRECT_BASE=https://internship-hunter-jet.vercel.app`.
- Scheduler: `AUTOMATION_SECRET` in Production, matching GitHub repository secrets `AUTOMATION_SECRET` and `APP_URL=https://internship-hunter-jet.vercel.app`.
- Not configured: Gmail/Outlook OAuth client credentials.

## Production PostgreSQL verification

Read-only queries on the production PostgreSQL database (connection details never printed) confirmed:

- PostgreSQL server version `17.12`.
- All 16 expected tables present: `users`, `profiles`, `applications`, `job_listings`, `match_results`, `saved_searches`, `resume_versions`, `automation_settings`, `automation_runs`, `automation_logs`, `automation_queue_items`, `application_events`, `email_accounts`, `email_oauth_states`, `email_messages`, `email_sync_runs`.
- No missing application columns among `origin`, `user_id`, `follow_up_done`, `interview_date`, `assessment_deadline`, `recruiter_name`.
- 20 indexes and 14 foreign keys on the checked tables.
- Production startup after deployment succeeded with the new advisory-lock initialization path. Concurrent cold-start behavior was not load-tested.
- Local temporary-copy migration checks also passed: repeatable `init_db()`, `PRAGMA integrity_check=ok`, and unchanged row counts.

## Security status

- **Login rate limiting (new in `738ad72`):** 8 failed attempts per IP + email in 15 minutes, then `429` with `Retry-After`; successful login clears the bucket. Registration is limited to 30 attempts per IP per hour. This limiter is in-process only; on multi-instance serverless deployments each instance has its own counters.
- **Session cookies:** `HttpOnly`, `SameSite=Lax`, `Secure` in production, `/` path, bounded max age.
- **CSRF:** state-changing cookie requests rely on `SameSite=Lax` and the CORS origin allowlist. No separate CSRF token scheme is implemented.
- **Authorization/isolation:** protected routers require session auth; queries filter by `user_id`; OAuth state is one-time, user-bound, and hashed; scheduler secret checks use constant-time comparison.
- **OAuth/tokens:** read-only scopes only, Fernet-encrypted tokens at rest, no tokens or full email bodies in logs, deterministic email parsing with no AI calls.
- **Uploads/resumes:** file type/size validation and profile-only exports are covered by backend tests. Filenames and paths are not exposed across users.
- **Secrets:** no secret, token, `.env`, or user data is committed. Temporary Vercel env pulls used for the read-only DB check were deleted.

## AI capabilities (actual state)

Implemented and tested:

- LLM inference through direct provider HTTP calls and an optional LiteLLM proxy provider.
- Prompt engineering and JSON-structured outputs for job description analysis, resume assistance, and optional job-match explanation.
- Deterministic matching, skill extraction, fallback behavior, provider retries, rate-limit handling, budget controls, and provider outage/circuit behavior.
- Input grounding: job and profile text are supplied in prompts with instructions not to invent qualifications; resume assistance falls back to deterministic, resume-grounded suggestions when AI is unavailable.

Not implemented:

- No embeddings.
- No vector database or semantic similarity index.
- No semantic job-to-profile matching.
- **No RAG.** No retrieved documents are supplied to the LLM during generation; the app uses only the candidate profile, resume, job description, and rule-based match data in its prompts.

## Verification results

- **Backend:** `py -3.14 -m compileall -q app tests` passed; `py -3.14 -m pytest -q` → **96 passed, 14 warnings** (deprecation and SQLite expression-index reflection warnings only).
- **New regression tests:** multi-user scheduled discovery and user isolation, single-user failure isolation, login rate limiting and reset, repeatable `init_db()` with data retention. Existing scheduled automation test was isolated from earlier test settings.
- **Frontend:** `npm run lint` passed; `npm run build` passed (large-chunk advisory only, JS bundle about 578 kB).
- **Playwright real backend:** `frontend/tests/tracker-email-qa.spec.js` → **1 passed (23.9s)** using the test backend on a temporary SQLite database. Covers auth gate, tracker empty/add/edit/delete, table/Kanban, search/filter/sort/pagination, detail timeline, follow-ups, CSV import/validation, email review accept/dismiss, linked email display, responsive overflow at 390px/768px, and no console/page/network errors in that run.
- **Production:** health, auth status, public suggestions, protected-route 401 checks, root page, and hosted scheduled workflow run `50188933972` passed as listed above.
- **Gmail/Outlook tests are deterministic mocked tests, not live provider tests.** Live OAuth, mailbox sync, and token refresh against Google/Microsoft were not exercised.

## Gmail and Outlook integration status

Code complete and covered by mocked tests: connect URL generation, state validation, callback token exchange, encrypted token storage, account listing/disconnect, incremental sync with cursors and pagination, duplicate detection, classification, application linking, review actions, token refresh, and scheduled sync eligibility. The production UI keeps provider buttons disabled until credentials exist.

Exact setup steps:

1. Create a Google Cloud OAuth 2.0 client (Web application) and a Microsoft Entra app registration.
2. Add redirect URIs:
   - `https://internship-hunter-jet.vercel.app/api/emails/oauth/gmail/callback`
   - `https://internship-hunter-jet.vercel.app/api/emails/oauth/outlook/callback`
3. Enable Gmail API in Google Cloud; add Microsoft Graph delegated permission `Mail.Read`, `User.Read`, and `offline_access`.
4. Set Vercel Production variables: `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `OUTLOOK_CLIENT_ID`, `OUTLOOK_CLIENT_SECRET` (and `OUTLOOK_TENANT` if not using `common`). Keep `EMAIL_TOKEN_ENCRYPTION_KEY` and `OAUTH_REDIRECT_BASE` as configured.
5. Redeploy production, then test connecting a dedicated test mailbox, run one manual sync, verify tokens are stored encrypted and disconnect works.
6. Never commit client secrets or tokens.

## Remaining blockers and limitations

1. **Gmail/Outlook OAuth credentials are missing.** Live mailbox connection and sync remain unverified until the setup steps above are completed.
2. **Distributed rate limiting:** login/registration limits are in-process. On Vercel serverless, multiple instances can have separate counters; a shared store (database/Redis) is needed for strict global limits. Login success/account lockout and IP trust behind proxies can be hardened further.
3. **No separate CSRF token:** protection relies on `SameSite=Lax` and CORS allowed origins. A strict CSRF token flow is still optional hardening for high-risk cookie-authenticated mutations.
4. **Production multi-user scheduler behavior was verified with tests plus one hosted scheduler run, but not with multiple real production users.** The deployed workflow run proved authentication and execution; per-user isolation is covered by backend tests.
5. **PostgreSQL concurrency not load-tested:** schema is verified present and the advisory lock ran on startup, but simultaneous cold starts were not stress-tested.
6. **AI semantic matching and RAG are not implemented.** Matching remains deterministic plus optional AI explanation; no embeddings/vector retrieval exist.
7. **Frontend bundle size:** main JS bundle is over 500 kB after minification; route-level code splitting is recommended.

## Next development priorities

1. Add a shared rate-limit store or database-backed login/register throttling and tests for multi-instance behavior.
2. Configure Gmail/Outlook OAuth credentials in Vercel Production, test live connect/sync/disconnect with a dedicated mailbox, and document monitored callback behavior.
3. Add a strict CSRF token flow for cookie-authenticated state-changing requests or explicitly confirm `SameSite=Lax` plus origin checks are sufficient.
4. Load-test concurrent Vercel cold starts against production PostgreSQL and inspect migration lock metrics.
5. Verify scheduled discovery with two or more enabled production users in a controlled test account setup, without touching real user data.
6. Optionally add semantic job-to-profile matching using embeddings with a real retrieval path and tests; label it RAG only if retrieved context is actually supplied to the LLM.
7. Reduce frontend bundle size with route-level code splitting and add production smoke checks/alerts.

## Recent commits

- `738ad72` — Process scheduled discovery for all users and harden auth and database startup
- `41c1a0b` — Add final production handoff and verified scheduler status
- `f30f03b` — Enforce secure session cookies in production
- `258b11f` — Fix tracker filter reset and add real-backend UI QA
- `1ae32d2` — Add email-synced external applications, complete tracker, and automation sync

---

## MERN migration status (branch `feature/mern-migration`, NOT cut over)

> The production status above describes the legacy FastAPI + PostgreSQL app and remains authoritative. Nothing below changes production.

- **Branch:** `feature/mern-migration` (independent MERN app under `mern/`; `main` untouched).
- **Implemented:** Express + TypeScript API, Mongoose models, auth/session/CSRF/rate limits, job discovery/search/saved searches, deterministic matching + free-only AI router (Gemini/OpenRouter/Ollama/LiteLLM), resume workspace, application tracker + CSV, Gmail/Outlook read-only OAuth + sync/classification/review queue, automation + BullMQ workers + execution locks, Socket.IO user-scoped realtime, PostgreSQL→MongoDB migration CLI (read-only dry-run default), Docker/Compose, Render staging blueprint, migration-specific GitHub workflow, React TypeScript frontend port.
- **Tests (local):** backend 40 Vitest tests passing across 5 files (unit, API, migration, mocked providers, legacy-vs-MERN AI parity), backend typecheck/build passing; frontend 8 Vitest tests passing, ESLint/typecheck/build passing.
- **AI parity:** legacy prompts, model identifiers, five providers, free-only policy, retries/fallbacks, budgets/quotas, cache and failure messages compared against Python-generated golden fixtures on identical inputs (`docs/mern/AI_PARITY.md`); live provider calls remain a staging gate.
- **Migration:** tested on synthetic data + in-memory Mongo (idempotency/validation/legacy password rehash). Not run against real legacy PostgreSQL data; production DB untouched.
- **Staging deployment:** blocked — no Render/MongoDB Atlas/Redis/provider credentials available; see `docs/mern/DEPLOYMENT_AND_STAGING.md`.
- **Playwright E2E / live provider calls / Redis worker run:** not executed in this environment; clearly listed as limitations in `docs/mern/FEATURE_PARITY.md`.
- **Docs:** `docs/mern/README.md` and linked architecture/schema/API/parity/audit/migration/deployment docs.
- **Cutover:** not performed; requires explicit owner approval.

