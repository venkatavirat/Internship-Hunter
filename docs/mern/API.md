# MERN REST API

Base paths: `/api` and `/api/v1` (identical routers). JSON bodies unless noted. Cookie session auth; mutations from cookie sessions require the CSRF header (`x-csrf-token`) matching the `ih_mern_csrf` cookie. Errors use `{ "detail": "..." }` (compatible with the legacy UI) with appropriate HTTP status.

## Public / meta

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/health` | Liveness/database/config summary. No secrets. |
| GET | `/auth/status` | `authenticated`, user summary, `demo_available`. |
| GET | `/jobs/search` | Public job search: `q`, source/location/country/skills/work_mode/category/sort/page/limit/include_stale`. |
| GET | `/jobs/suggestions?q=` | Role/skill suggestions. |
| GET | `/jobs/:jobId` | Job detail. |
| POST | `/auth/register` | Rate-limited registration; sets session + CSRF cookies. |
| POST | `/auth/login` | Rate-limited login; sets cookies. |
| POST | `/auth/demo` | Demo login only when explicitly enabled outside production. |
| POST | `/auth/logout` | Clears session server-side and cookies (CSRF required when logged in). |
| GET | `/auth/me` | Current user. |
| POST | `/analyze` | JD analysis and deterministic match explanation; AI used only if available/free, otherwise rule-based fallback clearly labeled. |

## Authenticated user data

| Method | Path | Notes |
| --- | --- | --- |
| GET/PUT | `/profile` | User profile read/update. |
| GET | `/ai/status` | Legacy-shaped provider status, quotas, models, usage, routes. |
| GET/POST | `/saved-searches` | List/create saved searches (filters normalized). |
| PUT/DELETE | `/saved-searches/:searchId` | Update/delete owned saved search. |
| POST | `/jobs/match/batch` | Batch deterministic/AI-assisted matching against profile/resume. |
| GET/POST | `/jobs/:jobId/match` | Read/compute match for a job. |

## Resume workspace

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/resume/extract` | Multipart `file` (PDF/DOCX/TXT, max 5 MB) → text + structured fields; scanned PDFs return a clear OCR-unavailable error. |
| POST | `/resume/versions` | Create resume snapshot. |
| GET | `/resume/versions` | List versions (newest first). |
| GET | `/resume/versions/compare?left_id=&right_id=` | Text/skill diff. |
| GET | `/resume/versions/:versionId` | Version detail. |
| POST | `/resume/assist` | Resume assistance with AI + deterministic fallback. |
| POST | `/resume/preview` | Profile-only preview structure. |
| POST | `/resume/tailored-pdf`, `/resume/tailored-docx` | Download generated PDF/DOCX. |

## Applications tracker + CSV

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/applications/stats` | Real DB counts/conversion stats. |
| GET | `/applications` | Search/filter/sort/pagination; status, company, source, dates, follow-up flags. |
| POST | `/applications` | Manual/save from job; duplicate normalized-URL protection. |
| GET | `/applications/:appId` | Detail. |
| GET | `/applications/:appId/history` | Status events timeline. |
| PATCH | `/applications/:appId` | Edit fields/status; records status event. |
| DELETE | `/applications/:appId` | Delete owned application. |
| POST | `/applications/import` | Multipart CSV `file` with `mode=preview|import`; validation and duplicate detection. |

## Email integrations (read-only scopes)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/emails/overview` | Aggregated panel data (settings, accounts, review queue, recent sync, top-level sync fields). |
| GET | `/emails/accounts` | Connected accounts (tokens never returned). |
| GET | `/emails/status` | Provider configuration/connection status. |
| POST | `/emails/connect/:provider` | `gmail` or `outlook`; returns OAuth authorize URL. |
| GET | `/emails/oauth/:provider/callback` | Validates state, exchanges code, stores encrypted tokens (read-only scopes). |
| POST | `/emails/accounts/:accountId/sync` | Trigger sync for one owned account. |
| DELETE | `/emails/accounts/:accountId` | Disconnect, revoke when possible, delete tokens, preserve app records. |
| GET | `/emails/messages` | List/review queue with pagination/filter. |
| POST | `/emails/messages/:messageId/action` | Review action: correct classification/status or reassign/link application. |
| PUT | `/emails/settings` | Sync settings/frequency. |
| POST | `/emails/sync` | Sync user's due accounts. |
| POST | `/emails/sync-scheduled` | Multi-user sync; scheduler secret or authenticated user subset. |

## Automation

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/automation/status` | Settings, latest run, queue summary, logs, running state. |
| PUT | `/automation/settings` | Update per-user discovery/email settings. |
| POST | `/automation/run` | Manual run (user) or all-users scheduled run with `X-Automation-Secret`. |
| POST | `/automation/pause`, `/resume`, `/stop` | Pause/resume scheduling or stop the current run. |
| POST | `/automation/queue/:itemId/approve` | Convert staged discovery into an application. |
| POST | `/automation/queue/:itemId/dismiss` | Dismiss staged item. |
| POST | `/automation/jobs` | Stage discovered/imported jobs into review queue. |

## Admin/diagnostics

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/admin/session` | Session/CSRF diagnostics for the current user (no secrets). |

## Socket.IO

Path `/socket.io`. Handshake authenticates using the session cookie. The server joins the socket to `user:<userId>` only; all emitted events are user-scoped: `job:discovery_progress`, `email:sync_completed`, `application:updated`, `automation:run_updated`, `automation:completed`.
