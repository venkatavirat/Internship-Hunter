# Internship Hunter Handoff

> Handover snapshot prepared for Claude Code (Claude Free) and Google Antigravity.
> No application source code was changed for this handoff. No fixes, reverts, commits, pushes, or deploys were performed.

## 1. Project overview and technology stack

- **Project:** AI Internship Hunter / Internship Hunter 2.0 (local-first internship discovery, profile/resume, matching, tracking, automation workspace).
- **Frontend:** React 19 + Vite 6, React Router 7, Phosphor Icons, plain CSS (`frontend/`). ESLint configured.
- **Backend:** FastAPI + Pydantic + SQLAlchemy + SQLite by default (`backend/app`), Uvicorn. Optional PostgreSQL via `DATABASE_URL`.
- **AI:** Backend-side Gemini provider wrapper (`app/services/ai_service.py`, `analysis_service.py`, `ai_usage.py`, `ai_policy.py`). Keys stay server-side.
- **Job sources:** Public adapters for Remotive, Arbeitnow, Jobicy (`app/services/job_sources/*`), normalized/stored in DB.
- **Docs/tests:** `README.md`, `PROJECT_STATUS.md`, `FEATURE_ACCEPTANCE.md`, `PROGRESS.md`, `PROJECT.md`; pytest backend tests (`backend/tests/test_api.py`).

## 2. Architecture and important directories

- `frontend/src/` - SPA.
  - `api.js` - API client (`/api` base), currently Basic-auth header + `AuthRequiredError` on 401.
  - `hooks/useDashboardState.js` - main dashboard state/actions (search, profile, analyze, resume, tracker, automation, AI status).
  - `pages/` - `LandingPage.jsx`, `DashboardPage.jsx`, `dashboard/*Panel.jsx`.
  - `components/AuthModal.jsx` - username/password modal (Basic-auth style).
- `backend/app/` - FastAPI app.
  - `main.py` - app factory, CORS, router wiring.
  - `config.py` - env settings (`.env` loaded from repo root).
  - `db.py` - engine/session, additive schema helpers, startup init/seed hook.
  - `auth.py` - auth dependencies (session-cookie + legacy Basic compatibility + local no-auth fallback helpers).
  - `routers/` - `health`, `jobs`, `profile`, `analyze`, `resume`, `applications`, `automation`, `ai`; **untracked WIP:** `auth.py`, `admin.py`.
  - `services/` - job discovery/matching/analysis/resume/automation/AI services; **untracked WIP:** `auth_service.py`.
  - `models/` - SQLAlchemy models/schemas; **untracked WIP:** `auth_schemas.py`.
- `data/` - local SQLite DB and local artifacts (gitignored). **Contains real local data; do not delete/reset.**
- `scripts/` - helper scripts (e.g. `run_automation.py`).
- `config/config.yaml` - AI/free-tier configuration.

## 3. Features and current status

| Feature | Status (this workspace) | Evidence / notes |
|---|---|---|
| Job Discovery (search/filter/save listing/track) | **Partially working by code; currently regressed by uncommitted auth wiring** | `backend/app/routers/jobs.py` has no auth dependency and search logic exists. But `backend/app/main.py` currently includes `jobs.router` with `dependencies=protected` (`require_authenticated_user`), which would gate `/api/jobs/search` and conflict with "public Job Discovery without login". Frontend Discover panel/state still present. |
| Authentication/login | **Incomplete / inconsistent (uncommitted WIP)** | Session-cookie auth endpoints/services/models added (`/api/auth/register|login|logout|me`, `User`/`UserSession`) but frontend still uses Basic `Authorization` header + credential modal (`frontend/src/api.js`, `AuthModal.jsx`, `useDashboardState.js`) and does not use cookie session flow. `require_authenticated_user` enforces auth when `auth_seed_local_dev`/legacy auth is configured; config currently sets `auth_seed_local_dev=False`. |
| Demo account configuration | **Partial / not handoff-ready** | `auth_service.py` can seed local dev users and writes `data/dev_seed_credentials.txt` (gitignored). Local `data/dev_seed_credentials.txt` exists and DB contains seeded users (`admin@internshiphunter.local`, `user@internshiphunter.local`, plus `test2@example.com`). **Do not expose or commit credentials.** Repeatable/safe demo-login flow is not wired end-to-end with current frontend. |
| Job Fit analysis (`/api/analyze`) | **Backend endpoint exists; auth/UX integration unclear in WIP state** | `routers/analyze.py` accepts request and calls `analysis_service.analyze_job`; no user scoping. Router is currently protected by global auth dependency in `main.py`. Frontend Analyze panel still calls `/analyze`. Not verified in current dirty worktree. |
| Profile management | **WIP, partially refactored** | `routers/profile.py` now uses `require_authenticated_user` and per-user profile/extra rows. Frontend profile UI exists. Compatibility with no-auth/local/demo flow not verified after auth refactor. |
| Application tracking | **WIP, partially refactored** | `routers/applications.py` now scopes by `current_user.id`. Model includes `user_id`. Frontend tracker exists. Not verified in current dirty worktree. |
| Resume features (extract/assist/download/versions) | **Likely broken/inconsistent in current WIP** | `routers/resume.py` still uses old `auth_or_automation_secret`/`security` pattern and `get_or_create_profile(db)` without user; but `automation_service.get_or_create_profile` now requires `user_id` and match/profile ownership assumptions changed. `main.py` also protects resume router globally. Needs reconciliation. |
| Automation | **Likely broken/inconsistent in current WIP** | `routers/automation.py` still uses old `require_app_auth`/`auth_or_automation_secret` signatures; `auth.py` signatures changed (request/db-aware). `main.py` does not apply global protected deps for automation (router handles its own), but router/dependency mismatch is a risk. |
| AI integrations/status | **Present, not re-verified in dirty worktree** | AI routes/services/config remain; `/api/ai/status` exists. No fresh verification after uncommitted auth changes. |

**Verified facts (from earlier clean single-user state, before current uncommitted auth work):** backend pytest passed (`62 passed, 10 warnings`), frontend lint passed, frontend build passed, and public endpoints (`/api/health`, `/api/jobs/search`, `/api/profile`, `/api/applications`) returned 200 without login. These results are **stale for the current dirty worktree**.

## 4. How to run frontend and backend (Windows PowerShell)

Run from repo root: `C:\Users\virat\Desktop\Internship-Hunter`

### Backend

```powershell
cd C:\Users\virat\Desktop\Internship-Hunter
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r backend/requirements.txt
# Ensure .env exists (copy .env.example if needed) and do NOT commit it.
cd backend
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

- API: `http://127.0.0.1:8000/api/health`
- OpenAPI: `http://127.0.0.1:8000/docs`

### Frontend

```powershell
cd C:\Users\virat\Desktop\Internship-Hunter\frontend
npm install
npm run dev
```

- Vite dev server: `http://127.0.0.1:5173` (proxy `/api` -> `http://127.0.0.1:8000` by default)

## 5. Environment variables and setup requirements (placeholders only)

Use `.env` (local only, gitignored). Do not commit secrets. Example placeholders:

```env
APP_NAME=Internship Hunter API
ENV=development
DATABASE_URL=sqlite:///./data/internship_hunter.db
DB_AUTO_CREATE=true

GEMINI_API_KEY=<your-gemini-api-key>
GEMINI_MODEL_FAST=gemini/gemini-2.5-flash-lite
GEMINI_MODEL_SMART=gemini/gemini-2.5-flash

# Legacy optional deployment protection (Basic auth)
APP_ACCESS_USER=<optional-username>
APP_ACCESS_PASSWORD=<optional-password>

# Automation secret for scheduled/non-interactive runs
AUTOMATION_SECRET=<long-random-secret>

# Auth/session (WIP; verify before use)
SESSION_COOKIE_NAME=ih_session
SESSION_TTL_DAYS=14
SESSION_COOKIE_SECURE=false
SESSION_COOKIE_SAMESITE=lax
AUTH_SEED_LOCAL_DEV=false
AUTH_DEV_ADMIN_EMAIL=<local-admin-email>
AUTH_DEV_USER_EMAIL=<local-user-email>
AUTH_DEV_SEED_FILE=./data/dev_seed_credentials.txt
```

Requirements:
- Python 3.x + pip (repo currently used with local Python install).
- Node/npm for frontend.
- No real secrets required for basic local UI/backend startup, but AI features need a valid `GEMINI_API_KEY`.
- Existing local DB is `data/internship_hunter.db` (preserve).

## 6. Authentication architecture and current problems

### Current intended/partially implemented architecture (WIP)
- **Session auth:** `auth_router` (`/api/auth/register|login|logout|me`) uses `auth_service.py` to create users, verify PBKDF2 password hashes, create/revoke hashed session tokens in `user_sessions`, and set/clear cookie (`ih_session`).
- **Role model:** `users.role` supports `user`/`admin`; `admin_router` has `/api/admin/session` guarded by `get_current_admin`.
- **Legacy compatibility:** `auth.py` can map configured Basic credentials (`APP_ACCESS_USER/PASSWORD`) to an admin user for compatibility.
- **User-owned data:** `profiles/applications/saved_searches/resume_versions/automation_* /match_results` have `user_id` columns (migration/additive code in `db.py`/models).

### Current problems / inconsistencies
- **Public discovery gating regression:** `main.py` protects `jobs.router` with `require_authenticated_user`; this would block `/api/jobs/search` (must remain public).
- **Frontend/backend auth mismatch:** frontend uses Basic auth headers + modal credentials (`AuthModal.jsx`, `api.js`, `useDashboardState.js`), not `/api/auth/*` cookie-session flow.
- **No-auth local mode behavior is ambiguous:** `require_authenticated_user` returns 401 when session/legacy auth is configured, else creates/uses a deterministic local user; `config.auth_seed_local_dev` default is `False` but DB has seeded users and seed file exists from prior run.
- **Router dependency signature drift:** `automation.py` and `resume.py` still call old auth helpers (`require_app_auth(credentials)`, `auth_or_automation_secret(x_automation_secret, credentials)`) while `auth.py` now expects request/db-aware signatures.
- **Resume/automation ownership not fully migrated:** resume router uses old profile helper and no user scoping; automation router/service still largely single-tenant.
- **Untracked auth routes not fully integrated:** `auth.py` router/admin router exist but are not consistently wired to frontend UX.
- **Seed credential file exists locally (`data/dev_seed_credentials.txt`, gitignored).** Contains plaintext local dev credentials; do not commit or share.

## 7. Job Fit analysis flow and outstanding issues

### Flow (current code)
1. Frontend Analyze panel (`AnalyzePanel.jsx`) submits `job_description`, `resume_text`, `skills`, `interests` via `api.analyze()` -> `POST /api/analyze`.
2. Backend `routers/analyze.py` validates request (`AnalyzeRequest`) and calls `services.analysis_service.analyze_job()`.
3. `analysis_service` uses AI structured output (`ai_service.generate_structured`) with fallback; computes suitability score/category/matched-missing skills/keyword coverage; optional AI detail merge is best-effort.
4. Response (`AnalyzeResponse`) rendered in Analyze panel; user can save analysis result to tracker.

### Outstanding issues
- **Auth gating mismatch:** analyze route is currently behind global protected dependency in `main.py`; requirement says Job Fit must work when authenticated with demo account, but demo login flow is not end-to-end.
- **No per-user persistence/audit for analysis results** (analysis is computed, not stored except optional tracker note).
- **Stale verification:** no fresh run after uncommitted auth refactor.
- **Potential UX mismatch:** frontend still assumes Basic-auth modal; no explicit "demo account" sign-in path.

## 8. Database information and data-preservation warnings

- **Configured DB (default):** `sqlite:///./data/internship_hunter.db` (`config.py` / `.env`).
- **Local DB present:** `data/internship_hunter.db` (contains existing data). Also local test DB files exist (`test_*.db`, `test_internship_hunter.db`).
- **Observed tables (local DB):** `users`, `user_sessions`, `profiles`, `applications`, `job_listings`, `match_results`, `resume_versions`, `saved_searches`, `automation_*`, AI usage/cache tables etc.
- **Observed data (redacted):** 3 users, 1 profile row, 6 applications, 4 user sessions. Seeded local users exist (`admin@internshiphunter.local`, `user@internshiphunter.local`) plus one test user.
- **Migrations/schema handling:** `db.py` performs additive SQLite column/index adjustments and creates tables via SQLAlchemy metadata; also attempts local-dev auth seed/orphan attachment when enabled.
- **Warnings:**
  - **Do not delete/reset `data/internship_hunter.db` or any `data/` artifacts.**
  - **Do not commit DB files, `.env`, seed credential files, uploads, caches, or virtualenvs.**
  - Uncommitted schema/auth changes may have already interacted with local DB; inspect before running migrations/startup on important data.

## 9. Test results already available

### Stale but recorded (clean single-user state before current uncommitted auth work; from conversation evidence)
- `python -m pytest -q` (backend): **62 passed, 10 warnings**.
- `npm run lint` (frontend): **passed**.
- `npm run build` (frontend): **passed**.
- Manual API smoke (earlier clean state): `GET /api/health`, `/api/jobs/search?q=python&limit=5`, `/api/profile`, `/api/applications` returned **200** without login.

### Current dirty worktree
- **No fresh test/lint/build/run verification executed for this handoff** (per instruction to stop implementation and avoid risky changes).

## 10. Current Git branch, latest commit, and uncommitted changes

- **Branch:** `main` (tracking `origin/main`).
- **Latest commit:** `f7032d4` (`2026-12-16 18:22:19 +0530`) - `Complete Internship Hunter 2.0 discovery redesign`.
- **Recent commits:** `f7032d4`, `7c74f08`, `e724d11`, `7b69eac`, `aec488f`, `557bedf`, `0d52c51`, `177b8b5`.
- **Uncommitted changes (tracked):**
  - `M backend/app/auth.py`
  - `M backend/app/config.py`
  - `M backend/app/db.py`
  - `M backend/app/main.py`
  - `M backend/app/models/db_models.py`
  - `M backend/app/routers/analyze.py` (minor)
  - `M backend/app/routers/applications.py`
  - `M backend/app/routers/jobs.py` (minor)
  - `M backend/app/routers/profile.py`
  - `M backend/app/services/match_service.py`
- **Untracked files (code):**
  - `backend/app/models/auth_schemas.py`
  - `backend/app/routers/admin.py`
  - `backend/app/routers/auth.py`
  - `backend/app/services/auth_service.py`
- **Local-only ignored/sensitive artifacts present (not in git status):** `.env`, `data/internship_hunter.db`, `data/dev_seed_credentials.txt`, test DBs, `.venv`/node_modules may exist locally.

## 11. Recommended next tasks (priority order)

1. **Stabilize auth scope without breaking public discovery (highest).** Make `/api/jobs/search` and public job-detail read endpoints accessible without login; keep profile/applications/resume/automation/AI-personalized endpoints protected as intended. Reconcile `main.py` router dependencies.
2. **Reconcile frontend and backend auth model.** Pick one compatible flow (session-cookie endpoints already scaffolded) and update `api.js`/`AuthModal.jsx`/`useDashboardState.js` accordingly; keep legacy Basic compatibility only if needed.
3. **Implement safe local demo account flow.** Ensure repeatable create-or-verify demo user for local dev, no overwrite of existing users/data, no DB reset, no plaintext credentials committed; expose demo credentials via local-only docs/output.
4. **Fix auth signature/service mismatches.** Update `resume.py` and `automation.py` to current auth dependency signatures and user-scoped service calls; align `automation_service`/`match_service`/profile ownership behavior.
5. **Verify required scenarios.** Demo login, Job Fit analyze while authenticated, public Job Discovery without login, profile save/load, application create/list/update. Run backend pytest + frontend lint/build.
6. **Only then commit/push minimal intentional changes.** Exclude `.env`, DB/data, seed credential files, caches/venv, secrets.

## 12. Instructions for Claude Code and Google Antigravity

- **Start by reading:** this file, then `README.md`, `PROJECT_STATUS.md`, `backend/app/main.py`, `backend/app/auth.py`, `backend/app/services/auth_service.py`, `frontend/src/api.js`, `frontend/src/hooks/useDashboardState.js`.
- **Do not repeat completed redesign work:** Job Discovery redesign (dynamic sources/filters/status) and the accepted Feature 1-6 baseline are already implemented on `main` (see commit `f7032d4` and docs).
- **Treat current auth WIP as untrusted/incomplete:** it is uncommitted and inconsistent. Inspect before editing; do not assume it works.
- **Preserve data:** never reset/delete `data/internship_hunter.db`; never overwrite existing users/profile/application data.
- **Preserve secrets:** never commit `.env`, API keys, passwords, `data/dev_seed_credentials.txt`, DB dumps, or generated credentials.
- **Confirm behavior with evidence:** after changes, run pytest/lint/build and manual smoke checks; distinguish verified results from assumptions.
- **User constraints to keep:** no Playwright/Selenium unless explicitly requested; no unrelated redesign; no deploy unless requested.
