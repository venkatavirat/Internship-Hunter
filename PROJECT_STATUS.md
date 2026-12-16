# PROJECT_STATUS.md (Internship Hunter)

Updated: 2026-12-16 (sequential completion mode ? Feature 1 only; no deploy/commit)

## Current mode
- **Sequential feature completion.** Only Feature 1 was worked on. Feature 2+ not started.
- Preserved all existing uncommitted/untracked work. No destructive git commands. No commit/push/deploy.
- Did NOT modify OpenCode global config and did NOT configure OpenCode coding-agent providers.
- No secrets exposed. No paid services/APIs. No real job applications.

## VERIFIED WORKING (local evidence)
- Backend tests: `31 passed` (`cd backend && python -m pytest -q`).
- Frontend lint: passed (`cd frontend && npm run -s lint`).
- Frontend production build: passed (`cd frontend && npm run -s build`).

## Feature 1 (Resume and candidate profile system) ? status
**Not fully complete by strict acceptance bar; stopped here per instructions.**

Verified locally (automated/API/build):
- Profile extended with phone/links/projects/experience/certifications; persisted via `GET/PUT /api/profile` (new `profile_extras` table; no destructive migration). Test passes.
- Resume extract accepts PDF/DOCX/TXT with validation; returns deterministic structured fields (name/email/phone/links/skills/education/projects/experience/certifications/warnings). TXT + minimal DOCX extraction tests pass; unsupported type rejected.
- Resume versions: create/list/compare endpoints (`/api/resume/versions`, `/api/resume/versions/compare`) with persistence. Tests pass.
- DOCX tailored download endpoint added (`/api/resume/tailored-docx`); PDF endpoint retained.
- Frontend Profile/Resume panels wired for extra fields, DOCX upload, extracted-field review/apply-to-profile, version save/list/compare, PDF/DOCX download buttons.

Implemented but NOT verified end-to-end:
- Real browser upload/download flow (no Playwright/E2E run).
- Real PDF upload extraction against a real PDF file.
- Tailored PDF/DOCX download end-to-end (requires working AI assist + provider credentials; no live AI configured/verified).
- ?Tailoring uses verified candidate information only? is partial (AI tailoring still uses resume text/JD prompt; not strictly grounded to verified structured profile fields).
- OCR for scanned resumes not implemented (optional).

## BLOCKED / external
- Live AI provider verification (Gemini/OpenRouter) blocked: no backend-only keys configured here. NVIDIA remains disabled/unverified.
- Playwright E2E for Feature 1 not executed (no test added/run this pass).
- Production deploy/verification blocked (Vercel SSO/protected; no auth). GitHub Actions run proof blocked.

## Files changed this pass (working tree; includes preserved in-progress work)
- Modified: `.env.example`, `backend/app/config.py`, `backend/app/main.py`, `backend/app/models/db_models.py`, `backend/app/models/schemas.py`, `backend/app/routers/health.py`, `backend/app/routers/profile.py`, `backend/app/routers/resume.py`, `backend/app/routers/applications.py`, `backend/app/services/ai_service.py`, `backend/app/services/analysis_service.py`, `backend/app/services/resume_service.py`, `backend/tests/test_api.py`, `frontend/src/api.js`, `frontend/src/hooks/useDashboardState.js`, `frontend/src/pages/DashboardPage.jsx`, `frontend/src/pages/dashboard/ProfilePanel.jsx`, `frontend/src/pages/dashboard/ResumePanel.jsx`
- New/untracked: `backend/app/routers/ai.py`, `backend/app/services/ai_errors.py`, `backend/app/services/ai_policy.py`, `backend/app/services/ai_providers.py`, `backend/app/services/ai_usage.py`, `backend/app/services/ai_utils.py`, `backend/app/services/docx_service.py`, `frontend/src/pages/dashboard/AIStatusPanel.jsx`, `PROJECT_STATUS.md`, `FEATURE_ACCEPTANCE.md`

## Next concrete step (only after user says continue)
- Add/run Playwright E2E for Feature 1 (synthetic resume upload -> extract -> apply/edit profile -> save -> save version -> compare -> download attempt/mock) and fix defects; then ground tailoring to verified profile fields. Do NOT start Feature 2 until instructed.
