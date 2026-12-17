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
4. **Application Tracker:**
   - Tracks opportunities through `interested`, `applied`, `assessment`, `interview`, `offer`, `rejected`, and `withdrawn` stages (plus legacy `saved`, `queued`, `manual_review`, `failed`).
   - Supports manual entry, saving from Job Discovery or Job Fit, tracking origin (`manual`, `discovery`, `automation`), application/deadline/follow-up dates, notes, search/filter/sort, normalized-URL duplicate protection without overwriting user notes, and pipeline summary metrics (`GET /api/applications/stats`).
5. **Human-Reviewed Automation:**
   - Discovers free-source listings using configured criteria (`default_query`, `allowed_locations`, `allowed_roles`, `excluded_companies`, `min_match_score`, `daily_limit`, `schedule_frequency`, `schedule_timezone`).
   - Stages matching roles into a per-user **Review Queue** (`AutomationQueueItem`) with match score, analysis mode, matched/missing skills, and explicit selection reasons.
   - Supports Start/Run, Pause, Resume, Emergency Stop, overlapping-run protection, run history, structured logs, and explicit **Approve to Tracker** (`interested` / `applied`) or **Dismiss** actions. **Never submits external applications automatically.**
6. **Authentication & Session Isolation:**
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
| `SESSION_COOKIE_SECURE` | `false` | Set `true` behind HTTPS in production |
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
| `AUTOMATION_SECRET` | _(empty)_ | Shared secret accepted in `X-Automation-Secret` for scheduled `/api/automation/run` triggers |
| `FRONTEND_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000` | Allowed CORS origins |

---

## Database Setup & Migrations

- **Local SQLite:** Startup (`init_db()` in `backend/app/db.py`) runs `Base.metadata.create_all`, then executes idempotent additive column/index helpers (`_ensure_sqlite_columns`, `_ensure_user_ownership_columns`, `_ensure_application_columns`, `_ensure_automation_columns`, `_ensure_match_result_schema`) without deleting or overwriting existing records.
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
  - `GET /api/applications`, `GET /api/applications/stats`, `GET /api/applications/{app_id}`, `POST /api/applications`, `PATCH /api/applications/{app_id}`, `DELETE /api/applications/{app_id}`
  - `GET /api/automation/status`, `PUT /api/automation/settings`, `POST /api/automation/pause`, `POST /api/automation/resume`, `POST /api/automation/stop`
  - `POST /api/automation/queue/{item_id}/approve`, `POST /api/automation/queue/{item_id}/dismiss`
  - `POST /api/automation/run` (Authenticated user session OR `X-Automation-Secret` header matching `AUTOMATION_SECRET`)
- **AI Status & Admin:**
  - `GET /api/ai/status` (**Auth required**)
  - `GET /api/admin/session` (**Admin role required**)

---

## Scheduled Automation Triggering

`POST /api/automation/run` respects configured `enabled`, `paused`, `emergency_stop`, `schedule_frequency` (`manual`, `every_6h`, `every_12h`, `daily`, `weekly`), and `daily_limit` settings. There is no background daemon thread inside FastAPI; scheduled execution expects an external cron trigger such as [`.github/workflows/scheduled-discovery.yml`](.github/workflows/scheduled-discovery.yml) sending `X-Automation-Secret`.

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
- **External dependencies:** Live Remotive/Arbeitnow/Jobicy availability and Gemini free-tier quotas depend on external network APIs; core search cache and deterministic scoring remain functional offline.
- **Frontend chunk size:** Production Vite JS bundle (`dist/assets/index-*.js`) is ~522 kB minified (no dynamic route splitting configured yet).

> Advisory notice: Match scores, skill gap suggestions, and tailored resume phrasing are advisory only. Review every claim and original job posting before applying.
