# Internship Hunter

An AI-powered internship discovery and application management workspace for university students. Internship Hunter aggregates free public internship listings, scores job descriptions against a student's saved profile and resume with transparent deterministic fallbacks, preserves resume versions, manages a full application pipeline, and stages automation-discovered roles for human review.

---

## Core Features

1. **Public Job Discovery (No Login Required):**
   - Searches and normalizes free public feeds from **Remotive**, **Arbeitnow**, and **Jobicy**.
   - Supports keyword search, role suggestions, cross-source deduplication, filtering (source, location, country, skills, work mode, category, stale inclusion), sorting, and pagination while preserving original application links.
   - Logged-in users can also save searches and compute batch/per-job profile matches.
2. **Job Fit & AI Intelligence:**
   - Extracts responsibilities, required vs. preferred skills, seniority, and summary from job descriptions.
   - Scores compatibility across technical skills, preferred skills, projects, experience, education, internship eligibility, and location preferences without inventing candidate credentials.
   - Automatically falls back to deterministic rule-based matching (`compute_match`) when AI providers are unconfigured, rate-limited, or unavailable, clearly labeling `AI-assisted` vs. `Rule-based fallback`.
3. **Profile & Resume Workspace:**
   - Stores contact info, links, skills, interests, education, certifications, projects, experience, and base resume text isolated per user.
   - Extracts text and structured fields from **PDF**, **DOCX** (`defusedxml`), and **TXT** uploads, explicitly detecting scanned image PDFs (no OCR built in).
   - Preserves original uploads and snapshots in **Version History**, supports line/skill diff comparison and restoration, previews exports, and generates profile-only **PDF** and **DOCX** downloads.
4. **Complete Application Tracker:**
   - Tracks every external and internal opportunity through `interested`, `preparing`, `applied`, `application_received`, `assessment`, `interview`, `shortlisted`, `offer`, `rejected`, `withdrawn`, and `no_response` stages (legacy `saved`, `queued`, `manual_review`, `failed` remain readable).
   - Stores company, role, location, URL, source/origin, dates, employment type, salary/stipend, resume used, cover letter, recruiter contact, next action, interview/assessment dates, notes, job description, and created/updated timestamps.
   - Provides All Applications table and Kanban board views, search, status/company/source/date filters, sorting, pagination, application detail view with full edit, delete confirmation, status history timeline, linked email timeline, follow-up management, and real database statistics/conversion rates.
   - Supports manual entry, saving from Job Discovery/Job Fit, CSV import with validation + preview + duplicate detection, and normalized-URL duplicate protection without overwriting user notes.
5. **External Applications & Read-Only Email Sync:**
   - Connects multiple Gmail (Gmail API) and Outlook/Microsoft 365 (Microsoft Graph) accounts with OAuth 2.0 read-only scopes (`gmail.readonly`, `Mail.Read`). No email passwords are requested or stored.
   - OAuth tokens are encrypted at rest with Fernet (`EMAIL_TOKEN_ENCRYPTION_KEY` required in production; local dev uses a gitignored key file). Supports token refresh/expiry handling, one-time user-bound OAuth state, disconnect/revoke with token removal while preserving application records.
   - Deterministic email parser detects application confirmations, received acknowledgements, assessment invitations, interview invitations/rescheduling, shortlisting, offers, rejections, information requests, and generic application updates. Job alerts, newsletters, promotions, and unrelated mail are ignored.
   - High-confidence messages auto-create or advance applications without overwriting a more advanced stage; medium-confidence messages go to a per-user review queue where users can correct classification/status or reassign the linked application; low-confidence mail creates nothing. Related emails from multiple accounts/duplicates are linked rather than duplicated.
   - Email bodies are treated as untrusted data and are never sent to AI providers. User-level isolation applies to accounts, messages, review queue, and linked applications.
6. **Human-Reviewed Automation:**
   - Discovers free-source listings using configured criteria (`default_query`, `allowed_locations`, `allowed_roles`, `excluded_companies`, `min_match_score`, `daily_limit`, `schedule_frequency`, `schedule_timezone`).
   - Stages matching roles into a per-user **Review Queue** (`AutomationQueueItem`) with match score, analysis mode, matched/missing skills, and explicit selection reasons.
   - Supports Start/Run, Pause, Resume, Emergency Stop, overlapping-run protection, run history, structured logs, and explicit **Approve to Tracker** (`interested` / `applied`) or **Dismiss** actions. **Never submits external applications automatically.**
   - Supports scheduled email synchronization with per-user enable/frequency controls, incremental provider cursors, retry handling, rate-limit awareness, duplicate-run protection, and sync run history. The existing GitHub Actions cron calls both discovery and scheduled email sync because Vercel serverless functions cannot keep an in-process scheduler alive.
7. **Authentication & Session Isolation:**
   - Uses HTTP-only session cookies (`ih_session`) backed by PBKDF2 password hashes and hashed tokens in `user_sessions`.
   - Landing page and Job Discovery routes work anonymously; personal profile, Job Fit, resume, tracker, automation, and AI diagnostics require authentication and isolate data by `user_id`.
   - Includes a configurable local-development demo account (disabled automatically in `APP_ENV=production`).

---

## Technology Stack & Architecture

- **Frontend:** React 19, Vite 6, React Router 7, Phosphor Icons (`@phosphor-icons/react`), custom CSS (`frontend/src/styles.css`).
- **Backend:** Python 3.13, FastAPI, Pydantic / `pydantic-settings`, SQLAlchemy 2, Uvicorn (`backend/app`).
- **Database:** SQLite (`sqlite:///./data/internship_hunter.db`) for local development; PostgreSQL supported via `DATABASE_URL` or `POSTGRES_URL`.
- **AI Routing:** Backend-only free-first routing (`ai_policy.py`, `ai_service.py`, `ai_usage.py`) defaulting to Google Gemini free flash-lite models (`GEMINI_API_KEY`) with optional allowlisted OpenRouter `:free`, NVIDIA NIM, Ollama, or LiteLLM routes.

### Repository Layout

```text
backend/
  app/
    main.py                 # FastAPI app, CORS, router mounting
    config.py               # Settings loaded from repo-root .env
    db.py                   # Engine, SessionLocal, additive column/index migrations, init_db
    auth.py                 # Cookie session + X-Automation-Secret + Basic compat dependencies
    models/                 # db_models.py, schemas.py, auth_schemas.py
    routers/                # auth, admin, health, jobs, profile, analyze, resume, applications, automation, ai
    services/               # job_sources/*, job_service, matching_service, analysis_service,
                            # resume_service, pdf_service, docx_service, automation_service,
                            # auth_service, ai_*
  scripts/                  # init_db.py, seed_demo.py, smoke_api.py
  tests/                    # test_api.py, test_matching.py
frontend/
  src/
    api.js                  # Credentialed fetch wrapper for /api/*
    hooks/useDashboardState.js
    pages/                  # LandingPage, DashboardPage, LegalPage, NotFoundPage
    pages/dashboard/        # Overview, Discover, Analyze, Tracker, Resume, Profile, Automation, AIStatus
.github/workflows/          # scheduled-discovery.yml (external cron trigger example)
vercel.json                 # Vercel Services (web + api) configuration
```

---

## Prerequisites

- **Python:** 3.11+ (verified on Python 3.13.1 in `.venv`)
- **Node.js & npm:** Node 20+ recommended (verified with Vite 6 / React 19)

---

## Local Setup & Startup

### 1. Clone and configure environment

```powershell
git clone https://github.com/venkatavirat/Internship-Hunter.git
cd Internship-Hunter
Copy-Item .env.example .env
```

`.env` and `data/` are gitignored. No AI API key is needed to run public Job Discovery, deterministic Job Fit matching, profile/resume management, application tracking, or automation review staging.

### 2. Backend installation & startup

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r backend\requirements.txt
cd backend
python run.py
```

Or run Uvicorn explicitly from `backend/`:

```powershell
..\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

- Health endpoint: `http://127.0.0.1:8000/api/health`
- Interactive OpenAPI docs: `http://127.0.0.1:8000/docs`

### 3. Frontend installation & startup

In a second terminal from repo root:

```powershell
cd frontend
npm ci
npm run dev
```

Open `http://localhost:5173`. Vite proxies `/api` requests to `http://127.0.0.1:8000`.

### 4. Local development demo account

When `APP_ENV=development` (default in `.env.example`) and `AUTH_DEMO_ENABLED=true`:

```powershell
.\.venv\Scripts\python.exe backend\scripts\seed_demo.py
```

- Ensures the local demo account (`AUTH_DEMO_EMAIL`, default `demo@internshiphunter.local`) exists without overwriting existing user data.
- If `AUTH_DEMO_PASSWORD` in `.env` is blank, a random password is generated on first seed and saved locally to `data/dev_demo_credentials.txt` (next to `AUTH_DEV_SEED_FILE`, gitignored).
- You can sign in either via the **"Try demo account (Dev)"** button (`POST /api/auth/demo`) or with email + password (`POST /api/auth/login`).
- Demo login and seeding are strictly disabled when `APP_ENV=production`.

---

## Environment Variables (Backend `.env`)

All backend settings live in [`backend/app/config.py`](backend/app/config.py) and [`.env.example`](.env.example).

| Variable | Default | Purpose |
|---|---|---|
| `APP_ENV` | `development` | Environment mode (`development` vs `production`) |
| `DATABASE_URL` | `sqlite:///./data/internship_hunter.db` | SQLAlchemy DSN; falls back to `POSTGRES_URL` when unset |
| `POSTGRES_URL` | _(empty)_ | Managed Postgres URL fallback (e.g., Vercel Postgres) |
| `DB_AUTO_CREATE` | `true` | Auto-creates tables and runs additive schema checks on startup |
| `SESSION_COOKIE_NAME` | `ih_session` | HTTP-only cookie name for session auth |
| `SESSION_TTL_DAYS` | `14` | Session lifetime in days |
| `SESSION_COOKIE_SECURE` | `false` | Forces `Secure` session cookies outside production; when `APP_ENV=production`, session cookies are always marked `Secure` |
| `SESSION_COOKIE_SAMESITE` | `lax` | Cookie SameSite policy (`lax`, `strict`, `none`) |
| `AUTH_DEMO_ENABLED` | `false` (`true` in `.env.example`) | Enables `/api/auth/demo` in non-production environments |
| `AUTH_DEMO_EMAIL` | `demo@internshiphunter.local` | Local demo user email |
| `AUTH_DEMO_PASSWORD` | _(empty)_ | Optional fixed local demo password; auto-generated if empty |
| `AUTH_DEV_SEED_FILE` | `./data/dev_seed_credentials.txt` | Directory anchor for local-only generated credential files |
| `AUTH_SEED_LOCAL_DEV` | `false` | Optional legacy admin/user seeding |
| `GEMINI_API_KEY` | _(empty)_ | Direct Google Gemini API key (backend-only) |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Primary allowlisted free Gemini model |
| `OPENROUTER_ENABLED` / `OPENROUTER_API_KEY` | `false` / _(empty)_ | Optional `:free` OpenRouter provider |
| `NVIDIA_ENABLED` / `OLLAMA_ENABLED` / `LITELLM_ENABLED` | `false` | Optional disabled-by-default providers |
| `AI_DAILY_REQUEST_LIMIT` / `AI_DAILY_TOKEN_LIMIT` | `200` / `2000000` | Daily free-tier safety caps; `ai_paid_usage_ceiling_inr` is locked to `0.0` |
| `AUTOMATION_SECRET` | _(empty)_ | Shared secret accepted in `X-Automation-Secret` for scheduled `/api/automation/run` and `/api/emails/sync-scheduled` triggers |
| `GMAIL_CLIENT_ID` / `GMAIL_CLIENT_SECRET` | _(empty)_ | Google OAuth client for read-only Gmail API access; provider stays disabled when blank |
| `OUTLOOK_CLIENT_ID` / `OUTLOOK_CLIENT_SECRET` | _(empty)_ | Microsoft Entra OAuth client for read-only Microsoft Graph mail access; provider stays disabled when blank |
| `OUTLOOK_TENANT` | `common` | Microsoft identity tenant for Outlook OAuth/token endpoints |
| `OAUTH_REDIRECT_BASE` | _(empty)_ | Public backend origin used for OAuth callback URLs; defaults to the incoming request origin |
| `EMAIL_TOKEN_ENCRYPTION_KEY` | _(empty)_ | Fernet key for encrypting OAuth tokens at rest; required in production, auto-generated gitignored key file locally |
| `EMAIL_SYNC_MAX_MESSAGES` | `50` | Maximum messages fetched per account per sync (1–100) |
| `EMAIL_SYNC_ENABLED_DEFAULT` | `false` | Retained default flag; users enable scheduled email sync in the Email Sync panel |
| `FRONTEND_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000` | Allowed CORS origins and OAuth completion redirect target |

---

## Database Setup & Migrations

- **Local SQLite:** Startup (`init_db()` in `backend/app/db.py`) runs `Base.metadata.create_all`, then executes idempotent additive column/index helpers (`_ensure_job_listing_columns`, `_ensure_user_ownership_columns`, `_ensure_application_columns`, `_ensure_automation_columns`, `_ensure_match_result_schema`) without deleting or overwriting existing records. New lifecycle tables (`application_events`, `email_accounts`, `email_oauth_states`, `email_messages`, `email_sync_runs`) are created automatically, and existing `applications`/`automation_settings` tables receive additive columns.
- **Managed PostgreSQL:** Run `python backend/scripts/init_db.py` before boot when `DB_AUTO_CREATE=false`.

---

## API Overview

All routes are mounted under `/api`:

- **Health & Auth (Public):**
  - `GET /api/health` — Backend health, active environment, non-secret `ai_configured` / `ai_mode` flags
  - `GET /api/auth/status`, `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/demo`, `POST /api/auth/logout`, `GET /api/auth/me`
- **Public Job Discovery & Protected Matching:**
  - `GET /api/jobs/search`, `GET /api/jobs/suggestions`, `GET /api/jobs/{job_id}` (**Public**)
  - `POST /api/jobs/{job_id}/match`, `GET /api/jobs/{job_id}/match`, `POST /api/jobs/match/batch` (**Auth required**)
  - `GET|POST /api/saved-searches`, `PUT|DELETE /api/saved-searches/{search_id}` (**Auth required**)
- **Job Fit, Profile & Resume (Auth required, user-scoped):**
  - `POST /api/analyze`
  - `GET|PUT /api/profile`
  - `POST /api/resume/extract`, `POST /api/resume/assist`, `POST /api/resume/preview`, `POST /api/resume/tailored-pdf`, `POST /api/resume/tailored-docx`
  - `GET|POST /api/resume/versions`, `GET /api/resume/versions/compare`, `GET /api/resume/versions/{version_id}`
- **Applications & Automation (Auth required, user-scoped):**
  - `GET /api/applications` (search/filter/company/source/date/sort/offset/limit), `GET /api/applications/stats`, `GET /api/applications/{app_id}` (detail + history + linked emails), `GET /api/applications/{app_id}/history`, `POST /api/applications`, `PATCH /api/applications/{app_id}`, `DELETE /api/applications/{app_id}`
  - `POST /api/applications/import?dry_run=true|false` (multipart CSV preview/commit with validation and duplicate detection)
  - `GET /api/automation/status`, `PUT /api/automation/settings`, `POST /api/automation/pause`, `POST /api/automation/resume`, `POST /api/automation/stop`
  - `POST /api/automation/queue/{item_id}/approve`, `POST /api/automation/queue/{item_id}/dismiss`
  - `POST /api/automation/run` (Authenticated user session OR `X-Automation-Secret` header matching `AUTOMATION_SECRET`)
- **External Email Sync (Auth required except OAuth callback state check and scheduler secret route):**
  - `GET /api/emails/overview`, `GET /api/emails/accounts`, `GET /api/emails/status`, `GET /api/emails/messages`
  - `POST /api/emails/connect/{provider}` (returns provider authorization URL), `GET /api/emails/oauth/{provider}/callback` (one-time OAuth state + redirect)
  - `POST /api/emails/accounts/{account_id}/sync`, `POST /api/emails/sync`, `DELETE /api/emails/accounts/{account_id}` (disconnect/revoke; preserves records)
  - `GET|POST /api/emails/messages/{message_id}/action` (accept/dismiss/reassign/correct classification or status), `PUT /api/emails/settings`
  - `POST /api/emails/sync-scheduled` (authenticated user OR `X-Automation-Secret` scheduler)
- **AI Status & Admin:**
  - `GET /api/ai/status` (**Auth required**)
  - `GET /api/admin/session` (**Admin role required**)

---

## Scheduled Automation Triggering

`POST /api/automation/run` respects configured `enabled`, `paused`, `emergency_stop`, `schedule_frequency` (`manual`, `every_6h`, `every_12h`, `daily`, `weekly`), and `daily_limit` settings. `POST /api/emails/sync-scheduled` respects per-user email-sync enable/frequency settings plus paused/emergency-stop controls. There is no background daemon thread inside FastAPI; Vercel serverless functions do not guarantee a continuous process, so scheduled execution expects an external cron trigger such as [`.github/workflows/scheduled-discovery.yml`](.github/workflows/scheduled-discovery.yml) sending `X-Automation-Secret` to both endpoints.

---

## Verification Commands

```powershell
# Backend compilation + pytest suite
cd backend
..\.venv\Scripts\python.exe -m compileall -q app tests scripts
..\.venv\Scripts\python.exe -m pytest -q

# Frontend lint + production build
cd ..\frontend
npm run lint
npm run build
```

---

## Known Limitations

- **Scanned PDFs:** `POST /api/resume/extract` parses selectable PDF text only; OCR is not included for image-only scanned PDFs.
- **No external auto-submission:** Automation never fills third-party forms, bypasses logins/CAPTCHAs, or submits applications without explicit human action.
- **Email OAuth requires provider credentials:** Gmail and Outlook connections stay disabled until `GMAIL_CLIENT_ID`/`GMAIL_CLIENT_SECRET` or `OUTLOOK_CLIENT_ID`/`OUTLOOK_CLIENT_SECRET` and `EMAIL_TOKEN_ENCRYPTION_KEY` are configured. Callback URIs must be registered in Google Cloud / Microsoft Entra. Live provider mailbox sync could not be tested without those credentials; parsing, OAuth callback handling, token refresh/encryption, provider payload parsing, sync, review, and disconnect flows are covered with deterministic tests/mocks.
- **External dependencies:** Live Remotive/Arbeitnow/Jobicy availability and Gemini free-tier quotas depend on external network APIs; core search cache and deterministic scoring remain functional offline.
- **Frontend chunk size:** Production Vite JS bundle (`dist/assets/index-*.js`) is ~522 kB minified (no dynamic route splitting configured yet).

> Advisory notice: Match scores, skill gap suggestions, and tailored resume phrasing are advisory only. Review every claim and original job posting before applying.

---

## MERN migration branch (feature/mern-migration)

> **Legacy application above is unchanged and remains the production source of truth.** The new MERN implementation lives independently under `mern/` and is documented in [`docs/mern/README.md`](docs/mern/README.md).

- **Backend:** Express + TypeScript (`mern/backend`) — MongoDB/Mongoose, Zod, session auth + CSRF + rate limits, deterministic matching + free-only AI router (Gemini/OpenRouter/NVIDIA/Ollama/LiteLLM, parity documented in `docs/mern/AI_PARITY.md`), resume workspace, tracker + CSV, read-only Gmail/Outlook OAuth, automation with BullMQ/Redis workers, Socket.IO user rooms, PostgreSQL→Mongo migration CLI.
- **Frontend:** React + TypeScript + Vite (`mern/frontend`) preserving the existing UI, with centralized API client + CSRF header and realtime refresh hook.
- **Local stack:** `docker compose -f mern/docker-compose.yml up --build`.
- **Tests:** backend `npm test` (Vitest + in-memory MongoDB, mocked external providers, legacy-vs-MERN AI parity golden tests), frontend `npm run lint && npm run typecheck && npm test && npm run build`.
- **Deployment:** independent Render blueprint (`mern/render.yaml`) and migration-specific workflow (`.github/workflows/mern-staging.yml`); staging is blocked pending external credentials — see `docs/mern/DEPLOYMENT_AND_STAGING.md`.
- **Docs:** architecture, MongoDB schema, API, feature parity checklist, security/performance audit, migration guide, deployment guide under `docs/mern/`.

