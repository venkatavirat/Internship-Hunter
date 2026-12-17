# Internship Hunter — Engineering Handoff

> Up-to-date engineering reference after completing **Phases 0–9**.
> Local state (`data/internship_hunter.db`, `.env`, `data/dev_demo_credentials.txt`) is preserved and gitignored.

---

## 1. Platform Overview & Architecture

Internship Hunter is a local-first, full-stack internship discovery and application workspace built with **React 19 + Vite 6** (`frontend/`) and **FastAPI + SQLAlchemy + Pydantic** (`backend/`).

### Key Architectural Guarantees
- **Public Discovery + Private Personal Workspace:** `/api/jobs/search`, `/api/jobs/suggestions`, `/api/jobs/{job_id}`, `/api/health`, `/api/auth/status`, `/api/auth/login`, `/api/auth/register`, `/api/auth/demo`, and `/api/auth/logout` are publicly reachable. Profile, Job Fit (`/api/analyze`), Resume upload/tailoring/versions/exports, Application Tracker (`/api/applications`), Automation (`/api/automation/*` except secret-authenticated cron runs), and AI Diagnostics (`/api/ai/status`) strictly require authentication (`HTTP 401` when unauthenticated) and isolate all records by `user_id`.
- **HTTP-Only Cookie Sessions:** [`auth_service.py`](backend/app/services/auth_service.py) stores salted PBKDF2 password hashes on `users` and SHA-256 token hashes on `user_sessions`, issuing `ih_session` HTTP-only cookies (`credentials: 'include'` in [`frontend/src/api.js`](frontend/src/api.js)). Legacy Basic auth (`APP_ACCESS_USER` / `APP_ACCESS_PASSWORD`) and `X-Automation-Secret` compatibility are preserved solely for scripts and `.github/workflows/scheduled-discovery.yml`.
- **Free-First AI + Deterministic Fallback:** Provider selection honors strict zero-spend allowlists in [`ai_policy.py`](backend/app/services/ai_policy.py). When AI keys are absent, circuit-broken, quota-exhausted, or returning invalid payloads, [`matching_service.py`](backend/app/services/matching_service.py), [`analysis_service.py`](backend/app/services/analysis_service.py), [`resume_service.py`](backend/app/services/resume_service.py), and [`automation_service.py`](backend/app/services/automation_service.py) degrade cleanly to deterministic rule-based evaluation and label responses transparently (`ai_used=false`, `analysis_mode="deterministic"` or `"rule_based"`).

---

## 2. Database Schema & Non-Destructive Migrations

SQLAlchemy models live in [`backend/app/models/db_models.py`](backend/app/models/db_models.py):
- **Auth & Sessions:** `User`, `UserSession`
- **Candidate Data (per-user `user_id`):** `Profile`, `ProfileExtra`, `ResumeVersion`, `SavedSearch`
- **Discovery & Matching:** `JobListing`, `JobSourceState`, `MatchResult` (unique key on `(COALESCE(user_id, 0), job_id, profile_fingerprint, job_fingerprint, algorithm_version)`)
- **Tracker:** `Application` (`origin` `manual|discovery|automation|email|csv`, extended fields for employment type, salary, resume/cover letter, recruiter, next action, interview date, assessment deadline, follow-up completion; status lifecycle + legacy statuses), `ApplicationEvent` (status history/audit trail)
- **External Email Sync (per-user `user_id`):** `EmailAccount`, `EmailOAuthState`, `EmailMessage`, `EmailSyncRun`; read-only Gmail/Microsoft Graph OAuth with Fernet-encrypted tokens (`EMAIL_TOKEN_ENCRYPTION_KEY` required in production)
- **Automation (per-user `user_id`):** `AutomationSettings` (`default_query`, `schedule_frequency`, `schedule_timezone`, criteria & safety switches), `AutomationRun`, `AutomationQueueItem` (`pending|approved|dismissed`, linked `application_id`), `AutomationLog`
- **AI Tracking:** `AIUsageDaily`, `AICacheEntry`

Startup `init_db()` in [`backend/app/db.py`](backend/app/db.py) calls `Base.metadata.create_all` followed by idempotent `ALTER TABLE` / index migrations (`_ensure_sqlite_columns`, `_ensure_user_ownership_columns`, `_ensure_application_columns`, `_ensure_automation_columns`, `_ensure_match_result_schema`) compatible with SQLite and PostgreSQL. Never delete `data/internship_hunter.db`. New email/lifecycle tables and additive application/automation columns were verified on a temporary copy of the real DB (`integrity_check=ok`, row counts unchanged).

---

## 3. Feature Summary Across Completed Phases

| Phase | Commit | Key Delivered Scope |
|---|---|---|
| Phase 1 | `0fd25ce` | Fixed startup, validator deps, public discovery routing, router auth signatures, user cache key (`COALESCE(user_id, 0)`) |
| Phase 2 | `c5b5e5c` | Cookie-session auth (`ih_session`), strict `401` enforcement, `POST /api/auth/demo`, `backend/scripts/seed_demo.py`, `AuthModal.jsx` |
| Phase 3 | `1047b33` | Verified Remotive, Arbeitnow, Jobicy adapters; cross-source `(title, company)` dedupe; filters, pagination, inline saved searches |
| Phase 4 | `e66ee2f` | Circuit breaker + free-model enforcement, multi-line JD extraction, deterministic fallback + explicit provenance UI (`AnalyzePanel.jsx`) |
| Phase 5 | `0516b76` | Scanned-PDF detection, `defusedxml` DOCX parsing, editable extracted fields, preserved upload snapshots, `POST /api/resume/preview`, version diff/restore |
| Phase 6 | `d673edf` | Full pipeline stages (`interested` -> `applied` -> `assessment` -> `interview` -> `offer` / `rejected` / `withdrawn`), dates, `GET /api/applications/stats`, normalized-URL duplicate preservation |
| Phase 7 | `c483ed7` | Per-user `AutomationQueueItem` review queue, approve/dismiss endpoints, configurable schedule frequency & timezone, overlapping-run guard, deterministic eval fallback, demo credential seeding verification |
| Phase 8 | `03eb9f5` | SaaS UI/UX polish: `?tab=` routing, sidebar badges & independent scroll, fixed tablet 4x2 nav grid, accurate landing/legal copy, semantic AI status pills, Confirm/Cancel tracker delete |
| Phase 9 | _(HEAD)_ | Final validation (`pytest`, `compileall`, `eslint`, `vite build`), repository/secret hygiene audit, `README.md` & `HANDOFF.md` rewrite |

---

## 4. Development & Verification Commands

Run from repository root:

```powershell
# Seed or verify local dev demo user (requires APP_ENV=development & AUTH_DEMO_ENABLED=true in .env)
.\.venv\Scripts\python.exe backend\scripts\seed_demo.py

# Backend syntax + test suite
cd backend
..\.venv\Scripts\python.exe -m compileall -q app tests scripts
..\.venv\Scripts\python.exe -m pytest -q

# Start backend API (port 8000)
..\.venv\Scripts\python.exe run.py
```

```powershell
# Frontend lint, build, and dev server (port 5173)
cd frontend
npm run lint
npm run build
npm run dev
```

---

## 5. Operational Notes & Known Constraints

1. **Secrets & `.gitignore`:** `.env`, `.env.*` (except `.env.example`), `data/`, `*.db`, `dev_demo_credentials.txt`, `.venv/`, and `frontend/node_modules/` are excluded via [`.gitignore`](.gitignore). Verify `git status` before committing.
2. **Git on Proxied Windows Environments:** If system TLS (`schannel`) hits proxy/revocation errors during `git push` or `git fetch`, use `git -c http.sslBackend=openssl` with `$env:GIT_TERMINAL_PROMPT = "0"`.
3. **Production Deployment (`vercel.json`):** Configure `DATABASE_URL` or `POSTGRES_URL`, `APP_ENV=production` (disables dev demo login automatically), `SESSION_COOKIE_SECURE=true`, `FRONTEND_ORIGINS`, and optional `GEMINI_API_KEY` / `AUTOMATION_SECRET` in hosting environment variables. For email sync also set `EMAIL_TOKEN_ENCRYPTION_KEY` (required in production) and optionally `OAUTH_REDIRECT_BASE` (canonical public origin for OAuth callbacks), plus `GMAIL_CLIENT_ID`/`GMAIL_CLIENT_SECRET` and `OUTLOOK_CLIENT_ID`/`OUTLOOK_CLIENT_SECRET` (`OUTLOOK_TENANT`, default `common`). Register callback URIs `<origin>/api/emails/oauth/gmail/callback` and `<origin>/api/emails/oauth/outlook/callback`. Do not use local SQLite on serverless filesystems. Production currently has `EMAIL_TOKEN_ENCRYPTION_KEY` and `OAUTH_REDIRECT_BASE` set; Gmail/Outlook client credentials are not set, so provider buttons remain disabled until configured.
4. **Known Product Constraints:**
   - Image-only scanned PDFs return a `ScannedPDFError` guidance message because OCR is not integrated.
   - Scheduled automation does not run an in-process background worker thread; trigger `/api/automation/run` and `/api/emails/sync-scheduled` externally via cron / GitHub Actions with `X-Automation-Secret`.
   - Browser E2E specs in `frontend/tests/` use Playwright and were intentionally not rerun per project direction; backend integration/regression coverage (`91` tests in `backend/tests/`, including `test_lifecycle.py`) plus ESLint + Vite production builds cover core behavior.
   - Live Gmail/Outlook OAuth connections remain untested until provider OAuth client credentials are configured; provider HTTP calls are mocked in tests.
