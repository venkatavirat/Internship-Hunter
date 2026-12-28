# Internship Hunter — Project Status

Last updated: 2026-12-28

This is the authoritative handoff document for Internship Hunter.

> **2026-12-18 audit update:** The MERN migration was cancelled, PR #1 was closed, and the `feature/mern-migration` branch was deleted locally and remotely. The original React + Vite + FastAPI stack is retained. See [`docs/AUDIT_2026-12-18.md`](AUDIT_2026-12-18.md).

> **2026-12-28 stabilization update:** CSRF protection, Redis-backed rate limiting, resume metadata persistence, migration and Playwright test repairs were completed and verified locally. See [`backend/FINAL_REPORT.md`](../backend/FINAL_REPORT.md) for exact results. No deployment or production change was made.

## Current state

- **Production URL:** `https://internship-hunter-jet.vercel.app`
- **Deployment:** not changed by the 2026-12-28 pass. Previous verified production commit was `738ad72`.
- **Local verification:** 104 backend tests passed (1 skipped), frontend lint passed, production build passed, 8 Playwright E2E tests passed.
- **External integrations:** unchanged. Live AI, job-source, and email provider verification remains deferred to the next phase (`docs/INTEGRATION_BACKLOG.md`).

## Completed features

1. **Public job discovery:** Remotive, Arbeitnow, and Jobicy adapters; normalized listings; deduplication; keyword search, suggestions, filters, sorting, pagination, source status/freshness, and saved searches.
2. **Job Fit and AI intelligence:** deterministic weighted matching with transparent score breakdowns, required/preferred skill gaps, eligibility concerns, confidence labels, versioned cache, and optional free-only AI explanation. AI cannot change deterministic scores.
3. **Profile and resume workspace:** per-user profile, PDF/DOCX/TXT resume extraction, scanned-PDF detection, automatic upload snapshots, resume history/restore/compare, previews, profile-only PDF/DOCX exports, AI-assisted resume suggestions with deterministic fallback, and persisted version metadata (`keywords_to_add`, `formatting_tips`, `model_used`, `caution`).
4. **Complete Application Tracker:** lifecycle statuses, table and Kanban views, search/filter/company/source/date filters, sorting, pagination, detail view with edit/delete confirmation, status timeline, linked email timeline, follow-ups, real statistics/conversion rates, manual add, and CSV import with preview, validation, duplicate detection, and URL duplicate protection.
5. **External applications and read-only email sync:** Gmail API and Microsoft Graph OAuth 2.0 code with read-only scopes, multiple accounts per user, one-time user-bound state, Fernet-encrypted tokens, refresh/expiry handling, disconnect/revoke, deterministic classification/extraction, duplicate protection, high-confidence auto-linking/advancement, and a medium-confidence review queue.
6. **Human-reviewed automation:** scheduled discovery/evaluation queues roles for explicit human approval; pause, resume, emergency stop, daily limits, schedule frequency/timezone, logs, run history, queue review, multi-user scheduled processing, and duplicate-run prevention.
7. **Authentication and isolation:** HTTP-only session cookies (`ih_session`), PBKDF2 password hashes, hashed session tokens, session expiry/revocation, duplicate-registration race handled as HTTP 409, demo login disabled in production, `Secure` cookies in production, and user-scoped data access.
8. **CSRF protection (new):** session-bound synchronizer tokens stored in `user_sessions.csrf_token`. `GET /api/csrf-token` issues/stores a token for the authenticated session; state-changing cookie requests must send `X-CSRF-Token`; missing, malformed, random, or cross-session tokens return HTTP 403; logout is protected; login/register are exempt; frontend manages token fetch, attach, refresh-on-CSRF-403 only, and reset on session change.
9. **Rate limiting (hardened):** login (8 failures / 15 min per IP+email) and registration (30 per IP/hour). Uses Redis only when `AUTH_REDIS_URL` is explicitly set and reachable, with prefixed keys and atomic `INCR`; otherwise uses in-process storage. The backend test suite removes `AUTH_REDIS_URL` so tests use the fallback and stay isolated from local Redis.

## Architecture

- **Frontend:** React 19, Vite 6, React Router 7, Phosphor Icons, custom CSS (`frontend/src`). API calls use the credentialed fetch wrapper in `frontend/src/api.js` (including CSRF handling); dashboard state lives in `frontend/src/hooks/useDashboardState.js`.
- **Backend:** Python FastAPI, Pydantic, SQLAlchemy 2, Uvicorn (`backend/app`).
- **Database:** SQLite locally; PostgreSQL in production through `POSTGRES_URL`/`DATABASE_URL`. Startup `init_db()` uses idempotent additive statements behind an in-process lock (SQLite) or advisory lock (PostgreSQL). See `docs/DATABASE.md`.
- **AI routing:** backend-only free-first orchestration with a hard zero-paid policy; direct provider HTTP calls for Gemini, OpenRouter free-allowlisted, NVIDIA (disabled by default), local Ollama (disabled by default), optional LiteLLM proxy (disabled by default).
- **Deployment:** Vercel Services (`vercel.json`). **Scheduling:** `.github/workflows/scheduled-discovery.yml` calls `/api/automation/run` and `/api/emails/sync-scheduled` with `X-Automation-Secret`.

## Security status

- **CSRF:** fully implemented as described above and verified with two-session, rotation, and logout integration tests. Residual risks of the login/register exemption are documented in `backend/FINAL_REPORT.md`.
- **Session cookies:** `HttpOnly`, `SameSite=Lax` (configurable), `Secure` in production, `/` path, bounded max age.
- **Rate limiting:** Redis path verified against local Redis; in-process fallback preserved. Cross-instance serverless behavior not load-tested.
- **Authorization/isolation:** protected routers require session auth; queries filter by `user_id`; OAuth state is one-time, user-bound, and hashed; scheduler secret checks use constant-time comparison.
- **OAuth/tokens:** read-only scopes only, Fernet-encrypted tokens at rest, no tokens or full email bodies in logs.
- **Uploads/resumes:** file type/size validation and DOCX XML size guard covered by tests.
- **Secrets:** no secret, token, `.env`, or user data is committed.

## Verification results (2026-12-28)

- **Backend:** `.venv/Scripts/python.exe -m pytest -q` → **104 passed, 1 skipped**.
- **CSRF:** `pytest backend/tests/test_api.py -q -k csrf` → **3 passed** (two-session isolation, rotation, logout).
- **Frontend:** `npm run lint` passed; `npm run build` passed (large-chunk advisory only).
- **Playwright:** `npx playwright test` → **8 passed (37.5s)** covering mocked feature flows and real-backend tracker, email review, resume, and privacy/logout flows.
- **Database:** fresh SQLite init verified by tests; `user_sessions.csrf_token` additive migration verified on an old table and idempotent. PostgreSQL live verification blocked (no disposable instance available).
- **Redis:** local Redis instance reachable; record/limit/retry-after/clear verified using a dedicated prefixed key.

## Remaining blockers and limitations

1. **PostgreSQL live verification:** run `init_db()` and tests against a disposable PostgreSQL instance (no Docker/psql available in this environment).
2. **Gmail/Outlook OAuth credentials are missing.** Live mailbox connection and sync remain unverified; setup steps are in the previous handoff and `docs/INTEGRATION_BACKLOG.md`.
3. **Live AI and job-source providers:** credentials and live network verification deferred to the next phase.
4. **Cross-instance rate limiting:** local Redis verified; multi-instance serverless behavior not load-tested.
5. **No deployment performed:** production runs the previous verified commit; the 2026-12-28 changes are local/committed only.
6. **AI semantic matching and RAG are not implemented.**
7. **Frontend bundle size:** main JS bundle is over 500 kB after minification; route-level code splitting is recommended.

## Next development priorities

1. Verify PostgreSQL with a disposable instance and configure Redis (`AUTH_REDIS_URL`) for production multi-instance rate limiting.
2. Complete the external integration phase per `docs/INTEGRATION_BACKLOG.md` (AI providers, job sources, Gmail/Outlook).
3. Deploy the verified commit and re-run production smoke checks (health, auth status, protected-route 401s, scheduled workflow).
4. Reduce frontend bundle size with route-level code splitting.
