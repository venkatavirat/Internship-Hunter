# AI Internship Hunter

A free-tier, private-by-deployment web app that helps students discover internships, analyze job fit, get truthful resume/cover-letter suggestions, generate a tailored PDF, and track applications safely.

**Production:** `https://internship-hunter-jet.vercel.app` (Vercel SSO deployment protection enabled; use `vercel curl` for protected checks).

## Features

- Discover internships from the free public Remotive and Arbeitnow job APIs.
- Analyze a job description against your profile with a 0–100 suitability score, strengths, gaps, recommendations, and structured skill gaps.
- Upload a TXT or PDF resume and generate advisory tailoring suggestions locally; no paid parsing service is used.
- Generate a tailored resume PDF from candidate-provided information.
- Save jobs to a tracker and update status, notes, and match score.
- Save and reload your profile between sessions.
- Safe automation: discovery, dedupe, AI evaluation, preference filters, daily cap, emergency stop, and a manual-review queue. No real external auto-submission.

## Tech stack

- Backend: Python, FastAPI, SQLAlchemy, SQLite locally, Supabase Postgres in production.
- Frontend: React, Vite, BrowserRouter.
- AI: Gemini direct is the verified provider; NVIDIA direct is wired as an additional/fallback provider; optional local LiteLLM proxy. Provider keys stay backend-only.
- Deployment: Vercel Services (`web` + `api`) with Vercel SSO protection.

## Pages and routes

| Route | Purpose | Access |
|---|---|---|
| `/` | Public landing page | Protected by Vercel SSO on the deployed URL |
| `/app` | Dashboard with discovery, analysis, resume assist, PDF, tracker, profile, and automation | Protected by Vercel SSO; optional Basic auth |
| `/privacy` | Privacy information | Protected by Vercel SSO on the deployed URL |
| `/terms` | Terms of use | Protected by Vercel SSO on the deployed URL |
| custom 404 | Shown for unknown routes | Protected by Vercel SSO on the deployed URL |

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
python -m pytest -q                 # 22 passed

cd ../frontend
npm run lint
npm run build

cd ..
$env:E2E_BASE_URL='http://127.0.0.1:5173/app'
python scripts/e2e_workflow.py      # E2E OK
```

See `PROJECT.md` for architecture, environment variables, API endpoints, deployment details, and verification evidence. See `PROGRESS.md` for the dated development log.

## Automation (safe/free mode)

- The dashboard includes an **Automation** panel for safe discovery/evaluation settings, pause/resume/emergency stop, manual run, counts, and logs.
- `POST /api/automation/run` discovers jobs from Remotive/Arbeitnow, deduplicates, evaluates fit with configured AI, and queues eligible items for **manual review**. It does **not** submit real applications automatically.
- Optional scheduled trigger: `.github/workflows/scheduled-discovery.yml` can call the deployed app when GitHub secrets `APP_URL` and `AUTOMATION_SECRET` are set. A scheduled cloud run has **not** been verified; do not claim it is active.
- Local mock browser automation (no real applications):

```powershell
python -m uvicorn scripts.mock_apply_site:app --host 127.0.0.1 --port 8765
python scripts/run_mock_automation.py    # RESULT: Application submitted
```

- Limitations: no CAPTCHA/OTP bypass, no login bypass, no real external auto-submission in cloud mode, and no verified free cloud browser worker. Real submissions require a permitted, human-reviewed local flow.

## Vercel deployment

`vercel.json` configures Vercel Services with a Vite `web` service and a FastAPI `api` service. Top-level rewrites send `/api` and `/api/*` to the API service and all other paths to the frontend service so BrowserRouter routes such as `/app`, `/privacy`, and `/terms` load correctly. `VITE_API_BASE=/api` (the default) keeps frontend calls same-origin.

The project is rooted at the repository root, and a free Supabase Postgres resource is connected through the Marketplace integration. The backend reads the pooled `POSTGRES_URL` automatically when `DATABASE_URL` is not explicitly set.

Production AI uses backend-only Vercel environment variables (`GEMINI_API_KEY` primary, `NVIDIA_API_KEY` fallback/additional). Gemini was verified live in production; NVIDIA requests were attempted in production but the configured models were unavailable with the configured key, so Gemini fallback handled the request. `AI_PROVIDER_MODE` is restored to `auto`. Optionally set `APP_ACCESS_USER` and `APP_ACCESS_PASSWORD` for single-user Basic auth in addition to Vercel SSO. Never put provider keys in frontend env vars or commit them.

## Security

- `.env`, local databases, uploaded resumes, and generated artifacts are gitignored.
- Only `.env.example` files with blank placeholders are committed.
- AI provider keys are read only by the backend and are never sent to the frontend or printed in logs.
- Vercel SSO deployment protection remains enabled; protected checks use `vercel curl`.
- Optional single-user Basic auth is available via `APP_ACCESS_USER` and `APP_ACCESS_PASSWORD`.
- Browser automation targets only a local mock site in tests; no access controls are bypassed.

AI suggestions are advisory. Verify all claims before applying.
