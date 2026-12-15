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
- AI: free Gemini direct API by default, with an optional local LiteLLM proxy. Provider keys stay backend-only.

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

See `PROJECT.md` for the previously verified test/smoke/E2E results, architecture, environment variable reference, API endpoints, limitations, and Vercel readiness notes. See `PROGRESS.md` for the dated development and verification log. No new test run is claimed by this documentation update.

## Vercel readiness (deployment pending user authorization)

`vercel.json` configures Vercel Services with a Vite `web` service and a FastAPI `api` service. Top-level rewrites send `/api` and `/api/*` to the API service and all other paths to the frontend service so BrowserRouter routes such as `/app`, `/privacy`, and `/terms` load correctly. The frontend should keep `VITE_API_BASE=/api` (the default); no separate backend origin is needed on Vercel.

Before deploying, set these in the Vercel project environment: a Postgres `DATABASE_URL` (`postgres://` or `postgresql://`), `DB_AUTO_CREATE` (usually `false` with managed Postgres), `GEMINI_API_KEY`, `FRONTEND_ORIGINS` including the deployed origin, and both `APP_ACCESS_USER` and `APP_ACCESS_PASSWORD`. SQLite and local files are not durable on Vercel, and the key stays backend-only. See `PROJECT.md` for the full checklist.

Nothing has been deployed or made live by this repository update.

## Security

- `.env`, local databases, uploaded resumes, and generated artifacts are gitignored.
- Only `.env.example` files with blank placeholders are committed.
- AI provider keys are read only by the backend and are never sent to the frontend or printed in logs.
- Single-user Basic auth is available for public deployments via `APP_ACCESS_USER` and `APP_ACCESS_PASSWORD`.

AI suggestions are advisory. Verify all claims before applying.
