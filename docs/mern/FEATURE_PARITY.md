# Feature Parity Checklist — Legacy vs MERN

Legend: **Implemented & tested** = automated tests exercise the behavior in the MERN stack (with mocked external providers where applicable). **Implemented, not live-verified** = code and type/build checks exist, but the real external service or runtime could not be exercised in this environment.

| Area | Legacy implementation | MERN implementation | Status | Verification / notes |
| --- | --- | --- | --- | --- |
| Registration | FastAPI `/api/auth/register`, PBKDF2 | Express `POST /auth/register`, PBKDF2 210k, session + CSRF cookies, rate limit | Implemented & tested | Backend API tests (`api.test.ts`) |
| Login / logout / session expiry | Session cookie | `POST /auth/login`, `POST /auth/logout`, hashed session token with TTL, rate limiting | Implemented & tested | Unit + API tests, legacy 200k password verify + rehash test |
| Login/registration rate limiting | Mongo/DB-backed limiter | Mongo `RateLimitBucket` fixed window | Implemented & tested | API rate-limit test |
| CSRF protection | Double-submit cookie | CSRF cookie + required header on authenticated mutations | Implemented & tested | API test rejects missing CSRF; frontend sends header |
| User data isolation / authorization | `user_id` scoping | All owned resources scoped by `user_id`; cross-user mutations return 404 | Implemented & tested | API tests cover applications, searches, resume versions, emails |
| Password migration compatibility | PBKDF2 200k | Verify legacy 200k and transparently rehash to 210k on login | Implemented & tested | `migration.test.ts` / auth test |
| Job search / listings / details / filters | Remotive, Arbeitnow, Jobicy + filters | Ported adapters, normalization, dedupe, filters, pagination | Implemented & tested (search API); live feeds not fetched in tests | API tests use demo/local data; no external network in CI |
| Saved jobs / saved searches | Saved searches + tracker saves | SavedSearch CRUD + application saving | Implemented & tested | Saved-search CRUD + isolation tests |
| Duplicate detection (jobs) | Canonical URL/source id | JobListing unique canonical keys + service dedupe | Implemented | Covered indirectly in migration/unit; live feed dedupe not run against network |
| Scheduled multi-user discovery | Python service + GitHub Actions | BullMQ repeatable jobs + worker + per-user runs + `JobLock` overlap protection + failure isolation | Implemented, worker runtime not executed locally | Queue/worker typecheck+compile; no Redis binary/live worker test in this environment |
| Deterministic matching + fallback | `compute_match` | `matchingService.computeMatch`, `/analyze`, match routes | Implemented & tested | Unit + API tests; legacy-vs-MERN golden parity tests (`ai-parity.test.ts`) |
| AI structured output / fallback / retries / budgets | Gemini/OpenRouter/NVIDIA/Ollama/LiteLLM router, prompts, free-only policy, budgets/circuit/cache | `ai/policy`, `ai/providers`, `ai/service`, `ai/utils` ported with identical prompts, models, routes, retry/backoff, quotas, cooldown, circuit breaker and caching | Implemented & tested with mocked providers + legacy golden parity | `providers.test.ts` (4) + `ai-parity.test.ts` (9) compare legacy Python outputs/prompts/provider requests on identical inputs; live provider calls not executed (no credentials); see `AI_PARITY.md` |
| Resume extraction (PDF/DOCX/TXT) | FastAPI extractor | `resumeService` with pdf-parse/mammoth/txt, scanned-PDF detection | Implemented & tested (TXT); PDF/DOCX code paths not exercised by tests | API extract test uses TXT; build/typecheck passes |
| Resume versions / compare / preview / PDF/DOCX export / assist | FastAPI endpoints | Ported endpoints/services | Versions/compare/preview tested; PDF/DOCX download & AI assist not live-verified | API test for versions/compare/preview; fallback logic unit tested |
| Profile CRUD | `/api/profile` | `/profile` GET/PUT | Implemented & tested | API test |
| Application tracker CRUD / status history | FastAPI apps + events | `applications` routes + `ApplicationEvent` history | Implemented & tested | API tests cover create/list/edit/delete/history/stats/isolation |
| Table + Kanban, search, filters, sorting, pagination | React UI | Ported React UI with same API contract | UI build/lint/tests pass; browser E2E not run | Frontend `ui.test.tsx`; Playwright spec requires running stack |
| Follow-up / interview / assessment dates, overdue, completion | Tracker fields/stats | Same fields/serialization/stats | Implemented & tested | API tests + ported UI |
| CSV import preview/validation/duplicates | FastAPI import | `csvService` + multipart `/applications/import` | Implemented & tested | API CSV preview/import test |
| Gmail/Outlook OAuth read-only, state validation, token encryption, multiple accounts | Fernet tokens | OAuth 2.0, hashed one-time state, AES-256-GCM tokens, read-only scopes (`gmail.readonly`, `Mail.Read`), multiple accounts | Implemented & tested with mocked Gmail API; real OAuth not live-verified | `providers.test.ts` mocks sync/token refresh failure; no live credentials |
| Incremental email sync, pagination, dedupe, classification, app linking, review queue, timelines, scheduled sync, retries, disconnect | FastAPI email service | Ported services + routes + UI; BullMQ repeatable sync; sync runs history | Sync/dedupe/token-refresh failure mocked-tested; classification/linking covered via fixtures in tests; live providers not called | Mocked provider tests; real Gmail/Outlook need credentials |
| Automation settings, history, queue approve/dismiss, manual trigger, scheduled runs, locks, recovery | FastAPI automation | Ported services/routes + BullMQ + `JobLock` + `AutomationLog`/`AutomationRun` | Implemented & tested (settings/status/queue auth); live external discovery run not executed | API tests; worker not run locally (no Redis) |
| Frontend visual identity & components | React JS | Ported to TSX with same components/styles | Build/lint/unit tests pass; visual review in live stack not done | `npm run build`, `eslint`, Vitest |
| Real-time updates | none / polling | Socket.IO user-room events + `useRealtime` hook | Implemented; end-to-end socket flow not exercised locally | Typecheck/build; Socket.IO disabled in test env |
| Health checks, graceful shutdown, DB reconnect | FastAPI health | `/health`, shutdown handlers, reconnect handling | Implemented | API health test; runtime reconnect logic not chaos-tested |
| CSV / resume upload limits | FastAPI validation | Multer limits (5 MB) + type validation | Implemented | Typecheck/tests |
| Error handling / validation | FastAPI/Pydantic | Zod + centralized error handler | Implemented & tested | API tests |
| API versioning | `/api` | `/api` and `/api/v1` | Implemented | Mounted in `app.ts` |
| Migration tooling | n/a | Read-only PG export + idempotent Mongo upsert + validation CLI | Tested against synthetic fixture + mongodb-memory-server | Not run against real legacy PostgreSQL data (no source connection string; production DB untouched by design) |
| Docker / local stack | Vercel config | Backend/Frontend Dockerfiles + compose (Mongo, Redis, API, worker, nginx frontend) | Files added; Docker unavailable locally | Docker daemon not installed on PATH here |
| Independent staging deployment | Vercel production | Render blueprint + migration workflow + deploy docs | **Blocked** | Missing external accounts/credentials (Render, MongoDB Atlas, SMTP-free secrets, provider keys); nothing production touched |
| Playwright E2E | legacy tests | Playwright config + smoke spec under `mern/frontend/tests/e2e` | **Not executed** | Requires running MERN stack/staging URL and authenticated test account; no staging and no local Mongo/Redis binaries here |
| Documentation | legacy docs | `docs/mern/*`, README and PROJECT_STATUS MERN sections | Completed | This set |

## Known limitations / differences

- Real Gemini/OpenRouter/Gmail/Outlook/live job-feed calls were not executed here (no credentials and no network-dependent tests by design). Provider behavior is covered with controlled mocks; treat live-provider verification as a staging gate.
- PDF/DOCX upload parsing and PDF/DOCX export code paths are compiled and built but only TXT extraction is covered by automated tests.
- BullMQ worker scheduling and Socket.IO delivery are implemented and compiled but not exercised end-to-end in this environment (no local Redis, no live staging).
- Migration was verified for transform logic, idempotency, validations and legacy password compatibility on synthetic data and an in-memory Mongo target. It has **not** been run against a copy of the real production PostgreSQL data because no non-production source snapshot/credentials were available; this must be done before any cutover.
- Independent staging deployment is blocked by missing external credentials; see `DEPLOYMENT_AND_STAGING.md`.
- The ported frontend keeps `strict: false` TypeScript settings for legacy files; full strict typing is a follow-up refactor.
- Search/filtering for applications loads the user's applications and filters/sorts in service code (per-user datasets are small); the legacy behavior is preserved. Add aggregation pipelines if single-user records grow very large.
- No password reset/email verification existed in the legacy app endpoints audited; not added here.
