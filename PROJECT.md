# AI Internship Hunter

## Goal

A free-first web app that helps students discover internships, analyze job descriptions, score suitability, identify skill gaps, manage resume/profile data, and track applications safely.

## Current state

The project contains six feature areas and has passed a consolidated local verification run. The current evidence and acceptance statuses are in `FEATURE_ACCEPTANCE.md` and `PROJECT_STATUS.md`.

- Backend: FastAPI + SQLAlchemy; SQLite for local development. PostgreSQL URL normalization and engine configuration are tested, but a live PostgreSQL migration was not performed in the current acceptance run.
- Frontend: React + Vite with BrowserRouter routes `/`, `/app`, `/privacy`, `/terms`, and a custom 404.
- Deployment configuration: Vercel Services definitions and `/api` rewrites are present. No deployment or protected-production check was performed for Feature 6.
- AI: provider integrations and strict ₹0 safeguards are implemented. No provider was live-tested in the current acceptance run, and no credentials were read. Historical provider observations are separately labeled below.
- Job data: the app integrates free public Remotive, Arbeitnow, and best-effort Jobicy sources. A read-only live backend fetch normalized 8 Remotive and 42 Arbeitnow listings without warnings; the Jobicy endpoint responded but produced no normalized result in that sample.
- Automation: safe discovery/evaluation and human-review queue. The app does not submit real external applications.
- Current local verification: backend **60 passed**, Python compilation passed, frontend lint/build passed, and Playwright **6 passed**. Five browser workflows use mocks; one uses a local API and temporary SQLite for resume/profile workflows.
- Production readiness is not certified: live providers, PostgreSQL, hosted Actions, deployment protection, and production runtime remain unverified.

## Architecture

```text
Browser (React + Vite, BrowserRouter)
        |
        | /api (Vite dev proxy or Vercel Services rewrite)
        v
FastAPI backend
   |      |          +-- httpx --> optional Gemini / eligible free OpenRouter / other configured provider
   |      +-------------- httpx --> Remotive / Arbeitnow / Jobicy public job APIs
   +--------------------- SQLAlchemy --> SQLite locally / configured PostgreSQL
```

### Backend layout

- `backend/app/main.py` — module-level FastAPI app, CORS, lifespan DB init, optional Basic auth, router registration.
- `backend/app/config.py` — environment-backed settings, including AI provider modes and automation secret.
- `backend/app/auth.py` — optional single-user Basic auth for public deployments.
- `backend/app/db.py` — engine/session setup, Supabase URL normalization, prepared statements disabled for pooled Postgres, schema init.
- `backend/app/models/` — SQLAlchemy models and Pydantic request/response schemas.
- `backend/app/routers/` — health, profile, jobs, analyze, resume, applications, automation.
- `backend/app/services/` — AI policy/providers, job discovery, deterministic matching, analysis, resume extraction/document output, tracker, and automation.
- `backend/scripts/init_db.py` — explicit schema bootstrap when `DB_AUTO_CREATE=false`.
- `backend/tests/test_api.py` — isolated pytest suite using its own SQLite DB.

### Frontend layout

- BrowserRouter routes: `/`, `/app`, `/privacy`, `/terms`, custom 404.
- `frontend/src/api.js` — API client with timeouts, 401 handling, Basic credentials, safe error messages, and profile PDF/DOCX downloads.
- `frontend/src/pages/dashboard/AutomationPanel.jsx` — safe automation controls and status.
- `frontend/vite.config.js` — dev proxy `/api` to `http://127.0.0.1:8000` by default; `API_PROXY_TARGET` can select an isolated test server.

## Features

1. **Resume & candidate profile** — edits and persists candidate details; extracts text and structured fields from PDF, DOCX, and TXT; allows review/apply, source-file-aware version history, comparisons, and profile-only PDF/DOCX downloads. Downloads never use AI-generated claims.
2. **Job discovery & management** — searches free public sources through the backend, normalizes/deduplicates results, reports source warnings, filters/sorts/paginates listings, stores saved searches, and hands jobs to the tracker.
3. **AI matching & scoring** — computes deterministic skill, project, experience, education, eligibility, and location/work-mode components. AI may add explanation only and cannot alter score or category; unavailable AI falls back to deterministic results.
4. **Application tracking** — saves discovered jobs; edits title/company/location/URL/status/notes; rejects duplicate URL edits; preserves timestamps and synchronizes match scores.
5. **Automation & scheduling** — safely discovers/evaluates listings and queues eligible jobs for human review with pause/resume/emergency-stop and scheduler authentication. It does not submit applications.
6. **Final integration, reliability & production readiness** — user-approved stabilization, end-to-end regression, truthfulness, error-state, persistence, and provider-policy checks across Features 1–5. It does not mean a production deployment has been certified.

The repository contained no authoritative Feature 6 roadmap/PRD entry and no specification for additional numbered features. Feature 6's scope was supplied and approved by the user; no Feature 7 was invented or started.

## API endpoints

The app supports optional single-user Basic auth through `APP_ACCESS_USER` and `APP_ACCESS_PASSWORD`; `GET /api/health` stays public when Basic auth is used. Whether a hosting provider adds SSO/deployment protection is external configuration and was not verified in the current acceptance run.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/health` | Status, environment, and non-secret AI mode information |
| `GET` | `/api/settings` | Non-secret AI/provider configuration summary |
| `GET` / `PUT` | `/api/profile` | Load/save the local profile |
| `GET` | `/api/jobs/search?q=&limit=` | Search free public job sources; `limit` is 1–50 |
| `POST` | `/api/analyze` | Job description analysis and suitability scoring |
| `POST` | `/api/resume/assist` | Truthful resume tailoring suggestions |
| `POST` | `/api/resume/extract` | Multipart TXT/PDF/DOCX upload, max 5 MB; DOCX XML is bounded before parsing |
| `POST` | `/api/resume/versions` | Save a resume text version and source filename |
| `GET` | `/api/resume/versions` | List saved resume versions |
| `GET` | `/api/resume/versions/compare?left_id=&right_id=` | Compare two saved versions |
| `POST` | `/api/resume/tailored-pdf` | Download a PDF generated only from saved profile information |
| `POST` | `/api/resume/tailored-docx` | Download a DOCX generated only from saved profile information |
| `POST` | `/api/jobs/{id}/match` | Compute/cache deterministic score and optional explanation |
| `POST` | `/api/jobs/match/batch` | Compute a batch of deterministic scores |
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

**Current Feature 6 run:** no live AI calls were made, no provider credentials were read, and current credential availability/operational status was not tested. Backend tests use stubs and the Playwright integration server explicitly disables providers.

**Implemented policy and integrations:**

- Gemini direct is the intended primary provider. It is optional; core profile, resume extraction, deterministic matching, tracker, and document downloads do not require a key.
- OpenRouter is optional. Models must be allowlisted `:free` variants and pass the backend's live catalog check for zero pricing and required structured output before use. Catalog eligibility can change.
- NVIDIA direct, local Ollama, and optional LiteLLM proxy paths are present but disabled by default; enable only after confirming current free eligibility and configuring the backend.
- The hard paid-usage ceiling is ₹0. Provider allowlists, daily request/token limits, cache, retries, circuit breaker, request timeout, and total request budget apply. AI failure does not alter deterministic matching results.
- Keys are read backend-side and sent in request headers, not URLs. They must never be placed in frontend `VITE_*` variables, source files, browser requests, or logs.

Older repository status records reported Gemini success, rejected NVIDIA credentials/models, and an unverified LiteLLM path. Those historical observations are not current operational verification.

### Configure providers later

1. Select an available free model and confirm its terms/limits yourself.
2. For local development, store the credential in the gitignored repository `.env`; for hosted use, set it only as a backend runtime secret. Do not paste credentials into source, documentation, frontend environment variables, or browser code.
3. Gemini uses `GEMINI_API_KEY` and the backend `GEMINI_MODEL` / fallback settings. OpenRouter additionally requires `OPENROUTER_ENABLED=true`, `OPENROUTER_API_KEY`, and an eligible `OPENROUTER_MODEL` ending in `:free`; the backend still enforces the allowlist and catalog price check.
4. Leave provider credentials unset to run core functionality with deterministic matching and profile-only resume downloads. Live provider verification is a separate, optional user action and was not performed for this acceptance.

## Security and privacy

- Provider keys belong only in backend runtime environment variables or the gitignored `.env`; keys are never committed, exposed to the frontend, or printed in logs/reports.
- `.env.example` files contain variable names and blank placeholders only.
- `/api/health` reports only non-secret mode fields. Provider errors are sanitized and key-like strings are redacted before logging/returning.
- CORS origins are configurable with `FRONTEND_ORIGINS`; configure the exact frontend origin before deployment.
- Deployment SSO/protection is external configuration and was not checked in this run.
- Optional Basic auth protects data routes; credentials are held in browser memory and must be re-entered after refresh.
- PDF files are parsed locally with `pdfplumber`; DOCX text is parsed locally from OOXML; no external parsing service is used.
- Browser tests use local mocks or a local test API with generated fixtures. No CAPTCHA, OTP, login, anti-bot, or access control is bypassed, and no real external application is submitted.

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
| `GEMINI_FALLBACK_MODELS` | configured fallback list | Comma-separated fallbacks |
| `OPENROUTER_ENABLED`, `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` | disabled/empty | Optional; only allowlisted, catalog-verified zero-priced `:free` models are eligible |
| `NVIDIA_ENABLED`, `NVIDIA_API_KEY`, `NVIDIA_FREE_TIER_CONFIRMED` | disabled/empty/false | Optional direct provider; only enable after confirming free-tier eligibility |
| `OLLAMA_ENABLED`, `OLLAMA_BASE_URL`, `OLLAMA_MODEL` | disabled/local/empty | Optional local inference; not used in cloud by default |
| `AI_TIMEOUT_SECONDS` | `20` | Per-provider request timeout |
| `AI_MAX_RETRIES` | `2` | Retry count for transient failures |
| `AI_TOTAL_BUDGET_SECONDS` | `25` | Total retry/fallback budget |
| `AI_DAILY_REQUEST_LIMIT`, `AI_PROVIDER_DAILY_REQUEST_LIMIT`, `AI_DAILY_TOKEN_LIMIT` | configured caps | Request/token safety limits |
| `LITELLM_ENABLED`, `LITELLM_BASE_URL`, `LITELLM_FREE_MODELS` | disabled/local/empty | Optional proxy; only explicitly allowed free models |
| `APP_ACCESS_USER` / `APP_ACCESS_PASSWORD` | empty | Optional Basic auth; set both for public deployments |
| `AUTOMATION_SECRET` | empty | Backend-only secret for scheduled `/api/automation/run` calls |
| `FRONTEND_ORIGINS` | local dev origins | Comma-separated CORS allowlist |
| `VITE_API_BASE` | `/api` | Frontend build-time API base; leave as `/api` on Vercel |

`GEMINI_API_KEY`, OpenRouter/NVIDIA/LiteLLM credentials, and `AUTOMATION_SECRET` are backend-only. Never put secrets in `VITE_*` variables, browser requests, or committed files. Core functionality works without any AI key.

## Tests and verification — current local acceptance run

Commands run from the project root:

```powershell
Set-Location backend
python -m pytest -q                 # 60 passed
python -m compileall -q app tests e2e_server.py

Set-Location ..\frontend
npm run lint                        # passed
npm run build                       # passed
npm run test:e2e -- --workers=1 --reporter=line  # 6 passed
```

The Playwright suite contains five deterministic mock-based regression workflows for Features 2–5 and one browser-to-local-FastAPI integration workflow for PDF/DOCX extraction, profile save/reload, resume history, and downloads. The integration server uses generated fixtures and a temporary SQLite database; this is not live-provider or production evidence. A separate low-volume public-source smoke check used the backend normalizers and returned 50 listings (8 Remotive, 42 Arbeitnow) without warnings; the Jobicy endpoint returned no normalized item in that sample. Backend tests cover SQLite compatibility/migration logic, PostgreSQL URL normalization/engine settings, authentication, and API validation; no live PostgreSQL server was used. PDF generation was tested using saved candidate profile data, with AI calls explicitly forbidden by the test.

## Vercel Services and deployment

`vercel.json` declares two services and routing:

- `web`: root `frontend/`, Vite build, `dist` output, service-level SPA rewrite to `/index.html`.
- `api`: root `backend/`, FastAPI `app.main:app`.

Top-level rewrites send `/api` and `/api/(.*)` to `api` and all other paths to `web`. The Vercel project root is the repository root. Configure `DATABASE_URL` or the platform-injected `POSTGRES_URL` to select PostgreSQL; `DB_AUTO_CREATE=true` creates missing tables idempotently, but production schema creation/migration policy must be explicitly reviewed.

These are repository configuration and historical deployment notes, not a current deployment check. No deployment, production URL request, SSO-protected check, or production readiness certification was performed for Feature 6. Before using a public deployment, configure backend auth/secrets, CORS origins, database schema/migrations, and verify protected routes without bypassing SSO.

Optional GitHub Actions scheduled discovery: `.github/workflows/scheduled-discovery.yml` calls `/api/automation/run` when repository secrets `APP_URL` and `AUTOMATION_SECRET` are configured. No scheduled cloud browser worker is claimed.

## Limitations

- Public job APIs can be unavailable or rate-limited; warnings are surfaced in Discover.
- Provider free-tier quotas, model availability, and OpenRouter catalog pricing can change; policy checks/fallbacks cannot guarantee availability. No provider was live-tested in the current run.
- Optional Basic auth is single-user and memory-only; refresh requires sign-in again.
- SQLite is suitable for local/single-user use. PostgreSQL compatibility has configuration tests, but live migration and production persistence remain unverified.
- AI output is advisory. Verify every claim before applying.
- OCR for scanned/image-only resumes is not implemented. Profile-based PDF/DOCX downloads contain only saved candidate information.
- No production API, deployment protection, or hosted GitHub Actions execution was checked in this acceptance run. The public job-source check is only a point-in-time smoke test.
- Cloud automation never submits real applications; it only discovers, evaluates, and queues manual-review items. Real submissions require a permitted, human-reviewed local flow.
- GitHub Actions scheduling requires repository secrets and has not been observed running; do not claim it is active until a scheduled run is verified.
