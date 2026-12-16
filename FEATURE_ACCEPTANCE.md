# Feature Acceptance

Acceptance is based on recorded evidence. Local mock-based checks do not prove live provider, job-source, or production behavior.

## Status summary

| Feature | Status | Notes |
|---|---|---|
| 1. Resume and candidate profile system | **NOT ACCEPTED** | Core flows exist, but real PDF/browser upload and tailored download verification are incomplete; tailoring is not fully grounded in verified structured profile fields. |
| 2. Job discovery and management | **LOCALLY VERIFIED** | Existing API/UI and prior local E2E evidence are documented below. Live source availability and live PostgreSQL migration remain unverified. |
| 3. AI job matching and scoring | **COMPLETE / ACCEPTED** | Pushed to `origin/main` as `557bedff8725d2cc8d78252492ea4738fb56a127`; remote head verified. |
| 4. Application tracking | **COMPLETE / ACCEPTED** | Tracker create/view/edit, URL duplicate handling, persistence, timestamps, and Feature 3 score synchronization passed local backend and mocked-browser checks. |

## Feature 1 — Resume and candidate profile system

**Status: NOT ACCEPTED.** The backend and frontend include profile extras, resume extraction, review/apply, version history/comparison, and tailored PDF/DOCX paths. Local API tests cover TXT/DOCX extraction and profile/version persistence. The following acceptance gaps remain:

- Real PDF extraction and browser upload/download flows have not been independently verified in this pass.
- Tailoring is not yet demonstrated to be grounded only in user-verified structured profile data.
- Scanned-document OCR is not implemented.

Do not represent Feature 1 as accepted until these gaps are resolved or explicitly waived.

## Feature 2 — Job discovery and management

**Status: LOCALLY VERIFIED.** The app has normalized Remotive, Arbeitnow, and best-effort Jobicy listings, persistence/deduplication/expiry, filtering, sorting, pagination, details, saved searches, and tracker handoff. Prior local E2E evidence records 39 passing checks with deterministic mocked source responses. This task's browser regressions also exercised Discover filtering, pagination, saved searches, details, and tracker handoff using mocked API responses.

Limitations: live upstream availability and live Supabase/PostgreSQL migration were not verified in this pass; mocked source results are not live-provider verification.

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

Feature 4 is **complete and accepted** based on these local tests. Feature 1 remains **not accepted**; Feature 2 remains **locally verified**; Feature 3 remains **complete / accepted**.

## Feature 5 roadmap status

The repository's acceptance roadmap defines Features 1–4 but does not state Feature 5 requirements. `PROJECT.md` is a descriptive product inventory, and its existing Profile and Automation items do not specify a next numbered feature or a new scope; no matching GitHub issue or pull request was found. Feature 5 implementation is therefore **not started** rather than guessed. A roadmap/PRD requirement is needed to continue without inventing scope or overlapping Feature 1.
