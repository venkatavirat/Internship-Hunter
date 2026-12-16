# Internship Hunter — Project Status

## Current acceptance state

- **Feature 1 — Resume and candidate profile:** not accepted. The core profile/resume flows exist, but real PDF/browser upload and tailored download verification remain incomplete, and tailoring has not been proven to use only verified structured profile fields.
- **Feature 2 — Job discovery and management:** locally verified. Prior local E2E evidence covers mocked sources; live upstream availability and live PostgreSQL migration are not verified here.
- **Feature 3 — AI job matching and scoring:** complete and accepted; commit `557bedff8725d2cc8d78252492ea4738fb56a127` is confirmed on `origin/main`.
- **Feature 4 — Application tracking:** complete and accepted; detail/status/notes edits, duplicate-URL protection, persistence, timestamps, and match-score synchronization passed local tests.

Features 1–3 are not all accepted: Feature 1's documented acceptance gaps remain. No unsupported acceptance claim is made.

## Feature 3 review and verification

The matching implementation uses deterministic weighted components, confidence/data-completeness reporting, separate required/preferred skill findings, manual eligibility review, and a versioned cache keyed by full candidate/job fingerprints. AI may provide explanatory context only; it cannot change the deterministic score, category, weights, or eligibility findings. Provider calls remain subject to the backend's hard ₹0 free-only policy. Profile/job changes and explicit refresh prevent stale cache reuse; late match responses are discarded after profile updates.

Review fixed false skill matches from contextual tags/interests, Java/JavaScript token collisions, misleading requirements when evidence was absent, and eligibility inference. Cache changes cover legacy comma-separated fields, algorithm-version invalidation, deterministic-cache AI upgrades, and a unique-key migration. The Discover filter's work-mode label now correctly targets its select control.

Verification run locally:

- Backend: `python -m pytest -q` — **51 passed**.
- Frontend: `npm run -s lint` — **passed**.
- Frontend: `npm run -s build` — **passed**.
- Playwright: `npm run test:e2e -- --reporter=line` — **3 passed**.

The Playwright workflows use deterministic mocked API responses. They cover individual matching, refresh, batch matching, reload persistence, profile/job cache invalidation, incomplete candidate data and AI fallback, plus Feature 2 Discover filtering/pagination/saved searches/details/tracker and the Feature 1 TXT resume-extraction UI. These results do not prove live AI/provider, upstream-job-source, or production behavior.

## Limitations and safeguards

- No live Gemini/OpenRouter/Ollama provider call or live Supabase/PostgreSQL migration was performed.
- No production deployment was performed.
- Feature 1 acceptance gaps listed above remain.
- Free provider quotas/model availability may change; matching falls back to deterministic results. No paid API, credits, subscription, trial, or automatic billing was enabled.
- No real internship application was submitted; no CAPTCHA, OTP, authentication, or anti-bot protection was bypassed.
- Live provider calls, live PostgreSQL migration, and production deployment remain unverified; the push itself is confirmed at the commit above.

## Feature 4 — Application tracking (accepted)

Feature 4 is complete. It depends on candidate/profile data (Feature 1), persisted job listings (Feature 2), and optional match results (Feature 3).

Implemented:

- Discover saves matched jobs with their current score. Individual, refreshed, cached, AI-upgraded, and batch results synchronize existing records by source URL or `(source, external_id)`; the visible tracker is updated immediately.
- Tracker supports editing role, company, location, posting URL, status, and notes. Edits persist, preserve `created_at`, and advance `updated_at`.
- Re-saving an identical non-empty URL returns the existing record. Changing a posting URL to one already tracked returns HTTP 409.
- Corrupt/incomplete match-cache records return an explicit HTTP 409 refresh instruction rather than a fabricated result.

Verification:

- Backend `python -m pytest -q`: **53 passed**.
- Frontend `npm run -s lint`: **passed**; `npm run -s build`: **passed**.
- Playwright `npm run -s test:e2e -- --reporter=line`: **4 passed** using deterministic mocked API responses. Coverage includes save/view, duplicate save, detail/status/notes updates, reload persistence, empty/error states, score synchronization, and Feature 1–3 browser regressions.
- No live PostgreSQL, live AI/provider, or production verification was performed; no real application was submitted.

No separate PRD specifying status history or follow-up fields was found; they were not invented. Feature 4 is **COMPLETE / ACCEPTED**.

## Feature 5 roadmap status

Available repository documents define the first four acceptance milestones but do not define Feature 5 requirements. `PROJECT.md` lists Profile and Automation as existing product areas but does not assign a next numbered feature or new scope; no relevant GitHub issue or pull request was found. Feature 5 implementation has not started, to avoid inventing or overlapping requirements. A roadmap/PRD specification is needed.
