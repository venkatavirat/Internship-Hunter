# AI Internship Hunter

A free, local-first web app that helps students discover internships, analyze job fit, get truthful resume suggestions, and track applications.

## Features

- Discover internships from the free public Remotive and Arbeitnow job APIs.
- Analyze a job description against your profile with a 0–100 suitability score, strengths, gaps, recommendations, and structured skill gaps.
- Upload a TXT or PDF resume and generate advisory tailoring suggestions locally; no paid parsing service is used.
- Save jobs to a SQLite-backed tracker and update status, notes, and match score.
- Save and reload your profile between sessions.

## Tech stack

- Backend: Python, FastAPI, SQLAlchemy, SQLite locally, optional Postgres in production.
- Frontend: React, Vite, BrowserRouter.
- AI: Gemini direct as primary provider with NVIDIA direct as fallback/additional provider, plus optional local LiteLLM proxy. Provider keys stay backend-only.

## Pages and routes

| Route | Purpose | Access |
|---|---|---|
| `/` | Public landing page | Public |
| `/app` | Dashboard with job discovery, analysis, resume assist, tracker, and profile | Protected in public deployments via single-user Basic auth |
| `/privacy` | Privacy information | Public |
| `/terms` | Terms of use | Public |
| custom 404 | Shown for unknown routes | Public |

## Quick start (local development)

### 1. Configure environment

```powershell
Copy-Item .env.example .env
```

Fill in `GEMINI_API_KEY` in `.env` with your own free key. Never commit `.env` or share real keys. SQLite is the default local database.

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

## Local verification commands

```powershell
cd backend
python -m pytest -q

cd ../frontend
npm run lint
npm run build
```

See `PROJECT.md` for architecture, environment variable reference, API endpoints, limitations, and the latest verification results. See `PROGRESS.md` for the dated development and verification log.

## Automation (safe/free mode)

- The dashboard includes an **Automation** panel for safe discovery/evaluation settings, pause/resume/emergency stop, and manual run.
- `POST /api/automation/run` discovers jobs from Remotive/Arbeitnow, deduplicates, evaluates fit with configured AI (Gemini/NVIDIA), and queues eligible items for **manual review**. It does **not** submit real applications automatically.
- Optional scheduled trigger: `.github/workflows/scheduled-discovery.yml` can call the deployed app when `APP_URL` and `AUTOMATION_SECRET` GitHub secrets are set.
- Local mock browser automation (no real applications):
  1. `python -m uvicorn scripts.mock_apply_site:app --port 8765`
  2. `python scripts/run_mock_automation.py` (requires Playwright + browser installed locally)
- Limitations: no CAPTCHA/OTP bypass, no login bypass, no real external auto-submission in cloud mode. Real submissions require a permitted, verified local flow and human review.

## Vercel deployment

`vercel.json` configures Vercel Services with a Vite `web` service and a FastAPI `api` service. Top-level rewrites send `/api` and `/api/*` to the API service and all other paths to the frontend service so BrowserRouter routes such as `/app`, `/privacy`, and `/terms` load correctly. `VITE_API_BASE=/api` (the default) keeps frontend calls same-origin.

The project is rooted at the repository root, and a free Supabase Postgres resource is connected through the Marketplace integration. The backend reads the pooled `POSTGRES_URL` automatically when `DATABASE_URL` is not explicitly set.

Production AI uses backend-only Vercel environment variables (`GEMINI_API_KEY` primary, `NVIDIA_API_KEY` fallback/additional). Optionally set `APP_ACCESS_USER` and `APP_ACCESS_PASSWORD` to enable single-user Basic auth. Never put provider keys in frontend env vars or commit them. See `PROJECT.md` for the full checklist.

## Security

- `.env`, local databases, uploaded resumes, and generated artifacts are gitignored.
- Only `.env.example` files with blank placeholders are committed.
- AI provider keys are read only by the backend and are never sent to the frontend or printed in logs.
- Single-user Basic auth is available for public deployments via `APP_ACCESS_USER` and `APP_ACCESS_PASSWORD`.

AI suggestions are advisory. Verify all claims before applying.
