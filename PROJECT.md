# AI Internship Hunter

## Goal

A free-tier, private-by-deployment web app that helps a student discover internships, analyze job descriptions, score suitability, identify skill gaps, get truthful resume/cover-letter suggestions, generate a tailored PDF, and track applications safely.

## Current state (verified 2026-12-15)

The app is implemented, pushed, and deployed to Vercel.

- Production URL: `https://internship-hunter-jet.vercel.app`
- Vercel deployment protection: `vercel_authentication` (SSO) is enabled; protected checks use `vercel curl`.
- Backend: FastAPI + SQLAlchemy. Local development uses SQLite; production uses the connected free Supabase Postgres resource via injected `POSTGRES_URL`.
- Frontend: React + Vite with BrowserRouter routes `/`, `/app`, `/privacy`, `/terms`, and a custom 404.
- Vercel Services: `web` (Vite) and `api` (FastAPI) in one project with top-level `/api` rewrites and a web-service SPA rewrite.
- AI: Gemini direct is the verified working provider. NVIDIA direct is wired as an additional/fallback provider; the configured NVIDIA key was rejected in live testing, but the provider request path was verified and Gemini fallback succeeded. LiteLLM remains optional and unverified.
- Job data: free public Remotive and Arbeitnow APIs.
- Automation: safe discovery → dedupe → AI evaluation → manual-review queue. No real external application submission is performed by the cloud worker.
- Verification: 22 backend tests passed; frontend lint/build passed; Selenium E2E passed; local mock Playwright application passed; production API, persistence, PDF, automation, and SPA deep links verified.

## Architecture

```text
Browser (React + Vite, BrowserRouter)
        |
        | /api (Vite dev proxy or Vercel Services rewrite)
        v
FastAPI backend
   |      |          +-- httpx --> Gemini direct (verified, backend-only key)
   |      |                     or NVIDIA direct (wired; configured key rejected)
   |      |                     or optional local LiteLLM proxy
   |      +-------------- httpx --> Remotive / Arbeitnow public job APIs
   +--------------------- SQLAlchemy --> SQLite locally / Supabase Postgres in production
```

### Backend layout

- `backend/app/main.py` — module-level FastAPI app, CORS, lifespan DB init, optional Basic auth, router registration.
- `backend/app/config.py` — environment-backed settings, including AI provider modes and automation secret.
- `backend/app/auth.py` — optional single-user Basic auth for public deployments.
- `backend/app/db.py` — engine/session setup, Supabase URL normalization, prepared statements disabled for pooled Postgres, schema init.
- `backend/app/models/` — SQLAlchemy models and Pydantic request/response schemas.
- `backend/app/routers/` — health, profile, jobs, analyze, resume, applications, automation.
- `backend/app/services/` — AI, job discovery, analysis, resume assistance, tailored PDF, automation pipeline.
- `backend/scripts/init_db.py` — explicit schema bootstrap when `DB_AUTO_CREATE=false`.
- `backend/tests/test_api.py` — isolated pytest suite using its own SQLite DB.

### Frontend layout

- BrowserRouter routes: `/`, `/app`, `/privacy`, `/terms`, custom 404.
- `frontend/src/api.js` — API client with timeouts, 401 handling, Basic credentials, safe error messages, and PDF download.
- `frontend/src/pages/dashboard/AutomationPanel.jsx` — safe automation controls and status.
- `frontend/vite.config.js` — dev proxy `/api` to `http://127.0.0.1:8000`.

## Features

1. **Discover** — searches Remotive and Arbeitnow through the backend, normalizes/deduplicates results, shows warnings on upstream outages, and lets the user analyze or save a listing.
2. **Analyze Match** — extracts role, seniority, skills, responsibilities, keywords, and a 0–100 suitability score with strengths, gaps, recommendations, and structured skill gaps.
3. **Resume Assist** — uploads TXT or locally parsed PDF text and generates a tailored summary, suggested bullets, keywords, formatting tips, and a truthfulness caution.
4. **Tailored PDF** — generates a local PDF from candidate-provided information and AI-suggested, non-fabricated bullets.
5. **Tracker** — saves jobs and updates role, company, location, posting URL, status (`saved`, `applied`, `interview`, `offer`, `rejected`, `manual_review`, `failed`), notes, and match score. Duplicate posting URLs resolve to the existing tracker record. Changes persist in SQLite locally and Postgres in production.
6. **Profile** — saves name, email, location, education, skills, interests, and resume text; values reload after refresh and prefill other forms.
7. **Automation** — discovers and evaluates jobs, applies preference filters, deduplicates by job key, enforces a daily cap and emergency stop, and queues eligible jobs for manual review. Pause/resume/stop controls and run logs are available in the dashboard.

## API endpoints

Data and AI endpoints are protected by Vercel SSO deployment protection on the production `*.vercel.app` URL. Optional single-user Basic auth is available via `APP_ACCESS_USER` and `APP_ACCESS_PASSWORD`; `GET /api/health` stays public when Basic auth is used.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/health` | Status, environment, and non-secret AI mode information |
| `GET` | `/api/settings` | Non-secret AI/provider configuration summary |
| `GET` / `PUT` | `/api/profile` | Load/save the local profile |
| `GET` | `/api/jobs/search?q=&limit=` | Search free public job sources; `limit` is 1–50 |
| `POST` | `/api/analyze` | Job description analysis and suitability scoring |
| `POST` | `/api/resume/assist` | Truthful resume tailoring suggestions |
| `POST` | `/api/resume/extract` | Multipart TXT/PDF upload, max 5 MB, local parsing only |
| `POST` | `/api/resume/tailored-pdf` | Generate a tailored PDF from provided profile and suggestions |
| `GET` | `/api/applications` | List tracked applications |
| `GET` | `/api/applications/{id}` | Get one application |
| `POST` | `/api/applications` | Create an application |
| `PATCH` | `/api/applications/{id}` | Update status, notes, or match score |
| `DELETE` | `/api/applications/{id}` | Delete an application |
| `GET` | `/api/automation/status` | Settings, last run, counts, queue size, logs, safety note |
| `PUT` | `/api/automation/settings` | Update safe automation settings |
| `POST` | `/api/automation/run` | Run discovery/evaluation and queue manual-review items |
| `POST` | `/api/automation/pause` | Pause automation |
| `POST` | `/api/automation/resume` | Resume automation |
| `POST` | `/api/automation/stop` | Emergency stop |

Response formats are validated by Pydantic models. Inputs are length-bounded; AI failures return safe `503` responses; raw provider bodies and keys are never returned.

## AI provider status

Observations only; no secret values are recorded.

| Provider/model | Result | Decision |
|---|---|---|
| `gemini-3.5-flash-lite` | Live structured JSON success (analyze, resume, E2E, production) | Primary |
| `gemini-3.1-flash-lite-preview` | Live structured JSON success | Fallback |
| `gemini-3.1-flash-lite` | Live structured JSON success | Fallback |
| `gemini-3.8-flash` | Timeout/unstable in earlier tests | Not used |
| `gemini-flash-latest` | 503 high demand in earlier tests | Not used |
| NVIDIA `meta/llama-3.1-8b-instruct` | Real request attempted in production; model unavailable with configured key | Fallback only; config retained |
| NVIDIA `mistralai/mistral-7b-instruct-v0.3` | Real request attempted in production; model unavailable with configured key | Fallback only; config retained |
| Optional LiteLLM proxy | Implemented over OpenAI-compatible HTTP | Unverified locally |

Production was temporarily switched to `AI_PROVIDER_MODE=nvidia` to verify the provider path. Runtime logs confirmed real NVIDIA attempts and fallback to Gemini; the setting was restored to `auto` and redeployed. `/api/health` now reports `ai_mode: gemini_direct`, `ai_provider_mode: auto`.

Keys are sent in request headers, never URLs. Timeouts, retries, model fallbacks, provider fallbacks, and a total wall-clock budget bound every request. No paid API is required.

## Security and privacy

- Provider keys are backend-only Vercel environment variables and/or gitignored `.env`; keys are never committed, exposed to the frontend, or printed in logs/reports.
- `.env.example` files contain variable names and blank placeholders only.
- `/api/health` reports only non-secret mode fields. Provider errors are sanitized and key-like strings are redacted before logging/returning.
- CORS origins are configurable with `FRONTEND_ORIGINS`; the deployed Vercel origin is included.
- Vercel SSO deployment protection remains enabled. Use `vercel curl` for protected checks.
- Optional Basic auth protects data routes; credentials are held in browser memory and must be re-entered after refresh.
- Resume files are parsed locally with `pdfplumber`; no external parsing service is used.
- Browser automation targets only a local mock site in tests. No CAPTCHA, OTP, login, anti-bot, or access control is bypassed, and no real external application is submitted.

## Setup and run

### Backend

PowerShell:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r backend\requirements.txt
cd backend
python run.py
```

POSIX:

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt
cd backend
python run.py
```

The backend listens on `http://127.0.0.1:8000`; `GET /api/health` should return `{"status":"ok",...}`.

### Frontend

```powershell
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173`. Vite proxies `/api` to the backend. No frontend env file is needed.

### Configuration

Copy `.env.example` to `.env` and fill in only the values you need. Key backend variables:

| Variable | Default | Purpose |
|---|---|---|
| `APP_ENV` | `development` | Reported by `/api/health` |
| `DATABASE_URL` | local SQLite DSN | Explicit DSN; wins over `POSTGRES_URL` |
| `POSTGRES_URL` | empty | Marketplace-injected pooled Postgres URL used when `DATABASE_URL` is unset |
| `DB_AUTO_CREATE` | `true` | Idempotent `create_all()`; disable only with separate schema management |
| `AI_PROVIDER_MODE` | `auto` | `gemini`, `nvidia`, `litellm`, or `auto` |
| `GEMINI_API_KEY` | empty | Backend-only Gemini key |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Primary model |
| `GEMINI_FALLBACK_MODELS` | two verified flash-lite models | Comma-separated fallbacks |
| `NVIDIA_API_KEY`, `NVIDIA_MODEL`, `NVIDIA_FALLBACK_MODELS`, `NVIDIA_BASE_URL` | empty/default | Optional NVIDIA direct provider |
| `AI_TIMEOUT_SECONDS` | `20` | Per-provider request timeout |
| `AI_MAX_RETRIES` | `2` | Retry count for transient failures |
| `AI_TOTAL_BUDGET_SECONDS` | `25` | Total retry/fallback budget |
| `LITELLM_ENABLED` | `false` | Enables optional proxy path |
| `APP_ACCESS_USER` / `APP_ACCESS_PASSWORD` | empty | Optional Basic auth; set both for public deployments |
| `AUTOMATION_SECRET` | empty | Backend-only secret for scheduled `/api/automation/run` calls |
| `FRONTEND_ORIGINS` | local dev origins | Comma-separated CORS allowlist |
| `VITE_API_BASE` | `/api` | Frontend build-time API base; leave as `/api` on Vercel |

## Tests and verification (2026-12-15)

```powershell
cd backend
python -m pytest -q                 # 22 passed
python -m compileall -q app tests

cd ../frontend
npm run lint                        # clean
npm run build                       # production build succeeded

cd ..
$env:E2E_BASE_URL='http://127.0.0.1:5173/app'
python scripts/e2e_workflow.py      # E2E OK
```

Recorded E2E output:

```text
PASS app loads
PASS profile save + reload persists
PASS job discovery returns 20 listings
PASS listing opens in analysis tab
PASS analysis shows score, strengths, gaps, recommendations
PASS job saved to tracker
PASS tracker status and notes update
PASS resume upload extracts text
PASS resume assistance returns truthful suggestions
PASS no severe browser console errors
E2E OK
```

Local mock browser automation (no real applications):

```powershell
python -m uvicorn scripts.mock_apply_site:app --host 127.0.0.1 --port 8765
python scripts/run_mock_automation.py   # RESULT: Application submitted
```

Production verification via `vercel curl`:

- `/api/health` → `status: ok`, `ai_configured: true`, `ai_mode: gemini_direct`, `ai_provider_mode: auto`.
- `/api/jobs/search` → real public listings from Remotive/Arbeitnow.
- `/api/analyze` and `/api/resume/assist` → real Gemini structured responses.
- `/api/resume/tailored-pdf` → `200 application/pdf`; file starts with `%PDF`.
- `/api/profile` save/load and application create → PATCH → GET → DELETE persistence verified.
- Automation settings/run/pause/resume/stop verified; a manual run completed with `discovered/evaluated` counts and no submissions.
- SPA deep links `/`, `/app`, `/privacy`, `/terms` → `200`.
- Deployment protection metadata reports `vercel_authentication`.

A production startup failure caused by psycopg3 `DuplicatePreparedStatement` on pooled Supabase connections was fixed by disabling server-side prepared statements in `backend/app/db.py`; a regression test covers the engine configuration.

## Vercel Services and deployment

`vercel.json` declares two services:

- `web`: root `frontend/`, Vite build, `dist` output, service-level SPA rewrite to `/index.html`.
- `api`: root `backend/`, FastAPI `app.main:app`, Python 3.12.

Top-level rewrites send `/api` and `/api/(.*)` to `api` and all other paths to `web`. The Vercel project root is the repository root. A free Supabase Postgres resource is connected and injects `POSTGRES_URL`. `DB_AUTO_CREATE=true` creates missing tables idempotently.

The latest production deployment is aliased to `https://internship-hunter-jet.vercel.app`; it was verified in state `READY` with `vercel_authentication` protection.

Optional GitHub Actions scheduled discovery: `.github/workflows/scheduled-discovery.yml` calls `/api/automation/run` when repository secrets `APP_URL` and `AUTOMATION_SECRET` are configured. No scheduled cloud browser worker is claimed.

## Limitations

- Public job APIs can be unavailable or rate-limited; warnings are surfaced in Discover.
- Gemini free-tier quotas and model availability can change; fallbacks and safe `503` errors handle this but cannot guarantee quota.
- The configured NVIDIA key did not accept the configured models in live testing; NVIDIA remains wired but Gemini is the working provider.
- Optional Basic auth is single-user and memory-only; refresh requires sign-in again.
- SQLite is local/single-user only; production uses Supabase Postgres.
- AI output is advisory. Verify every claim before applying.
- The LiteLLM proxy path is implemented but not verified here.
- Cloud automation never submits real applications; it only discovers, evaluates, and queues manual-review items. Real submissions require a permitted, human-reviewed local flow.
- GitHub Actions scheduling requires repository secrets and has not been observed running; do not claim it is active until a scheduled run is verified.
