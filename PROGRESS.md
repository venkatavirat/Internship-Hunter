# Progress Log

## 2026-04-10 — Repository audit (initial)

### Inspected

- `PROJECT.md` and `PROGRESS.md` were empty; `backend/` and `frontend/` were empty.
- Present files: `config/config.yaml`, `.env` (local secrets, gitignored), `.gitignore`.
- Runtime: Python 3.14.0, Node 24.18.1, npm 11.16.0, Git 2.53.0, FastAPI 0.168.0, Uvicorn 0.43.0, SQLAlchemy 2.0.51, LiteLLM 1.113.4, pdfplumber available.
- `.env` key names were inspected only; values were never printed.

### Findings

- The project was effectively unstarted: no application code, manifests, schema, or tests.
- `config/config.yaml` used `gemini/gemini-3.8-flash` as primary and an NVIDIA NIM model as fallback.

### Live provider verification (secrets redacted)

- `gemini/gemini-3.5-flash-lite`: success.
- `gemini/gemini-3.1-flash-lite-preview`: success.
- `gemini/gemini-3.1-flash-lite`: success.
- `gemini/gemini-3.8-flash`: timeout/unstable.
- `gemini/gemini-flash-latest`: 503 high demand at test time.
- NVIDIA NIM candidates: 403/404/410 for the configured key.

### Decisions

- Use verified free Gemini flash-lite models; do not use NVIDIA NIM or unstable Gemini models.
- Keep provider keys in the backend only.
- Use free public APIs Remotive and Arbeitnow for job discovery and local PDF parsing with pdfplumber.

## 2026-04-10 — Foundation built

### Config and security

- Updated `config/config.yaml` to the verified Gemini models.
- Added `.env.example` with blank secret values.
- Hardened `.gitignore` for `.env`, local DBs, Python caches, and frontend build output.

### Backend

- Built FastAPI app with SQLite persistence, CORS, health check, profile, job search, analysis, resume assist, resume extraction, and application tracker CRUD.
- Added AI service with structured JSON extraction, safe errors, provider fallback, timeout, and retry handling.
- Added DB engine configuration that creates the SQLite parent directory automatically.

### Frontend

- Built React/Vite UI with Discover, Analyze Match, Resume Assist, Tracker, and Profile tabs.
- Added `/api` dev proxy, loading/error/empty states, form validation, and per-action busy states.

### Initial tests

- Backend tests: 6 passed.
- Frontend build passed.
- Real job search and direct Gemini smoke checks succeeded.
- Browser E2E was not yet automated.

### Known issues at that point

- LiteLLM proxy CLI startup was not verified; direct Gemini fallback worked.
- NVIDIA NIM remained unusable and unused.
- No git repository existed.

## 2026-12-14 — Hardening and final verification

### Backend changes

- Reworked `ai_service.py`:
  - explicit timeout and retry logic for transient provider failures;
  - Gemini header-based key transport (keys never in URLs);
  - configured fallback model chain;
  - optional LiteLLM path enabled only when configured;
  - secret redaction before logging or returning provider errors.
- Added strict Pydantic validation/length limits to profile, analysis, resume, and application payloads; added `SkillGapItem` for typed skill-gap responses.
- Added `GET /api/applications/{id}` and fixed conflict with the list route.
- Added optional single-user Basic auth in `backend/app/auth.py`. The 401 response deliberately omits `WWW-Authenticate` so the SPA can show its own modal instead of a native browser dialog.
- Health endpoint now reports non-secret AI mode/provider fields.
- CORS allows configurable origins and the `Authorization` header.
- `httpx` access logs are suppressed to avoid outbound URL leakage.
- Added transport retries to `backend/scripts/smoke_api.py`.

### Frontend changes

- API client adds request timeouts, consistent error normalization, and Basic credential support.
- Added sign-in modal for authenticated deployments.
- Added auth-generation guard so stale unauthorized responses from initial page load cannot re-open the modal after sign-in.
- Added input validation and per-action busy/disabled states for search, analysis, resume assist, saving jobs, and tracker updates.
- Added empty state before first search and safe profile/resume prefill handling.
- Fixed a React hook naming issue found by ESLint.
- Final `npm run lint` and `npm run build` completed cleanly.

### Automated tests

- `cd backend; python -m pytest -q` → **17 passed**.
- `RUN_LIVE_AI_TESTS=1 python -m pytest -q -k live_gemini` → **1 passed, 16 deselected**.
- `python -m compileall -q app tests` → clean.
- `npm run lint` → clean.
- `npm run build` → production build succeeded.
- New backend coverage includes:
  - resume-assist success and AI-error handling;
  - AI 503 behavior for analyze and resume;
  - JSON extraction for plain and fenced output;
  - transient retry helper;
  - secret redaction;
  - missing-provider error;
  - optional Basic auth protection and secret-free health response;
  - application CRUD/get and validation.

### Real API smoke

- `backend/scripts/smoke_api.py` passed against a running backend with real free Gemini calls and real public job results.
- Recorded output included:

```text
INFO ai_mode=gemini_direct
INFO jobs=3
INFO analysis_model=gemini/gemini-3.5-flash-lite(direct) score=90
INFO resume_model=gemini/gemini-3.1-flash-lite-preview(direct)
SMOKE OK
```

- A later rerun encountered transient local loopback connection resets while starting/stopping temporary servers; transport retries were added. The final browser E2E below is the authoritative end-to-end verification.

### Browser E2E

- Selenium with headless Chrome verified the complete workflow with auth enabled:

```text
PASS app loads
PASS sign-in modal accepts credentials
PASS profile save + reload persists
PASS job discovery returns 20 listings
PASS listing opens in analysis tab
PASS analysis shows score=30, strengths, gaps, recommendations
PASS job saved to tracker
PASS tracker status and notes update
PASS resume upload extracts text
PASS resume assistance returns truthful suggestions
PASS no severe browser console errors
E2E OK
```

- The script re-authenticates after refresh because credentials are intentionally memory-only.
- Expected initial 401 console entries are filtered when auth is enabled; all other severe console errors fail the test.

### Security checks

- `.env` remains gitignored and was not printed or modified.
- `.env.example` and `frontend/.env.example` contain no keys.
- Secret-pattern scan over source/docs (excluding `.env`, lockfiles, binaries, and build output) → clean.
- A fake key-like string in a redaction test fixture was replaced so the scan stays clean.
- No commit, push, account creation, or deployment was performed; there is no git repository in the workspace.

### Final state

- All requested workflows are implemented and verified.
- `PROJECT.md` contains the final architecture, features, commands, env vars, test results, limitations, and free deployment guidance.
- Remaining limitations are documented in `PROJECT.md`: free-tier quotas, optional/unverified LiteLLM proxy, local SQLite scope, memory-only sign-in, and advisory AI output.

## 2026-12-14 — Frontend routing and Vercel readiness documentation

### Documentation and configuration only

- Updated `README.md` to describe BrowserRouter routes `/`, `/app`, `/privacy`, `/terms`, and custom 404, plus local dev vs Vercel behavior.
- Updated `PROJECT.md` to reflect Vercel Services configuration, Postgres-vs-SQLite persistence, backend env additions (`DB_AUTO_CREATE`, `AI_TOTAL_BUDGET_SECONDS`), auth/origin requirements for public deployments, and a deployment checklist. Historical test/smoke/E2E results remain labeled as previously verified; no new tests were run by this update.
- Added `vercel.json` with `web` (Vite) and `api` (FastAPI module-level app) services, top-level `/api` rewrites to the API service, catch-all rewrite to the web service, and a web service-level SPA rewrite to `/index.html`.
- Updated `.env.example` with `DB_AUTO_CREATE`, `AI_TOTAL_BUDGET_SECONDS`, Postgres DSN guidance, Vercel origin guidance, and production auth notes using names/placeholders only.
- Updated `frontend/.env.example` to state `VITE_API_BASE` is optional, build-time only, and `/api` is correct for Vercel and local dev.
- Did not create `pyproject.toml`: the service entrypoint in `vercel.json` is sufficient, and an optional `[tool.vercel]` entry is not required.

### Verification and decisions

- No deployment, provisioning, commit, push, git initialization, or live status change was performed.
- No tests were run for this documentation/config update; prior verification results in `PROJECT.md` are unchanged.
- Deployment remains pending user authorization. Need user input before acting on: Vercel project/account, durable Postgres provider/DSN, schema strategy (`DB_AUTO_CREATE=false` plus migrations), deployed Vercel origin for `FRONTEND_ORIGINS`, and Basic auth credentials.

## 2026-12-15 — Full-stack activation and tracker fix

### Root causes fixed

- `TrackerPanel` called `setApps`, but `useDashboardState` did not return it; every notes keystroke threw `setApps is not a function` and the controlled input reverted. The hook now returns `setApps`.
- The Selenium script appended to persisted profile fields on repeated runs; native email validation then blocked form submission. The script now clears fields before filling them.
- `loadApps()` gained a silent mode so a failed background PATCH refresh no longer replaces the tracker with a skeleton and remounts inputs.
- Job search now returns `warnings` when Remotive or Arbeitnow fail; Discover shows an informational banner instead of presenting an outage as “no results”.
- `pip install -r requirements.txt` failed on Vercel because `litellm` conflicted with pinned `pydantic-settings`/`pyyaml`. LiteLLM moved to `backend/requirements-litellm.txt`; the app only uses it over HTTP. Python 3.12 is pinned for the service.
- Gemini timeout/budget defaults and Vercel env values were reduced to 20/25 seconds to fit serverless execution.

### Provisioning and deployment

- Linked the repo to the existing `internship-hunter` Vercel project and changed its Root Directory from `frontend` to the repository root so root-level `vercel.json` Services apply.
- Provisioned a free Supabase Postgres resource under the account’s existing Marketplace installation without reading or printing credentials.
- Added backend support for injected `POSTGRES_URL`, explicit `init_db.py` schema bootstrap, non-secret production env vars, and kept all secrets backend-only.
- A Services build was triggered from commit `ad7560f`; it built both services but failed on the dependency conflict described above. The corrected build from commit `0ca5959` reached `READY`.
- With the user’s approval, the existing gitignored local Gemini key was added to Vercel as a backend-only secret for all environments. The value was streamed from `.env` and was never printed, committed, or exposed in frontend code.
- A final production redeploy was created so the Gemini secret was injected into the runtime.

### Live startup fix

- The first live `/api/health` call reached the FastAPI service but returned `FUNCTION_INVOCATION_FAILED`. Runtime errors showed SQLAlchemy/psycopg rejecting the Supabase Marketplace URL’s vendor-only `supa` query option.
- `_normalize_db_url()` now removes known vendor-only query markers (`supa`, `pgbouncer`) while preserving driver-compatible options such as `sslmode`. A regression test covers this normalization.

### Verification

- Backend: 19 tests passed after the live startup fix.
- Frontend: lint and production build passed.
- Browser E2E: full workflow passed with real job APIs and real Gemini analysis/resume responses, including tracker note persistence after a tab round-trip and no severe browser console errors.
- Live API verification is in progress after the database URL normalization fix.


## 2026-12-15 — Automation, PDF, deployment, and final verification

### Implemented

- Added persistent job/automation tables and API routes: status, settings, run, pause, resume, and stop.
- Added a safe discovery → dedupe → AI evaluation → manual-review pipeline with preference filters, daily cap, and emergency stop.
- Added the dashboard Automation panel and tracker statuses for manual-review/failed items.
- Added a tailored resume PDF endpoint backed by local `fpdf2` generation and a frontend download button.
- Added an optional GitHub Actions scheduled discovery trigger that requires repository secrets `APP_URL` and `AUTOMATION_SECRET`.
- Added a local mock application site and Playwright script; no real employer application is submitted.

### Fixes

- Fixed the automation test fixture shape (`SimpleNamespace` instead of raw dicts) so the discovered jobs match the service contract.
- Removed accidental UTF-8 BOMs from `requirements.txt`, `.env.example`, and new source files after a Vercel build parse failure.
- Hardened PDF generation against long text and non-latin-1 characters after a production `500`; the endpoint now returns `200 application/pdf`.
- Fixed production startup failures caused by psycopg3 `DuplicatePreparedStatement` on the pooled Supabase connection by disabling server-side prepared statements in `backend/app/db.py`; added a regression test.

### Verification evidence

- Backend: `python -m pytest -q` → **22 passed**.
- Frontend: `npm run lint` clean; `npm run build` succeeded.
- Selenium E2E with backend on `:8000` and frontend on `:5173`:
  `PASS app loads`, `PASS profile save + reload persists`, `PASS job discovery returns 20 listings`, `PASS listing opens in analysis tab`, `PASS analysis shows score=35, strengths, gaps, recommendations`, `PASS job saved to tracker`, `PASS tracker status and notes update`, `PASS resume upload extracts text`, `PASS resume assistance returns truthful suggestions`, `PASS no severe browser console errors`, `E2E OK`.
- Mock Playwright: `RESULT: Application submitted`.
- Production via `vercel curl`: health OK (`gemini_direct`, `auto`), real job search, real Gemini analyze/resume responses, tailored PDF `200 application/pdf` with `%PDF` header, profile save/load, application create → PATCH → GET → DELETE persistence, automation settings/run/pause/resume/stop, and SPA deep links `/`, `/app`, `/privacy`, `/terms` all `200`.
- Real NVIDIA provider path: production was temporarily set to `AI_PROVIDER_MODE=nvidia`; runtime logs confirmed real NVIDIA model attempts failed with the configured key and Gemini fallback succeeded. The setting was restored to `auto` and redeployed.
- Deployment protection metadata still reports `vercel_authentication`.

### Status and limitations

- Commits `5f96ee3`, `e76929a`, `0e600bf`, and the prepared-statement fix were pushed to `origin/main`.
- Latest production alias: `https://internship-hunter-jet.vercel.app`; the verified deployment was `READY` with `vercel_authentication` protection.
- No real external application was submitted. No CAPTCHA/OTP/login/anti-bot control was bypassed.
- No free cloud browser worker is claimed; GitHub Actions scheduling has not been observed running and remains dependent on repository secrets.
- Gemini is the verified working AI provider. NVIDIA is wired but unusable with the currently configured key/models. LiteLLM remains optional and unverified.

## 2026-12-17 — External Applications, Complete Tracker, Email Sync & Automation

### Implemented

- Read-only Gmail API and Microsoft Graph OAuth 2.0 connections with multiple accounts, one-time user-bound state, Fernet-encrypted token storage (`EMAIL_TOKEN_ENCRYPTION_KEY` required in production; gitignored local key fallback in development), token refresh/expiry, disconnect/revoke, and truthful provider/encryption readiness status.
- Deterministic email classifier/extractor (no email content sent to AI) for confirmations, received acknowledgements, assessments, interviews/rescheduling, shortlists, offers, rejections, information requests and updates; job alerts/newsletters/promotions ignored. High-confidence auto-create/link with non-regressing status advancement; medium-confidence review queue with accept/dismiss/reassign/correction; low-confidence ignore; dedupe by provider message ID and Message-ID/content hash across accounts; linked email timelines.
- Complete tracker: extended fields, 11 statuses plus legacy statuses, history events, table/Kanban views, search/status/company/source/date filters, sort, pagination, detail/edit/delete confirm, follow-ups/overdue, real DB statistics/conversion rates, CSV preview/validation/duplicate detection/import.
- Scheduled email sync with incremental cursors, retry/rate-limit handling, duplicate-run locks, sync run history/errors/timestamps, per-user enable/frequency controls and manual sync; GitHub Actions external cron now calls both `/api/automation/run` and `/api/emails/sync-scheduled` with `X-Automation-Secret`.
- Additive-only migrations: new tables `application_events`, `email_accounts`, `email_oauth_states`, `email_messages`, `email_sync_runs`; new columns on `applications` and `automation_settings`.

### Verification

- Backend: `cd backend && python -m compileall -q app tests && python -m pytest -q` → **91 passed** (83 existing + 8 lifecycle tests in `tests/test_lifecycle.py`).
- Frontend: `cd frontend && npm run lint && npm run build` → lint clean, build succeeded (large-chunk advisory only).
- Real DB migration check on a temporary copy only: `init_db()` × 3, `integrity_check=ok`, row counts unchanged (`job_listings=832`, `applications=3`, `users=3`, `match_results=45`, `profiles=4`, `resume_versions=0`, `saved_searches=0`), all new tables/columns present.
- Production: commit `1ae32d2` pushed to `origin/main`; Vercel auto-deployed and was verified `Ready`. Added Production-only `EMAIL_TOKEN_ENCRYPTION_KEY` and `OAUTH_REDIRECT_BASE=https://internship-hunter-jet.vercel.app`, then redeployed (`dpl_8UE4WwkcZ6GSNagPc4uJWsKJ2By6`, Ready).
- Production smoke: `/api/health` 200, `/api/auth/status` 200, `/api/jobs/suggestions?q=intern` 200 with existing job records, `/` 200, new bundle contains `Kanban`/`Import CSV`, and unauthenticated `/api/emails/overview`, `/api/emails/status`, `/api/emails/sync-scheduled`, `/api/applications/import` return 401 (live and auth-protected).

### Limitations

- Live Gmail/Outlook connection is blocked by missing OAuth client credentials (`GMAIL_CLIENT_ID`/`GMAIL_CLIENT_SECRET`, `OUTLOOK_CLIENT_ID`/`OUTLOOK_CLIENT_SECRET`). Provider exchange/fetch/refresh/revoke and parsing are verified with deterministic mocks and synthetic emails, not real mailboxes.
- Authenticated production queries to new tables and live PostgreSQL schema inspection were not performed; existing public job data and startup/routing were verified. No production user credentials were used.
- Existing Playwright suite was not rerun; UI changes were verified by lint, production build, production bundle presence and API smoke, not a browser walkthrough.
- No paid services added; no real external applications submitted.
