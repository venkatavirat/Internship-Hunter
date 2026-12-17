# Internship Hunter — Final Project Status

Last updated: 2026-12-17

This is the authoritative handoff document for the Internship Hunter project. It replaces the earlier root-level status file and records the final verified state.

## Current production state

- **Latest code on `main`:** `f30f03b` (`Enforce secure session cookies in production`), pushed to `origin/main`.
- **Production URL:** `https://internship-hunter-jet.vercel.app`
- **Latest production deployment:** `https://internship-hunter-de81pzx3e-vvenkatavirat-1131s-projects.vercel.app` — `Ready`, alias updated to the production URL. This redeploy applied the production `AUTOMATION_SECRET`.
- **Health check after redeploy:** `GET /api/health` returned `200` with `env=production`.
- **Public access checks:** `/api/auth/status` returns `200` with demo login disabled; protected routes return `401` without authentication.
- **Hosted scheduler verification:** GitHub Actions workflow run `50096617706` (`workflow_dispatch`, commit on `main`) completed with conclusion `success`.
  - Job: `run-discovery` — `success`.
  - Step `Trigger automation run` — `success` (authenticated to `/api/automation/run`).
  - Step `Trigger scheduled email sync` — `success` (authenticated to `/api/emails/sync-scheduled`).
  - Run URL: `https://github.com/venkatavirat/Internship-Hunter/actions/runs/50096617706`
- No secrets are recorded in this document. No production user data was changed, and no external application was submitted.

## Completed features

1. **Public job discovery:** Remotive, Arbeitnow, and Jobicy adapters; normalized listings; cross-source deduplication; keyword search, role suggestions, filters (source, location, country, skills, work mode, category, stale inclusion), sorting, pagination, and saved searches.
2. **Job Fit and AI intelligence:** deterministic weighted matching with explicit score breakdowns, required/preferred skill gaps, eligibility concerns, confidence labels, and cached results. AI is optional and free-only; the app falls back to deterministic results when AI is unavailable. AI cannot change deterministic scores.
3. **Profile and resume workspace:** per-user profile, PDF/DOCX/TXT resume extraction, scanned-PDF detection, resume version history, diff/restore, previews, and profile-only PDF/DOCX exports.
4. **Complete Application Tracker:** 11 lifecycle statuses plus legacy statuses; all requested fields; table and Kanban views; search, stage/company/source/date filters; sorting; pagination; detail view with edit, delete confirmation, full status/update timeline, linked email timeline, follow-ups/overdue tracking, real database statistics and conversion rates, manual entry, CSV import with preview/validation/duplicate detection, and normalized-URL duplicate protection.
5. **External applications and read-only email sync:** Gmail API and Microsoft Graph OAuth 2.0 with read-only scopes, multiple accounts per user, one-time user-bound state, Fernet-encrypted tokens, refresh/expiry handling, disconnect/revoke, deterministic regex classification/extraction, job-alert/newsletter/promotion filtering, high-confidence auto-create/advance, medium-confidence review queue with accept/dismiss/reassign/correct, duplicate protection, and no email content sent to AI providers.
6. **Human-reviewed automation:** discovery/evaluation runs that stage roles in a per-user review queue for explicit approve/dismiss; pause, resume, emergency stop, schedule controls, run history, logs, duplicate-run prevention, and scheduled email sync with per-user enable/frequency, incremental cursors, retry/rate-limit handling, and sync history.
7. **Authentication and isolation:** HTTP-only session cookies (`ih_session`), PBKDF2 password hashes, hashed session tokens, session expiry/revocation, demo login disabled in production, user-scoped data access across profile, resume, saved searches, tracker, automation, and email routes. Session cookies are always `Secure` when `APP_ENV=production`.

## Architecture

- **Frontend:** React 19, Vite 6, React Router 7, Phosphor Icons, custom CSS (`frontend/src`). Tabs route through `?tab=`. API calls use a credentialed fetch wrapper in `frontend/src/api.js`; workspace state lives in `frontend/src/hooks/useDashboardState.js`.
- **Backend:** Python FastAPI, Pydantic, SQLAlchemy 2, Uvicorn (`backend/app`). Routers are mounted under `/api`; service modules hold job discovery, matching, analysis, resume, automation, email sync, token encryption, and auth logic.
- **Database:** SQLite locally (`data/internship_hunter.db`); PostgreSQL in production via `POSTGRES_URL`/`DATABASE_URL` with psycopg v3 and server-side prepared statements disabled for pooled connections. Startup `init_db()` creates new tables and applies additive, idempotent column/index migrations. Existing data is preserved.
- **AI routing:** backend-only, free-first, with a hard zero-paid ceiling. Gemini direct is configured in production; unavailable providers fall back to deterministic logic.
- **Deployment:** Vercel Services (`vercel.json`) with separate `web` (Vite) and `api` (FastAPI) services and `/api` rewrites.
- **Scheduling:** `.github/workflows/scheduled-discovery.yml` runs daily and on manual dispatch. It calls `/api/automation/run` and `/api/emails/sync-scheduled` with `X-Automation-Secret`, validates responses, and fails on unsuccessful runs or any non-zero `submitted` count.

## Production configuration

Stored in Vercel Production (values hidden):

- Core: `APP_ENV=production`, `DB_AUTO_CREATE=true`, `FRONTEND_ORIGINS`, `VITE_API_BASE=/api`, PostgreSQL/Supabase connection variables (`POSTGRES_URL` and related).
- AI: `AI_PROVIDER_MODE`, Gemini model/fallback settings, `GEMINI_API_KEY`, timeout/budget settings.
- Email: `EMAIL_TOKEN_ENCRYPTION_KEY`, `OAUTH_REDIRECT_BASE=https://internship-hunter-jet.vercel.app`.
- Scheduler: `AUTOMATION_SECRET` added to Production and matching GitHub repository secrets configured:
  - `APP_URL=https://internship-hunter-jet.vercel.app`
  - `AUTOMATION_SECRET` (same generated value as Vercel Production; never logged or committed)
- Not configured: Gmail/Outlook OAuth client credentials.

GitHub repository secrets are set. The workflow run above proves the production backend accepts the scheduler secret and both scheduled endpoints respond successfully.

## Verification results

- **Backend:** `python -m compileall -q app tests scripts` passed; `python -m pytest -q` → **92 passed** (12 non-failing deprecation/SQLite reflection warnings).
- **Frontend:** `npm run lint` passed; `npm run build` passed (large-bundle advisory only).
- **Browser UI QA:** `frontend/tests/tracker-email-qa.spec.js` ran against the real test backend on a temporary SQLite database → **1 passed (33.4s)**. It covers tracker empty state, add/edit/delete, table/Kanban views, search/filter/sort/pagination, detail timeline, follow-ups, CSV preview/import validation and duplicates, email review queue accept/dismiss, linked email display, responsive overflow at 390px and 768px, and zero browser console errors, page errors, or failed network requests in that run. The test-only email fixture lives in `backend/e2e_server.py` and is not mounted in production.
- **UI bug fixed:** Clear filters now stays visible when active filters return zero results (`258b11f`).
- **Security fix:** Production session cookies are always marked `Secure` even when `SESSION_COOKIE_SECURE` is unset (`f30f03b`), with a regression test.
- **Migration safety on temp copy:** On a temporary copy of the local SQLite database, `init_db()` ran three times; `PRAGMA integrity_check` returned `ok`; existing row counts stayed unchanged (`job_listings=832`, `applications=3`, `users=3`, `match_results=45`, `profiles=4`, `resume_versions=0`, `saved_searches=0`); new tables `application_events`, `email_accounts`, `email_oauth_states`, `email_messages`, `email_sync_runs` and new application columns were present. The real local database was not modified.
- **Hosted scheduler:** GitHub Actions run `50096617706` succeeded, including authentication to both production scheduler endpoints.

## Remaining blockers

1. **Gmail/Outlook OAuth credentials:** `GMAIL_CLIENT_ID`/`GMAIL_CLIENT_SECRET` and `OUTLOOK_CLIENT_ID`/`OUTLOOK_CLIENT_SECRET` are not configured, and callback URIs are not registered with Google Cloud/Microsoft Entra. Live mailbox connection and sync are unverified; provider buttons remain disabled in the UI. OAuth state, token encryption, parsing, sync, refresh, review, and disconnect flows are covered by deterministic tests with mocks.
2. **Multi-user scheduled discovery:** When called with the scheduler secret, discovery runs for one user only — the owner of the most recently updated automation settings. It does not loop over every user with automation enabled. Scheduled email sync already loops over all eligible users.
3. **Production PostgreSQL migration verification:** Migrations were verified on a temporary SQLite copy and the SQL was reviewed for PostgreSQL compatibility, but the live production PostgreSQL schema and migration run were not inspected or exercised with production credentials. Concurrent serverless cold-start migration races are also not guarded by a database lock.
4. **Login rate limiting:** `/api/auth/login` and `/api/auth/register` have no rate limit or account lockout. Add rate limiting before opening registration to untrusted public traffic.

Additional gaps: authenticated production flows were not manually exercised with a real user account; hosted workflow content was verified by step status, not by inspecting the full API response body; live upstream job-source availability can vary.

## Exact next development priorities

1. **Verify production PostgreSQL migration safely.** Inspect the production schema read-only, confirm new tables/columns/indexes exist, and add a migration lock or serialized startup guard if concurrent cold starts remain a risk.
2. **Add login and registration rate limiting** with clear 429 responses and tests, without breaking local development.
3. **Extend scheduled discovery to all enabled users.** Iterate per-user settings with schedule frequency/timezone checks, per-user duplicate-run protection, bounded work, and tests for multiple users and disabled/paused accounts.
4. **Configure and test live Gmail/Outlook OAuth in a staging or test mailbox.** Add client credentials, register callback URIs, test connect/sync/disconnect, and keep provider credentials out of the repository.
5. **Run an authenticated production smoke pass** with a dedicated non-destructive test account once credentials are handled by the owner, then consider adding automated health and scheduler alerts.
6. **Optional fit-and-finish:** reduce the frontend bundle size with route-level code splitting and add deployment smoke checks.

## Commit history (recent)

- `f30f03b` — Enforce secure session cookies in production
- `258b11f` — Fix tracker filter reset and add real-backend UI QA
- `3fc6212` — Document external applications, tracker, and email automation verification
- `1ae32d2` — Add email-synced external applications, complete tracker, and automation sync
