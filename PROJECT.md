# AI Internship Hunter

## Goal

A free, local-first web app that helps a student discover internships, analyze job descriptions, score suitability, identify skill gaps, get truthful resume suggestions, and track applications.

## Current state (verified 2026-12-14)

The app is implemented end to end. It is not a scaffold anymore.

- Backend: FastAPI + SQLAlchemy + SQLite.
- Frontend: React + Vite, five working tabs.
- AI: direct free Gemini path by default; optional local LiteLLM proxy.
- Data sources: free public job APIs Remotive and Arbeitnow.
- Persistence: local SQLite file, default `data/internship_hunter.db`.
- Tests: 17 backend tests, opt-in live Gemini test, frontend lint/build, real API smoke, and browser E2E all verified.
- No git repository exists in this workspace, so nothing has been committed, pushed, or deployed.

## Architecture

```text
Browser (React + Vite)
        |
        | /api (dev proxy or VITE_API_BASE)
        v
FastAPI backend
   |        |          |
   |        |          +-- httpx --> Gemini free API (keys stay backend-only)
   |        |                     or optional local LiteLLM proxy
   |        +-------------- httpx --> Remotive / Arbeitnow public job APIs
   +----------------------- SQLAlchemy --> SQLite (profile, applications)
```

### Backend layout

- `backend/app/main.py` — app factory, CORS, router registration, optional Basic auth.
- `backend/app/config.py` — environment-backed settings.
- `backend/app/auth.py` — optional single-user Basic auth for public deployments.
- `backend/app/db.py` — engine/session setup and schema init.
- `backend/app/models/` — SQLAlchemy models and Pydantic request/response schemas.
- `backend/app/routers/` — health, profile, jobs, analyze, resume, applications.
- `backend/app/services/` — AI, job discovery, analysis, and resume assistance logic.
- `backend/scripts/smoke_api.py` — real API smoke test with transport retries.
- `backend/tests/test_api.py` — isolated pytest suite using its own SQLite DB.

### Frontend layout

- `frontend/src/App.jsx` — Discover, Analyze Match, Resume Assist, Tracker, and Profile tabs.
- `frontend/src/api.js` — typed API client with timeouts, 401 handling, and safe error messages.
- `frontend/vite.config.js` — dev proxy `/api` to `http://127.0.0.1:8000`.
- `frontend/src/styles.css` — responsive layout and sign-in modal styling.

## Features

1. **Discover** — searches Remotive and Arbeitnow through the backend, normalizes and deduplicates results, supports empty/error/loading states, and lets the user send a listing to analysis or save it to the tracker.
2. **Analyze Match** — extracts role, seniority, skills, responsibilities, keywords, and a 0–100 suitability score with strengths, gaps, recommendations, and structured skill-gap items.
3. **Resume Assist** — uploads TXT or locally parsed PDF text, then generates a tailored summary, suggested bullets, keywords, and formatting tips. The prompt explicitly forbids fabricated claims and the UI shows a caution.
4. **Tracker** — saves jobs, updates status (`saved`, `applied`, `interview`, `offer`, `rejected`), edits notes and match score, and deletes entries. Changes persist in SQLite.
5. **Profile** — saves name, email, location, education, skills, interests, and resume text; values reload after refresh and prefill analysis/resume forms.

## API endpoints

All data and AI endpoints are protected by optional Basic auth when `APP_ACCESS_USER` and `APP_ACCESS_PASSWORD` are set. `GET /api/health` stays public.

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

Verified with live calls using only the configured free tier. Values are model availability observations, not secrets.

| Model | Result | Decision |
|---|---|---|
| `gemini/gemini-3.5-flash-lite` | Success, structured JSON | Primary |
| `gemini/gemini-3.1-flash-lite-preview` | Success, structured JSON | Fallback |
| `gemini/gemini-3.1-flash-lite` | Success, structured JSON | Fallback |
| `gemini/gemini-3.8-flash` | Timeout/unstable | Not used |
| `gemini/gemini-flash-latest` | 503 high demand at test time | Not used |
| NVIDIA NIM candidates | 403/404/410 for this key/account | Not used |

The backend uses direct Gemini by default (`AI_PROVIDER_MODE=gemini`). It sends the key in a request header, applies a timeout, retries transient failures with backoff, and tries the configured fallback models before returning a safe error. `AI_PROVIDER_MODE=litellm` or `auto` can use a local LiteLLM proxy when explicitly enabled. No paid API is required.

## Security

- Provider keys are read only by the backend from environment/`.env`; `.env` is gitignored and never printed.
- `.env.example` and `frontend/.env.example` contain variable names only, with blank secret values.
- The frontend never receives provider keys. `/api/health` reports only whether AI is configured and which mode is active.
- Logs suppress `httpx` request URLs and sanitize key-like strings before logging provider errors.
- CORS origins are configurable with `FRONTEND_ORIGINS`.
- Optional Basic auth protects profile, resume, analysis, job search, and tracker endpoints for public deployments.
- Resume files are parsed locally with `pdfplumber`; no external parsing service is used.
- Secret-pattern scan over source/docs (excluding `.env`, lockfiles, binaries, and build output) found no key-like strings.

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

Open `http://localhost:5173`. Vite proxies `/api` to the backend. For a separately hosted backend, copy `frontend/.env.example` to `frontend/.env.local`, set `VITE_API_BASE=https://your-backend.example.com`, and rebuild.

### Configuration

Copy `.env.example` to `.env` and fill in the values you need. Key variables:

| Variable | Default | Purpose |
|---|---|---|
| `APP_ENV` | `development` | Reported by `/api/health` |
| `DATABASE_URL` | `sqlite:///<repo>/data/internship_hunter.db` | SQLite location |
| `AI_PROVIDER_MODE` | `gemini` | `gemini`, `litellm`, or `auto` |
| `GEMINI_API_KEY` | empty | Free Gemini key, backend-only |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Primary free model |
| `GEMINI_FALLBACK_MODELS` | two verified free flash-lite models | Comma-separated fallbacks |
| `AI_TIMEOUT_SECONDS` | `45` | Per-provider request timeout |
| `AI_MAX_RETRIES` | `2` | Retry count for transient failures |
| `AI_RETRY_DELAY_SECONDS` | `1` | Initial exponential backoff delay |
| `LITELLM_ENABLED` | `false` | Enables optional proxy path |
| `LITELLM_BASE_URL` | `http://127.0.0.1:4000` | OpenAI-compatible proxy base URL |
| `LITELLM_MODEL` | `internship-hunter` | Proxy model name |
| `LITELLM_MASTER_KEY` | empty | Optional proxy credential |
| `FRONTEND_ORIGINS` | local dev origins | Comma-separated CORS allowlist |
| `APP_ACCESS_USER` / `APP_ACCESS_PASSWORD` | empty | Optional single-user Basic auth |
| `VITE_API_BASE` | `/api` | Frontend API base URL at build time |

## Tests and verification

Run from the repository root unless noted.

```powershell
# Backend unit/integration tests
cd backend
python -m pytest -q
# 17 passed

# Opt-in live Gemini JSON test
$env:RUN_LIVE_AI_TESTS = '1'
python -m pytest -q -k live_gemini
# 1 passed, 16 deselected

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

Verified smoke output included real job results and:

```text
INFO ai_mode=gemini_direct
INFO jobs=3
INFO analysis_model=gemini/gemini-3.5-flash-lite(direct) score=90
INFO resume_model=gemini/gemini-3.1-flash-lite-preview(direct)
SMOKE OK
```

Browser E2E (Selenium/headless Chrome, authentication enabled) exercised the full workflow:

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

A later smoke rerun hit transient local loopback resets while starting/stopping temporary servers; the script now retries transport errors, and the authoritative final browser-level verification is the passing E2E run above, which exercises the same endpoints through the Vite proxy.

## Free deployment guidance

Free-tier offerings and limits change, so verify current terms before deploying. No deployment was performed here.

1. **Frontend (static, free):** run `npm run build` and host `frontend/dist` on any free static host. If the backend is elsewhere, set `VITE_API_BASE` before building.
2. **Backend (Python, free tier):** deploy the `backend/` app with `uvicorn` on a free Python host that supports long-running HTTP services. Set all required env vars in the host dashboard, never in frontend code.
3. **Persistence:** SQLite needs a writable, persistent disk. If the host filesystem is ephemeral, profile/tracker data will reset on restart; keep the backend local or attach persistent storage.
4. **CORS:** set `FRONTEND_ORIGINS` to the exact static frontend origin.
5. **Auth:** for any public deployment set both `APP_ACCESS_USER` and `APP_ACCESS_PASSWORD`. Without them, profile, resume, and tracker data are open to anyone who can reach the backend.
6. **AI keys:** keep `GEMINI_API_KEY` only in backend environment settings. Do not bake it into the frontend build.
7. **Optional LiteLLM:** the default Gemini path needs no proxy. If using one, start it with the installed LiteLLM executable and `config/config.yaml`, then set `LITELLM_ENABLED=true` and related variables. `python -m litellm` is not a supported launch command in this environment.

## Limitations

- Public job APIs can be unavailable or rate-limited; a failed source is skipped rather than failing the whole search.
- Gemini free-tier quotas and model availability can change; the fallback chain and safe `503` errors handle this but cannot guarantee quota.
- Basic auth is single-user and credentials are held in browser memory; refreshing the page requires signing in again when auth is enabled.
- SQLite is appropriate for local/single-user use, not multi-tenant production.
- AI output is advisory. The prompts discourage fabrication, but users must verify every claim before applying.
- The LiteLLM proxy path is implemented but was not verified in this environment; direct Gemini is the verified path.
- NVIDIA NIM is intentionally excluded because it was unusable with the available key.
- There is no git repository, commit, push, or deployment in this workspace.
