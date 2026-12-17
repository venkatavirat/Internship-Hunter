# Feature Acceptance

Acceptance is based on recorded evidence. Local mock-based checks do not prove live provider, job-source, or production behavior.

## Status summary

| Feature | Status | Notes |
|---|---|---|
| 1. Resume and candidate profile system | **COMPLETE / ACCEPTED (LOCAL)** | Valid PDF/DOCX browser upload, profile edits/reload, history comparison, and profile-only PDF/DOCX downloads verified locally. |
| 2. Job discovery and management | **LOCALLY VERIFIED** | Browser regression checks pass; live Remotive/Arbeitnow smoke fetch passed. Full live-source coverage and PostgreSQL migration remain unverified. |
| 3. AI job matching and scoring | **COMPLETE / ACCEPTED** | Pushed to `origin/main` as `557bedff8725d2cc8d78252492ea4738fb56a127`; remote head verified. |
| 4. Application tracking | **COMPLETE / ACCEPTED** | Tracker create/view/edit, URL duplicate handling, persistence, timestamps, and Feature 3 score synchronization passed local backend and mocked-browser checks. |
| 5. Automation & scheduling | **COMPLETE / ACCEPTED (LOCAL)** | Safe discovery/evaluation, human-review queue, guarded scheduling, and stop/pause behavior passed backend and mocked-browser checks. Hosted scheduled execution remains unverified. |
| 6. Final integration, reliability & production readiness | **COMPLETE / ACCEPTED (LOCAL)** | User-approved integration scope completed and full local regression suites passed. Production, live providers, and live PostgreSQL migration remain unverified. |

## Internship Hunter 2.0 redesign — current implementation

**Status: IMPLEMENTATION IN PROGRESS / LOCALLY VERIFIED PARTIALLY.**

Verified locally:

- Backend pytest: **62 passed**.
- Frontend ESLint: **passed**.
- Frontend production build: **passed**.
- Python compileall: **passed**.
- Dynamic discovery has no initial role default; the search field is empty and custom text is supported.
- Public-source orchestration uses independent Remotive, Arbeitnow, and Jobicy adapters with timeout, status, partial-failure, dedupe, and refresh-cooldown behavior.
- Source, location, country, skills, work mode, employment type, sort, and expired-listing controls are implemented.

Not rerun in this redesign phase:

- Existing Playwright suites were deliberately left unchanged and not executed, following the latest implementation-phase testing instruction.
- Live source calls, live AI providers, live PostgreSQL migration, hosted Actions, and production deployment are not certified.

## Feature 1 — Resume and candidate profile system

**Status: COMPLETE / ACCEPTED (LOCAL).** The browser-to-local-API integration test uploaded generated, valid PDF and DOCX resume fixtures; displayed extracted fields; applied fields to the profile; saved and reloaded the profile; saved and compared resume versions; and downloaded PDF and DOCX files. Backend tests verify extracted PDF text, stored source filenames, and download document content.

- Resume downloads are generated without AI from saved profile fields only. The target role/job description may reorder existing sections but cannot add claims. Backend tests make an AI call fail if invoked and assert that generated documents contain saved candidate content, not fabricated claims.
- Empty profiles return a visible error instead of an empty success-shaped download. Uploads are capped at 5 MB; DOCX XML expansion is capped before parsing.
- The browser test uses generated test documents, not an actual user's resume. Scanned/image-only PDF OCR is not implemented. AI resume suggestions remain optional and were not live-tested in this acceptance run.

Acceptance is local; it does not certify external parsing services or production deployment.

## Feature 2 — Job discovery and management

**Status: LOCALLY VERIFIED.** The app has normalized Remotive, Arbeitnow, and best-effort Jobicy listings, persistence/deduplication/expiry, filtering, sorting, pagination, details, saved searches, and tracker handoff. Prior local E2E evidence records 39 passing checks with deterministic mocked source responses. This task's browser regressions also exercised Discover filtering, pagination, saved searches, details, and tracker handoff using mocked API responses. A low-volume live backend fetch normalized 50 results (8 Remotive, 42 Arbeitnow) with no warnings; Jobicy's public endpoint responded but returned no normalized results in the sample.

Limitations: the live fetch is a point-in-time smoke check, not a guarantee of upstream availability or comprehensive Jobicy parsing; live PostgreSQL migration remains unverified. Mocked browser responses are not live-source verification.

## Feature 3 — AI job matching and scoring

**Status: COMPLETE / ACCEPTED** (commit `557bedff8725d2cc8d78252492ea4738fb56a127`, pushed to `origin/main`; remote head verified).

### Behavior reviewed

- Deterministic score weights: required skills 35, preferred skills 10, projects 15, experience 15, education 10, eligibility 5, and location/work mode 10. Only assessable weighted points contribute to the normalized score; unavailable evidence is surfaced as insufficient data, not a match.
- Required/preferred skills are identified from explicitly labeled description sections and cross-checked against job skills/tags. Candidate skill evidence excludes interests and location; token-boundary matching distinguishes Java from JavaScript.
- Eligibility is not inferred from profile text. Detected constraints require manual verification and do not earn points.
- Confidence, component breakdown, missing skills, evidence, and data limitations accompany the score. Scores are estimates, not selection guarantees.
- AI is explanation-only: it cannot change deterministic score/category/weights or eligibility findings. Unconfigured/failed AI uses the deterministic result.
- Provider routing uses the existing hard ₹0 free-model policy. No paid model, trial, credits, or automatic billing path was enabled or tested.

### Cache and persistence

- Cache identity includes full normalized profile/job fingerprints and algorithm version `deterministic_v3`.
- Profile/job changes and force refresh bypass stale results. A deterministic-only cache can be upgraded when AI is later requested.
- Additive SQLite/PostgreSQL schema logic adds the version field and unique cache key; a SQLite legacy-schema migration test passes. Live PostgreSQL migration remains unverified.

### Verification evidence for this review

- Backend: `python -m pytest -q` — **51 passed**.
- Frontend: `npm run -s lint` — **passed**.
- Frontend: `npm run -s build` — **passed**.
- Playwright: `npm run test:e2e -- --reporter=line` — **3 passed**. Covers individual match, refresh, batch match, reload persistence, profile/job cache invalidation, incomplete profile, deterministic fallback, Discover filters/pagination/saved searches/details/tracker, and TXT resume extraction UI. API responses are deterministic mocks; this is browser integration evidence, not live API/provider verification.
- No live AI provider calls, live PostgreSQL migration, production deployment, or real application submission was performed.

## Feature 4 — Application tracking

This is the exact next feature named in the project roadmap. Existing tracker CRUD, status editing, notes, duplicate-URL handling, and save-job handoff are partial foundations. Feature 4 depends on candidate/profile data (Feature 1), persisted job listings (Feature 2), and optional match results (Feature 3).

### Completed implementation

- Discover saves matched jobs with their current score; new, refreshed, cached, AI-upgraded, and batch match results synchronize tracked rows by source URL or `(source, external_id)`. The visible tracker updates immediately.
- Tracker rows support editing role, company, location, posting URL, status, and notes. Updates persist; `created_at` is preserved and `updated_at` advances on edits.
- Re-saving the exact same non-empty URL returns the existing tracker row. Editing a URL to one already tracked returns HTTP 409 instead of creating a duplicate.
- Corrupt or incomplete cached match results fail with an explicit refresh instruction (HTTP 409) rather than a success-shaped fallback.

### Verification evidence and limitations

- Backend: `python -m pytest -q` — **53 passed**, including API CRUD, duplicate creation/edit rejection, field validation, timestamp preservation/update, score synchronization, and corrupt-cache error handling.
- Frontend: `npm run -s lint` — **passed**; `npm run -s build` — **passed**.
- Playwright: `npm run -s test:e2e -- --reporter=line` — **4 passed**. Mocked browser flows cover save/view, duplicate save, edits to details/status/notes, full-page reload persistence, empty/error states, match-score visibility/update, and Feature 1–3 regressions.
- Mock responses are not live-provider or production verification. Live PostgreSQL compatibility, live AI, and production behavior remain unverified. No real application was submitted.
- No separate PRD defining status history or follow-up fields was found; those were not added.

Feature 4 is **complete and accepted** based on these local tests. Feature 1 is **complete / accepted locally**; Feature 2 remains **locally verified**; Feature 3 remains **complete / accepted**.

## Feature 5 — Automation & scheduling

**Status: COMPLETE / ACCEPTED (LOCAL).** Implemented the Feature 5 scope supplied by the user from `ANTIGRAVITY_HANDOVER.md`, Section H. That handover file is not present in the repository, so the user-provided requirements were the implementation source; no additional behavior was inferred.

### Completed implementation

- Scheduled discovery requires a configured `AUTOMATION_SECRET`; the hosted workflow fails clearly if either `APP_URL` or `AUTOMATION_SECRET` is absent, calls only the discovery/evaluation endpoint, validates the response, and fails on unsuccessful runs or any non-zero `submitted` count.
- A valid automation secret authorizes only `/automation/run` and identifies that request as scheduled. Dashboard settings, status, pause/resume, and emergency-stop controls continue to require application authentication. Invalid/missing scheduler credentials do not silently become unauthenticated scheduled access.
- Emergency stop blocks work; paused runs and disabled scheduled runs are skipped before external discovery. Settings are rechecked while processing and before queueing.
- Automation uses existing discovery and suitability evaluation, then places eligible jobs in the human-review queue. It never submits an application or bypasses login, CAPTCHA, OTP, or anti-bot controls. Existing free-only provider routing is unchanged.
- Dashboard settings remain editable and synchronize after save/control actions; failed, stopped, and skipped results are surfaced distinctly.

### Verification evidence and limitations

- Backend: `python -m pytest -q` — **54 passed**, including scheduler-secret enforcement, separation from dashboard controls, manual-vs-scheduled run classification, disabled/paused gates, and no submissions.
- Frontend: `npm run -s lint` — **passed**; `npm run -s build` — **passed**.
- Playwright: `npm run -s test:e2e -- --reporter=line` — **5 passed**. Mocked browser workflows cover settings edits, human-review queue counts, empty state, manual run, pause/resume, emergency stop, and Feature 1–4 regression flows. External providers and API responses are mocked; this does not prove live provider behavior.
- Workflow YAML parsed locally and its schedule/dispatch triggers were verified. The GitHub Actions workflow has not completed a hosted run; repository secrets and a live `APP_URL` were not inspected or assumed.
- Live scheduled execution, production behavior, sustained upstream availability, and live database migration remain unverified. No paid provider path was added; no real application was submitted.

## Feature 6 — Final integration, reliability & production readiness

The repository contained no authoritative Feature 6 PRD/roadmap entry or additional numbered feature specification. This scope was supplied and approved by the user: integrate and stabilize Features 1–5, close verifiable acceptance gaps, preserve strict ₹0 AI behavior, run full regressions, and document production limitations. No Feature 7 work was started.

### Completed and verified locally

- Resume PDF/DOCX downloads render only saved profile information; AI suggestions cannot enter downloaded documents. Job context can only reorder saved sections.
- Resume upload reads no more than 5 MB, and DOCX XML is size-limited before expansion/parsing.
- Resume source filenames are persisted and displayed in version history. Resume upload/download/version actions expose busy, error, and empty states.
- The browser integration test uses a temporary SQLite database and generated valid PDF/DOCX fixtures; it exercises browser uploads, extraction, profile apply/save/reload, version save/compare, and PDF/DOCX downloads. Mocked Playwright cases continue to cover Features 2–5.
- The Playwright integration server explicitly disables provider credentials, and no test made a live AI request. Matching fallback and the free-only provider restrictions remain covered by backend tests.

### Consolidated verification for this acceptance run

- Backend: `python -m pytest -q` — **60 passed**.
- Python compilation: `python -m compileall -q app tests e2e_server.py` — **passed**.
- Frontend: `npm run lint` — **passed**.
- Frontend: `npm run build` — **passed**.
- Playwright: `npm run test:e2e -- --workers=1 --reporter=line` — **6 passed**. Five browser workflows use deterministic API mocks; one uses the local FastAPI app and temporary SQLite database for actual resume/profile/history/download endpoints.
- No live AI provider, production database, hosted GitHub Actions run, or production deployment was exercised. A low-volume read-only live job fetch returned 50 normalized Remotive/Arbeitnow jobs with no warnings; Jobicy returned no normalized result in that sample.

### Acceptance and limitations

- Features 1, 3, 4, and 5 are accepted based on local evidence; Feature 2 is locally verified but remains short of full external/PostgreSQL verification. Feature 6 is locally accepted as the user-approved integration/reliability scope.
- AI paths are implemented but no provider was live-tested in this run. Historical repository notes record Gemini success, failed NVIDIA credentials/models, and unverified LiteLLM; these are not current operational verification. See `PROJECT.md` for safe backend-only configuration guidance.
- SQLite migration/legacy-schema tests and PostgreSQL URL/engine configuration tests run locally; a live PostgreSQL migration was not performed. Vercel/production protection and hosted scheduling were not tested.
- No paid provider path, real application submission, deployment, CAPTCHA/OTP bypass, or authentication bypass was used.

## 2026-12-17 — External Applications, Complete Application Tracker & Email Automation

**Status: IMPLEMENTED; LOCAL + MOCKED-PROVIDER VERIFIED; PRODUCTION DEPLOYED; LIVE OAUTH BLOCKED BY CREDENTIALS.**

### Fully implemented and verified (local/automated)

- Email OAuth foundation: Gmail API and Microsoft Graph read-only scopes, one-time state, encrypted Fernet tokens, refresh/expiry and disconnect/revoke handling, truthful configuration/encryption status, user isolation, safe errors/logging.
- Deterministic classifier/extractor: confirmations, received acknowledgements, assessments, interviews/rescheduling, shortlists, offers, rejections, information requests, other updates; job alerts/newsletters/promotions ignored; untrusted email bodies never sent to AI.
- Sync/matching: high-confidence auto-create/link with non-regressing status advancement; medium-confidence review queue with accept/dismiss/reassign/correction; low-confidence ignore; dedupe by provider ID and Message-ID/content hash across accounts; email timeline linking.
- Tracker: requested record fields, 11 statuses (+ legacy), status history events with source/timestamp, table and Kanban views, search/status/company/source/date filters, sorting, pagination, detail/edit/delete confirmation, CSV preview/validation/duplicate detection/import, follow-ups, real DB statistics and conversion rates.
- Automation: scheduled email sync with incremental cursors, retry/rate-limit handling, duplicate-run locks, sync runs/errors/timestamps, per-user enable/frequency controls, manual sync, and GitHub Actions external cron call alongside discovery.
- Additive migrations preserve existing data; real DB copy check showed unchanged row counts and `integrity_check=ok`.

### Verification results

- Backend: `python -m compileall -q app tests && python -m pytest -q` → **91 passed**.
- Frontend: `npm run lint` → passed; `npm run build` → succeeded.
- Integration: synthetic-email lifecycle tests cover connect state/callback boundary, confirmation → assessment → interview → offer timeline, older email non-regression, job-alert ignore, medium review accept/dismiss, duplicate and cross-account dedupe, disconnect preserving applications, tracker CRUD/history/filters/stats/follow-ups, CSV validation/preview/commit, provider payload parsing/rate limits, token refresh, and scheduled sync.
- Production: Vercel deployment from commit `1ae32d2` is `Ready` at `https://internship-hunter-jet.vercel.app`; `/api/health` and `/api/auth/status` return `200`; existing job suggestions return `200`; new protected routes return `401` unauthenticated; production frontend bundle includes the new tracker features. `EMAIL_TOKEN_ENCRYPTION_KEY` and `OAUTH_REDIRECT_BASE` are set in Production.

### Blocked / not production-tested / not implemented

- **Blocked by credentials:** live Gmail and Outlook OAuth authorization, token exchange/refresh against provider servers, revocation, and real mailbox sync cannot be tested until OAuth client credentials and callback registration are supplied.
- **Implemented but not production-tested:** authenticated production email sync/review/CSV/tracker mutations, live PostgreSQL schema inspection, and live provider API calls. Tests replace provider HTTP calls with deterministic mocks.
- **Not implemented:** direct LinkedIn/Internshala/Wellfound/Indeed/Unstop/Naukri/company-portal history APIs (not publicly available without partner access; no scraping or ToS-violating automation added). CSV/manual/email import covers these sources. No AI-assisted extraction was added because deterministic parsing covered the required classification without sending email content to AI.
- **Not rerun:** legacy Playwright suite (paused per project direction); no paid services introduced.

