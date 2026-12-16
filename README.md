# AI Internship Hunter

A free-first web app for discovering internships, matching candidate profiles, and tracking applications safely. AI providers are optional; deterministic matching and profile-only resume downloads work without provider credentials.

## Features

## Internship Hunter 2.0 redesign

- Discovery starts empty and accepts any custom role or keyword.
- Public-source discovery uses independent Remotive, Arbeitnow, and Jobicy adapters.
- Search filters cover source, location, country, skills, work mode, employment type, sorting, and stale listings.
- Dashboard, profile, Discover, tracker, resume, automation, and provider-status views share the responsive workspace design.
- Live source and provider availability remain externally dependent and are not claimed from code alone.

1. **Resume & profile:** extract PDF/DOCX/TXT files, review and save profile data, compare resume versions, and download profile-only PDF/DOCX documents.
2. **Discovery:** search and filter free public job sources, paginate results, save searches, inspect details, and save jobs to the tracker.
3. **Matching:** deterministic scoring with score breakdown, missing skills, eligibility caveats, confidence, cache invalidation, and optional AI explanation.
4. **Application tracking:** edit application details, statuses, and notes; prevent duplicate URLs; persist changes and synchronize matching scores.
5. **Automation:** safe discovery/evaluation with pause/resume/emergency-stop and human-review queue. No real external application is submitted.
6. **Integration and reliability:** regression-tested workflows, optional AI fallback behavior, persistence, validation, and production limitations documented. Production readiness is not certified.

The Feature 6 scope was supplied by the user because no Feature 6 PRD/roadmap entry was present. No later numbered feature requirement was found or started.

## Tech stack

- Backend: Python, FastAPI, SQLAlchemy, SQLite locally, configurable PostgreSQL support.
- Frontend: React, Vite, BrowserRouter.
- AI: Gemini is the intended primary; optional OpenRouter models are checked against the strict `:free` / zero-price policy. NVIDIA, Ollama, and LiteLLM paths are optional/disabled by default. No provider was live-tested in the current acceptance run.
- Deployment: Vercel Services (`web` + `api`) configuration is present; no production deployment was verified for Feature 6.

## Pages and routes

| Route | Purpose | Access |
|---|---|---|
| `/` | Public landing page | Hosting-level protection depends on deployment configuration |
| `/app` | Dashboard with discovery, analysis, resume assist, tracker, profile, and automation | Optional backend Basic auth; hosting protection is external |
| `/privacy` | Privacy information | Hosting-level protection depends on deployment configuration |
| `/terms` | Terms of use | Hosting-level protection depends on deployment configuration |
| custom 404 | Shown for unknown routes | Hosting-level protection depends on deployment configuration |

## Quick start (local development)

### 1. Optional environment

```powershell
Copy-Item .env.example .env
```

No API key is required for core functionality. SQLite is the default local database. If you later configure an AI provider, put credentials only in the backend `.env` or backend hosting secrets; never commit them or expose them through frontend variables.

### 2. Backend

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r backend\requirements.txt
cd backend
python run.py
```

The API runs at `http://127.0.0.1:8000`.

### 3. Frontend

```powershell
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173`. The Vite dev server proxies `/api` to the backend. No frontend env file is needed for local development.

## Local verification

```powershell
cd backend
python -m pytest -q                 # 62 passed
python -m compileall -q app tests

cd ../frontend
npm run lint
npm run build
npm run test:e2e -- --workers=1 --reporter=line  # existing suite; intentionally not rerun during 2.0 implementation
```

The Playwright run uses deterministic mocks for five Feature 2–5 regression workflows and a local FastAPI + temporary SQLite server with generated PDF/DOCX fixtures for resume/profile/history/download browser integration. It does not make live AI calls or prove production behavior. See `FEATURE_ACCEPTANCE.md` for evidence and limitations, `PROJECT.md` for architecture and environment variables, and `PROJECT_STATUS.md` for current status.

## Automation (safe/free mode)

- The dashboard includes an **Automation** panel for safe discovery/evaluation settings, pause/resume/emergency stop, manual run, counts, and logs.
- `POST /api/automation/run` discovers jobs from Remotive/Arbeitnow, deduplicates, evaluates fit with configured AI, and queues eligible items for **manual review**. It does **not** submit real applications automatically.
- Optional scheduled trigger: `.github/workflows/scheduled-discovery.yml` can call the deployed app when GitHub secrets `APP_URL` and `AUTOMATION_SECRET` are set. A scheduled cloud run has **not** been verified; do not claim it is active.
- Limitations: no CAPTCHA/OTP bypass, no login bypass, no real external auto-submission in cloud mode, and no verified free cloud browser worker. Real submissions require a permitted, human-reviewed local flow.

## Vercel deployment

`vercel.json` configures a Vite `web` service and a FastAPI `api` service. Top-level rewrites send `/api` and `/api/*` to the API service and other paths to the frontend. `VITE_API_BASE=/api` is the same-origin default. Configure a durable `DATABASE_URL` or platform-provided `POSTGRES_URL`, backend secrets, `FRONTEND_ORIGINS`, and access protection before any public deployment.

This repository contains deployment configuration, but no Feature 6 production deployment, SSO-protected endpoint, live PostgreSQL migration, or hosted scheduled workflow was verified. Do not treat historical production/provider notes as current operational status.

## Security

- `.env`, local databases, uploaded resumes, and generated artifacts are gitignored.
- Only `.env.example` files with blank placeholders are committed.
- AI provider keys are read only by the backend and are never sent to the frontend or printed in logs.
- Vercel SSO/deployment protection is configured outside this repository and was not checked in the current acceptance run.
- Optional single-user Basic auth is available via `APP_ACCESS_USER` and `APP_ACCESS_PASSWORD`.
- Browser automation uses local mocks or an isolated local test API; no access controls are bypassed.

AI suggestions are advisory. Verify all claims before applying.
