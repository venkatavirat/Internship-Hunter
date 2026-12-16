# Internship Hunter — Project Status

## Current acceptance state

- **Feature 1 — Resume and candidate profile:** not accepted. The core profile/resume flows exist, but real PDF/browser upload and tailored download verification remain incomplete, and tailoring has not been proven to use only verified structured profile fields.
- **Feature 2 — Job discovery and management:** locally verified. Prior local E2E evidence covers mocked sources; live upstream availability and live PostgreSQL migration are not verified here.
- **Feature 3 — AI job matching and scoring:** implementation reviewed and locally verified; acceptance is pending the authorized push and remote verification.
- **Feature 4 — Application tracking:** partial existing tracker; next roadmap feature to implement after Feature 3 is accepted and pushed.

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
- Feature 3's push and remote verification are not yet recorded. Update this status with the actual commit hash and confirmed remote result after pushing.

## Next roadmap feature

**Feature 4 — Application tracking.** The original roadmap names this feature; existing tracker CRUD is only a partial foundation. After Feature 3 acceptance is confirmed, review tracker lifecycle/status transitions, notes, duplicate handling, and match-score integration; implement and test the remaining scope. Feature 4 must remain uncommitted and unpushed for review.
