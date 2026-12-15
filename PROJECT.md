# AI Internship Hunter

## Goal

A free, local-first web app that helps a student discover internships, analyze job descriptions, score suitability, identify skill gaps, get truthful resume suggestions, and track applications.

## Current state (documentation updated 2026-12-14)

The app is implemented end to end. It is not a scaffold.

- Backend: FastAPI + SQLAlchemy + SQLite for local development; optional managed Postgres via `DATABASE_URL` for deployments.
- Frontend: React + Vite with BrowserRouter and planned routes `/` (public landing), `/app` (protected dashboard), `/privacy`, `/terms`, and a custom 404.
- Vercel Services configuration: `vercel.json` defines `web` (Vite) and `api` (FastAPI) services with top-level `/api` rewrites to the API service and a catch-all rewrite to the web service. Public ingress requires these top-level rewrites targeting services.
- AI: direct free Gemini path by default; optional local LiteLLM proxy.
- Data sources: free public job APIs Remotive and Arbeitnow.
- Persistence: local SQLite file by default (`data/internship_hunter.db`). Vercel filesystem is ephemeral, so production must use durable Postgres.
- Previously verified: 17 backend tests, opt-in live Gemini test, frontend lint/build, real API smoke, and browser E2E. This documentation update did not rerun them; see the historical section below for the recorded results.
- No deployment has been performed or authorized. Vercel-ready configuration is present, but deployment is pending user authorization.

## Architecture

```text
Browser (React + Vite, BrowserRouter)
        |
        | /api (Vite dev proxy, VITE_API_BASE, or Vercel top-level rewrite)
        v
FastAPI backend
   |        |          |
   |        |          +-- httpx --> Gemini free API (keys stay backend-only)
   |        |                     or optional local LiteLLM proxy
   |        +-------------- httpx --> Remotive / Arbeitnow public job APIs
   +----------------------- SQLAlchemy --> SQLite locally / Postgres in deployments
```

### Backend layout

- `backend/app/main.py` — module-level FastAPI `app`, CORS, router registration, optional Basic auth.
- `backend/app/config.py` — environment-backed settings, including `DB_AUTO_CREATE` and `AI_TOTAL_BUDGET_SECONDS`.
- `backend/app/auth.py` — optional single-user Basic auth for public deployments.
- `backend/app/db.py` — engine/session setup and schema init.
- `backend/app/models/` — SQLAlchemy models and Pydantic request/response schemas.
- `backend/app/routers/` — health, profile, jobs, analyze, resume, applications.
- `backend/app/services/` — AI, job discovery, analysis, and resume assistance logic.
- `backend/scripts/smoke_api.py` — real API smoke test with transport retries.
- `backend/tests/test_api.py` — isolated pytest suite using its own SQLite DB.

### Frontend layout

- BrowserRouter routes: `/`, `/app`, `/privacy`, `/terms`, and custom 404.
- `frontend/src/api.js` — typed API client with timeouts, 401 handling, and safe error messages; defaults to `/api`.
- `frontend/vite.config.js` — dev proxy `/api` to `http://127.0.0.1:8000`.
- `frontend/src/styles.css` — responsive layout and sign-in modal styling.

## Features

1. **Discover** — searches Remotive and Arbeitnow through the backend, normalizes and deduplicates results, supports empty/error/loading states, and lets the user send a listing to analysis or save it to the tracker.
2. **Analyze Match** — extracts role, seniority, skills, responsibilities, keywords, and a 0–100 suitability score with strengths, gaps, recommendations, and structured skill-gap items.
3. **Resume Assist** — uploads TXT or locally parsed PDF text, then generates a tailored summary, suggested bullets, keywords, and formatting tips. The prompt explicitly forbids fabricated claims and the UI shows a caution.
4. **Tracker** — saves jobs, updates status (`saved`, `applied`, `interview`, `offer`, `rejected`), edits notes and match score, and deletes entries. Changes persist in SQLite locally.
5. **Profile** — saves name, email, location, education, skills, interests, and resume text; values reload after refresh and prefill analysis/resume forms.

## API endpoints

All data and AI endpoints are protected by optional Basic auth when `APP_ACCESS_USER` and `APP_ACCESS_PASSWORD` are set. `GET /api/health` stays public. Both auth values must be set for public deployments.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/health` | Status, environment, and non-secret AI mode information |
| `GET` | `/api/profile` | Load the local profile |
| `PUT` | `/api/profile` | Save the local profile |
| `GET` | `/api/jobs/search?q=&limit=` | Search free public job sources; `limit` is 1–50 |
| `POST` | `/api/analyze` | Job description analysis and suitability scoring |
| `POST` | `/api/resume/assist` | Truthful resume tailoring suggestions |
| `POST` | `/api/resume/extract` | Multipart TXT/PDF upload, max 5 MB, local parsing only |
| `GET` | `/api/applications` | List tracked applications |
| `GET` | `/api/applications/{id}` | Get one application |
| `POST` | `/api/applications` | Create an application |
| `PATCH` | `/api/applications/{id}` | Update status, notes, or match score |
| `DELETE` | `/api/applications/{id}` | Delete an application |

Response formats are validated by Pydantic response models. Inputs are length-bounded and status/match-score values are validated. AI failures are returned as safe `503` responses; raw provider bodies and keys are never returned.

## AI provider status

Previously verified with live calls using only the configured free tier. Values are model availability observations, not secrets.

| Model | Result | Decision |
|---|---|---|
| `gemini/gemini-3.5-flash-lite` | Success, structured JSON | Primary |
| `gemini/gemini-3.1-flash-lite-preview` | Success, structured JSON | Fallback |
| `gemini/gemini-3.1-flash-lite` | Success, structured JSON | Fallback |
| `gemini/gemini-3.8-flash` | Timeout/unstable | Not used |
| `gemini/gemini-flash-latest` | 503 high demand at test time | Not used |
| NVIDIA NIM candidates | 403/404/410 for this key/account | Not used |

The backend uses direct Gemini by default (`AI_PROVIDER_MODE=gemini`). It sends the key in a request header, applies a timeout, retries transient failures with backoff, and tries the configured fallback models before returning a safe error. `AI_TOTAL_BUDGET_SECONDS` (default `50`) bounds the total retry/fallback time so AI work stays within a serverless function duration. `AI_PROVIDER_MODE=litellm` or `auto` can use a local LiteLLM proxy when explicitly enabled. No paid API is required.

## Security

- Provider keys are read only by the backend from environment/`.env`; `.env` is gitignored and never printed.
- `.env.example` and `frontend/.env.example` contain variable names and safe placeholders only, with blank secret values.
- The frontend never receives provider keys. `/api/health` reports only whether AI is configured and which mode is active.
- Logs suppress `httpx` request URLs and sanitize key-like strings before logging provider errors.
- CORS origins are configurable with `FRONTEND_ORIGINS`; include the deployed Vercel origin even though same-origin `/api` is the default.
- Optional Basic auth protects profile, resume, analysis, job search, and tracker endpoints for public deployments. Set both `APP_ACCESS_USER` and `APP_ACCESS_PASSWORD`.
- Resume files are parsed locally with `pdfplumber`; no external parsing service is used.
- A historical secret-pattern scan over source/docs (excluding `.env`, lockfiles, binaries, and build output) was clean; it was not rerun by this documentation update.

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

The backend listens on `http://127.0.0.1:8000`. `GET /api/health` should return `{"status":"ok",...}`.

### Frontend

```powershell
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173`. Vite proxies `/api` to the backend. No frontend env file is needed. `VITE_API_BASE` is only consumed at build time and defaults to `/api`, which is correct for Vercel Services; set it to a full backend origin only if the API is hosted separately.

### Configuration

Copy `.env.example` to `.env` and fill in the values you need. Key variables:

| Variable | Default | Purpose |
|---|---|---|
| `APP_ENV` | `development` | Reported by `/api/health` |
| `DATABASE_URL` | `sqlite:///<repo>/data/internship_hunter.db` | Local SQLite DSN; on Vercel use a `postgres://` or `postgresql://` DSN from the environment |
| `DB_AUTO_CREATE` | `true` | Controls startup `create_all`; use `false` with managed Postgres and explicit schema management |
| `AI_PROVIDER_MODE` | `gemini` | `gemini`, `litellm`, or `auto` |
| `GEMINI_API_KEY` | empty | Free Gemini key, backend-only |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Primary free model |
| `GEMINI_FALLBACK_MODELS` | two verified free flash-lite models | Comma-separated fallbacks |
| `AI_TIMEOUT_SECONDS` | `45` | Per-provider request timeout |
| `AI_MAX_RETRIES` | `2` | Retry count for transient failures |
| `AI_RETRY_DELAY_SECONDS` | `1` | Initial exponential backoff delay |
| `AI_TOTAL_BUDGET_SECONDS` | `50` | Total retry/fallback budget inside a serverless function |
| `LITELLM_ENABLED` | `false` | Enables optional proxy path |
| `LITELLM_BASE_URL` | `http://127.0.0.1:4000` | OpenAI-compatible proxy base URL |
| `LITELLM_MODEL` | `internship-hunter` | Proxy model name |
| `LITELLM_MASTER_KEY` | empty | Optional proxy credential |
| `FRONTEND_ORIGINS` | local dev origins | Comma-separated CORS allowlist; include the deployed Vercel origin |
| `APP_ACCESS_USER` / `APP_ACCESS_PASSWORD` | empty | Optional locally, required together for public deployments |
| `VITE_API_BASE` | `/api` | Frontend API base URL at build time; leave as `/api` on Vercel |

## Tests and verification (historical, previously verified)

Run from the repository root unless noted.

```powershell
# Backend unit/integration tests
cd backend
python -m pytest -q
# 17 passed previously

# Opt-in live Gemini JSON test
$env:RUN_LIVE_AI_TESTS = '1'
python -m pytest -q -k live_gemini
# 1 passed, 16 deselected previously

# Syntax check
python -m compileall -q app tests

# Frontend quality and production build
cd ../frontend
npm run lint
npm run build

# Real HTTP smoke against a running backend (disposable DB recommended)
cd ../backend
python scripts\smoke_api.py
# Passed earlier with ai_mode=gemini_direct, real jobs, real Gemini analysis and resume suggestions
```

Recorded smoke output included real job results and:

```text
INFO ai_mode=gemini_direct
INFO jobs=3
INFO analysis_model=gemini/gemini-3.5-flash-lite(direct) score=90
INFO resume_model=gemini/gemini-3.1-flash-lite-preview(direct)
SMOKE OK
```

Browser E2E (Selenium/headless Chrome, authentication enabled) previously exercised the full workflow:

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

Run it with a backend on `:8000`, frontend on `:5173`, and `E2E_USER`/`E2E_PASS` if auth is enabled:

```powershell
python scripts\e2e_workflow.py
```

A later smoke rerun hit transient local loopback resets while starting/stopping temporary servers; the script now retries transport errors, and the authoritative final browser-level verification is the passing E2E run above, which exercises the same endpoints through the Vite proxy. These are recorded prior results only; no new run is claimed by the Vercel readiness documentation update.

## Vercel Services configuration (deployment pending user authorization)

`vercel.json` uses Vercel Services in beta. It declares two services in one project:

- `web`: root `frontend/`, framework `vite`, `npm ci`, `npm run build`, output `dist`, plus a service-level SPA rewrite to `/index.html` for BrowserRouter routes.
- `api`: root `backend/`, framework `fastapi`, runtime `python3.12`, entrypoint `app.main:app`, `pip install -r requirements.txt`.

Top-level `rewrites` send `/api` and `/api/(.*)` to `{"destination":{"service":"api"}}` and send `/(.*)` to `{"destination":{"service":"web"}}`. These public ingress rewrites are required in services mode. Top-level build/runtime keys are not used. Custom entrypoint is set in `vercel.json`; a `[tool.vercel] entrypoint = "app.main:app"` entry in `pyproject.toml` is optional and not required.

Deployment checklist (no deployment has been performed):

1. Confirm current Vercel Services beta and Neon free-tier terms; do not assume pricing, limits, or availability.
2. Provision or choose a durable Postgres database and set `DATABASE_URL` as a Vercel environment variable using a `postgres://` or `postgresql://` DSN. SSL is handled by the driver. SQLite is local-development only; Vercel storage is ephemeral.
3. Set `DB_AUTO_CREATE=false` for managed Postgres and manage schema creation explicitly before serving traffic.
4. Set `GEMINI_API_KEY` in backend/Vercel environment settings only; never in frontend env or build output.
5. Set `FRONTEND_ORIGINS` to include the deployed Vercel origin, even though the frontend calls same-origin `/api` by default.
6. Set both `APP_ACCESS_USER` and `APP_ACCESS_PASSWORD` for the public deployment.
7. Keep `VITE_API_BASE=/api` (default) so the Vite build uses the Vercel rewrite to the API service.
8. Verify locally first: backend tests, frontend lint/build, and the smoke/E2E commands above; then deploy only after user authorization.

Reference docs: https://vercel.com/docs/services , https://vercel.com/docs/services/config-reference , https://vercel.com/docs/services/routing .

## Limitations

- Public job APIs can be unavailable or rate-limited; a failed source is skipped rather than failing the whole search.
- Gemini free-tier quotas and model availability can change; the fallback chain, `AI_TOTAL_BUDGET_SECONDS`, and safe `503` errors handle this but cannot guarantee quota.
- Basic auth is single-user and credentials are held in browser memory; refreshing the page requires signing in again when auth is enabled.
- SQLite is appropriate for local/single-user use, not multi-tenant production or ephemeral Vercel filesystems.
- AI output is advisory. The prompts discourage fabrication, but users must verify every claim before applying.
- The LiteLLM proxy path is implemented but was not verified in this environment; direct Gemini is the verified path.
- NVIDIA NIM is intentionally excluded because it was unusable with the available key.
- Vercel Services and Postgres free-tier terms can change; deployment is pending authorization and no live status is claimed.
- This workspace has no git repository; nothing was committed or pushed by this documentation update.
