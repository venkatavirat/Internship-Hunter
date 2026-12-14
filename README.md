# AI Internship Hunter

A free, local-first web app that helps students discover internships, analyze job fit, get truthful resume suggestions, and track applications.

## Features

- Discover internships from the free public Remotive and Arbeitnow job APIs.
- Analyze a job description against your profile with a 0–100 suitability score, strengths, gaps, recommendations, and structured skill gaps.
- Upload a TXT or PDF resume and generate advisory tailoring suggestions locally; no paid parsing service is used.
- Save jobs to a SQLite-backed tracker and update status, notes, and match score.
- Save and reload your profile between sessions.

## Tech stack

- Backend: Python, FastAPI, SQLAlchemy, SQLite, `httpx`, `pdfplumber`.
- Frontend: React, Vite.
- AI: free Gemini direct API by default, with an optional local LiteLLM proxy. Provider keys stay backend-only.

## Quick start

### 1. Configure environment

```powershell
Copy-Item .env.example .env
```

Fill in `GEMINI_API_KEY` in `.env` with your own free key. Never commit `.env` or share real keys.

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

Open `http://localhost:5173`. The Vite dev server proxies `/api` to the backend.

## Tests

```powershell
cd backend
python -m pytest -q

cd ../frontend
npm run lint
npm run build
```

See `PROJECT.md` for the full architecture, environment variable reference, API endpoints, verification results, limitations, and free deployment guidance. See `PROGRESS.md` for the development and verification log.

## Security

- `.env`, local databases, uploaded resumes, and generated artifacts are gitignored.
- Only `.env.example` files with blank placeholders are committed.
- AI provider keys are read only by the backend and are never sent to the frontend or printed in logs.
- Optional single-user Basic auth is available for public deployments via `APP_ACCESS_USER` and `APP_ACCESS_PASSWORD`.

AI suggestions are advisory. Verify all claims before applying.
