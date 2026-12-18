# Security and Performance Audit (MERN)

This audit covers `mern/backend` and `mern/frontend`. Findings are based on source review, typecheck/build, and automated tests; no live penetration test or staging load test was possible without staging infrastructure.

## Security controls implemented

| Area | Control | Evidence / notes |
| --- | --- | --- |
| Password storage | PBKDF2-SHA512, 210,000 iterations, per-user random salt; legacy 200k hashes rehashed on successful login | `authService.ts`; unit/migration tests |
| Session management | 256-bit random session token, only SHA-256 hash stored server-side; TTL expiry; logout deletes session; cookie `HttpOnly`, `SameSite=Lax` default, `Secure` configurable and enforced true for staging blueprint | `authService.ts`, `auth.ts`, `render.yaml` |
| CSRF | Double-submit cookie (`ih_mern_csrf`) checked against header `x-csrf-token` for authenticated cookie mutations; constant-time compare; scheduler uses separate secret with no cookie | `middleware`, API tests |
| Authorization / isolation | Every user resource query includes `user_id`; cross-user resource IDs return 404; admin diagnostics return only current-user info | API isolation tests for applications/resume/searches/emails |
| Rate limiting | MongoDB-backed fixed-window limits on login and registration (configurable), TTL cleanup | `rateLimit.ts`, API test |
| OAuth security | One-time hashed state bound to user, expiry TTL, provider-limited (`gmail`/`outlook`), read-only scopes only (`gmail.readonly`, `Mail.Read`/offline access), no send permissions; tokens never returned to frontend | `emailService.ts`, `emails.ts` |
| Token encryption | AES-256-GCM authenticated encryption with random IV, 64-hex (32-byte) key, required in production; no plaintext tokens in DB/logs | `tokenCrypto.ts`; migration marks legacy tokens disconnected instead of copying them |
| Input validation | Zod validation for bodies/params/query; query booleans parsed strictly; file upload size/type limits; CSV size limits | `validators`, `middleware/validate.ts` |
| NoSQL injection | All queries build typed filters from validated fields; user strings in regex searches are escaped (`escapeRegex`); no raw `$where` or arbitrary operators from request bodies | `jobService.ts`, `applicationService.ts` |
| XSS | React escapes rendered content; no `dangerouslySetInnerHTML` introduced; API returns JSON; Helmet sets security headers | Frontend source, `app.ts` |
| CORS | Explicit allowlist from `FRONTEND_ORIGINS`, credentials enabled only for listed origins | `app.ts` |
| Logging | Structured request logs exclude cookies/auth headers/body; error handler returns safe messages and logs redacted details (`redact` masks configured provider keys, `AIza...`, `nvapi-...`, `sk-...`, and Bearer tokens; 240-char cap) | `app.ts`, `ai/utils.ts`, `ai-parity.test.ts` |
| Secrets | Only `.env.example` placeholders in repo; staging secrets via platform env vars/GitHub secrets; no production secrets copied | Repo scan |
| Socket.IO authorization | Handshake authenticates session cookie → user id; sockets join only their own `user:<id>` room; all emits target that room | `services/realtime.ts`, `server.ts` |
| Background job authorization | Scheduled endpoints require `X-Automation-Secret` compared with timing-safe equality; user queue actions require ownership | `automation.ts`, `emails.ts` |
| Security headers | Helmet, JSON body limit, graceful error handling | `app.ts` |

## Residual risks and recommendations

1. **No general per-IP/IP+user rate limit on all API routes** (only login/register are limited). Add a Redis-backed limiter at the ingress/reverse proxy for staging/production.
2. **Synchronous PBKDF2** blocks the Node event loop briefly on login/register. 210k iterations is intentional for security; move to `crypto.pbkdf2` async (it is async in implementation via promisify) and horizontally scale if auth traffic grows.
3. **`SESSION_COOKIE_SAMESITE=lax`** works for same-site frontend/API; if the staging frontend and API are on different sites (different eTLD+1), use a shared parent domain/proxy or set `SameSite=None; Secure` and verify OAuth redirect flows.
4. **AI cache keys** are hashed (no raw prompt persistence). Usage events contain task/provider/model/outcome, not full prompts.
5. **Email snippet storage** only keeps normalized metadata/snippet needed for review; raw mailbox sync is read-only and paginated.
6. **CSRF header is sent from JS**; keep CSP configured at the frontend host so script injection cannot read the cookie.
7. **Migration CLI** accepts a PostgreSQL URL and Mongo URI with least-privilege read-only DB role recommended; it uses a read-only transaction and `ROLLBACK`, but the operator must still supply a non-production target URI. Do not run against production without explicit approval.
8. **OAuth token refresh failures** mark the account needing reconnection rather than looping; verify alerts/monitoring in staging.
9. **Dependency hygiene**: run `npm audit` in CI/renovate; not fixed here to avoid changing pinned lockfiles blindly.

## Performance review

- **Indexes**: user-scoped lookups (`user_id` + sort fields), unique dedupe keys, TTL indexes for sessions/OAuth states/cache/rate-limit buckets/locks, text/regex search fields on jobs. See `MONGODB_SCHEMA.md`.
- **Pagination**: job search and email/application lists limit page sizes; applications table filtering/sorting runs in service memory per user (acceptable for per-user tracker volumes; document limitation).
- **Query patterns**: no N+1 across users; automation runs scoped per user; logs/events separate collections to avoid large documents.
- **AI cost/latency controls**: free-only policy rejects paid models (`AI_PAID_USAGE_CEILING_INR=0`), daily request/token quotas per provider and global, total budget deadline, timeout/retry caps, response cache, circuit breaker and rate-limit backoff.
- **Background work**: Redis/BullMQ offloads discovery/email sync from request threads; locks prevent duplicate concurrent runs; workers are separate scalable processes.
- **Frontend**: Vite production build with code splitting from the existing app; Socket.IO updates refresh only relevant state.
- **Not measured**: no load test or staging profiling was possible without staging infrastructure. Run k6/autocannon against staging before cutover and review Mongo `explain()` for top queries.
