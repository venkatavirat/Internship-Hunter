# FEATURE_ACCEPTANCE.md

Generated: 2026-12-16 (sequential completion mode)
Rule: complete one feature at a time in dependency order. Do not mark complete without evidence.

## Status legend
- VERIFIED COMPLETE
- IMPLEMENTED, NOT VERIFIED
- BLOCKED
- NOT IMPLEMENTED

## Dependency-ordered queue

### 1. Resume and candidate profile system (CURRENT - stopped after this feature)
| Requirement | Status | Evidence / notes |
|---|---|---|
| PDF/DOCX upload | IMPLEMENTED, NOT VERIFIED | Backend `POST /api/resume/extract` accepts PDF/DOCX/TXT with size/type/empty validation (`backend/app/routers/resume.py`). Frontend upload accepts `.pdf,.docx,.txt` (`frontend/src/pages/dashboard/ResumePanel.jsx`). Automated tests cover TXT+DOCX extraction and unsupported type (`backend/tests/test_api.py`). No browser/E2E upload proof. |
| Text extraction and validation | VERIFIED (local automated) | TXT/DOCX extraction tests pass; unsupported type rejected (400). PDF path uses existing `pdfplumber` extractor with error handling; not separately re-tested with a real PDF in this pass. |
| Structured extraction of education, skills, projects, experience | IMPLEMENTED, NOT VERIFIED | Deterministic no-AI extractor added (`extract_structured_profile` in `backend/app/services/resume_service.py`) returns name/email/phone/links/skills/education/projects/experience/certifications/warnings. TXT/DOCX tests assert structured fields. Real-world resume formats not fully validated. |
| Editable candidate profile | VERIFIED (local automated/API) | Profile extended with phone/links/projects/experience/certifications (`backend/app/models/{db_models,schemas}.py`, `backend/app/routers/profile.py`, new `profile_extras` table). `PUT/GET /api/profile` persists extra fields (pytest). Frontend Profile form edits/saves these fields (`frontend/src/pages/dashboard/ProfilePanel.jsx`). |
| User verification/correction of extracted data | IMPLEMENTED, NOT VERIFIED | Resume panel shows extracted fields + warnings and "Apply to profile (empty fields)" then user reviews/saves in Profile. No dedicated confirmation workflow/E2E. |
| Persistent database storage | VERIFIED (local automated/API) | Profile extras persist via API test. Resume versions persist/list/compare via API tests (`/api/resume/versions*`). Uses existing SQLite/local DB init (`ResumeVersion`/`ProfileExtra` tables created by `init_db()`). |
| Resume version history | VERIFIED (local automated/API) | `POST/GET /api/resume/versions` implemented; create/list test passes. Frontend lists versions and can save version. |
| Resume comparison | VERIFIED (local automated/API) | `GET /api/resume/versions/compare` implemented (text diff + bullet/summary changes). Test passes. Frontend compare UI renders added/removed lines. |
| Job-specific resume tailoring using verified candidate information | PARTIAL / NOT VERIFIED | Existing AI tailoring endpoint (`/api/resume/assist`) remains; tailored PDF/DOCX endpoints exist. Tailoring still based on provided resume text/JD (and AI) not strictly grounded to verified structured profile fields; no live AI/provider verification. "Never invent" instruction remains in prompt but not independently proven. |
| PDF and DOCX generation | IMPLEMENTED, NOT VERIFIED | Existing PDF generator (`backend/app/services/pdf_service.py`) used; new DOCX generator added (`backend/app/services/docx_service.py`). Tailored download endpoints: `/api/resume/tailored-pdf` and `/api/resume/tailored-docx` (`backend/app/routers/resume.py`). No automated download-content test; DOCX/PDF generation depends on AI assist call. |
| Download endpoints and frontend integration | IMPLEMENTED, NOT VERIFIED | Frontend has Download PDF/DOCX buttons and API methods (`frontend/src/api.js`, `frontend/src/hooks/useDashboardState.js`, `frontend/src/pages/dashboard/ResumePanel.jsx`). Backend endpoints added. Not browser/E2E verified; requires AI assist success for tailored generation. |

**Feature 1 stop decision:** Core backend/data/UI plumbing landed and local automated checks pass, but Feature 1 is **not fully verified end-to-end** (missing Playwright E2E, no real PDF/DOCX browser download verification, tailoring not fully grounded to verified structured profile, OCR not implemented). Per instruction, stopped after Feature 1 and did not begin Feature 2.

### 2. Job discovery and management
| Requirement | Status | Evidence / notes |
|---|---|---|
| Complete Remotive/Arbeitnow integrations | PARTIAL | Existing integration present; not reworked this pass. |
| Additional legitimate free sources where permitted | NOT IMPLEMENTED |  |
| Normalize/dedupe/expire listings | PARTIAL | Basic dedupe exists; no expiry/removal lifecycle. |
| Save source URLs and discovery timestamps | PARTIAL |  |
| Location/country/remote-hybrid-onsite/internship filters | NOT IMPLEMENTED |  |
| Saved searches/preferences | NOT IMPLEMENTED |  |
| Reliable search/sorting/pagination | PARTIAL |  |
| Source outages/invalid listings handling | PARTIAL |  |

### 3. AI job matching
- PARTIAL / NOT IMPLEMENTED (not started this pass).

### 4. Application tracking
- PARTIAL (duplicate URL guard added earlier; broader lifecycle not implemented).

### 5. Automation
- PARTIAL / BLOCKED (workflow file exists; no real run/secret proof).

### 6. Monitoring and reliability
- NOT IMPLEMENTED as complete dashboard (basic health/AI status exist).

### 7. Frontend integration and responsive/accessibility improvements
- PARTIAL.

### 8. End-to-end testing and security audit
- PARTIAL (backend pytest + frontend lint/build pass; no Playwright E2E; no security audit).

### 9. Production and cloud verification
- BLOCKED (no authorized deploy/SSO verification; no GH Actions run evidence).

### 10. Documentation and final acceptance
- PARTIAL.

## Evidence (this pass)
- Backend tests: `cd backend && python -m pytest -q` => **31 passed**.
- Frontend lint: `cd frontend && npm run -s lint` => pass.
- Frontend build: `cd frontend && npm run -s build` => pass.
- No Playwright E2E run. No live AI provider calls. No deploy/commit/push.


## Feature 2 ? Job Discovery and Management (local progress, 2026-12-16)
**Status:** IMPLEMENTED, LOCALLY VERIFIED (Playwright E2E passed on local run). Do NOT start Feature 3 before commit/push of accepted Feature 2.

### Outcomes (current)
- [x] Remotive normalized + outage-safe warnings.
- [x] Arbeitnow normalized + outage-safe warnings.
- [~] Additional legitimate free source added as best-effort: Jobicy public JSON API (no scraping/CAPTCHA bypass; non-fatal).
- [x] Normalized schema persisted (`JobListing` + `JobOut`) with source/external_id/url/application_url/timestamps/country/work_mode/category/skills/salary/expiry flags.
- [x] Dedupe by normalized URL (fallback title/company/source key).
- [x] Stale listings marked expired (>45 days unseen), no deletion; `include_expired` supported.
- [x] Search/filter/sort/pagination/detail endpoints; Discover UI wired to real API.
- [x] Saved searches CRUD + UI; saved jobs uses existing tracker flow.
- [x] Source outages do not break app (warnings; persisted data remains queryable).

### Evidence
- [x] Backend tests: `cd backend && python -m pytest -q` ? **32 passed** (persistence/normalization/filter/detail/saved-search CRUD; deterministic mocked fetches).
- [x] Frontend: `npm run -s lint` pass; `npm run -s build` pass.
- [x] Playwright E2E (real local app, Chromium headless, deterministic mocked source responses): **39/39 passed**. Covered: dashboard/discover load; discovered jobs from persisted backend data; search by title/company/keyword; location & country filters; remote/hybrid/onsite filters; internship category filter; sort; pagination (API + UI next/prev); job detail with source/application URL; save to tracker; create/reuse/delete saved search; refresh persistence (jobs + tracker + saved search); empty/loading/error states; source-failure warning while page remains usable; partial source failure still shows results + warning.
- [ ] Real Supabase/Postgres migration verification (pending; SQLite additive migration path covered by code).

### Gaps / blockers
- Live upstream source availability not E2E-proven (tests use deterministic mocked fetches by design).
- Real Supabase/Postgres migration not exercised on a live Postgres instance.
- No production/Vercel verification (SSO-protected; no deploy performed).
