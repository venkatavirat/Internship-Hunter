# MongoDB Schema Design

Defined in `mern/backend/src/models/index.ts` and `runtime.ts`. All schemas use Mongoose validation, `timestamps`, and explicit indexes. User-owned collections are always queried with `user_id` scoping.

## Collections

| Collection | Ownership | Purpose | Embedding vs reference |
| --- | --- | --- | --- |
| `users` | root | Email (unique lowercase), password hash, role, account state | — |
| `usersessions` | user | Hashed session token, expiry, user agent/IP metadata | Referenced by user |
| `profiles` | user | Contact info, links, skills, education, projects, experience, base resume text | Referenced by user |
| `resumeversions` | user | Immutable resume snapshots, kind/label, structured data, tailored summary/bullets | References `profile_id`/`user_id`; not embedded because versions are large and listed independently |
| `joblistings` | shared catalog | Normalized public jobs with source, external id, URLs, skills, description | Shared across users; deduped by canonical URL/source id |
| `jobsourcestates` | shared | Feed source health/freshness | — |
| `savedsearches` | user | Name, query, normalized filters | Referenced by user |
| `matchresults` | user | Deterministic/AI match score, breakdown, explanation, JD extraction | Unique per `(user_id, job_id)`; references job |
| `applications` | user | Full tracker record, normalized URL, stage/dates, notes, links | References `job_id`, email links via events/messages |
| `applicationevents` | user | Status history and audit trail | Referenced to application (unbounded history, so separate collection) |
| `emailaccounts` | user | Provider, encrypted tokens, status, sync cursors/settings | References user |
| `emailoauthstates` | user | One-time hashed OAuth state with expiry | TTL index |
| `emailmessages` | user | Normalized message metadata/classification/link to application/review status; no body storage beyond snippet needed for review | Unique per `(account_id, provider_message_id)` |
| `emailsyncruns` | user | Sync execution history/status/counts/errors | Referenced to account/user |
| `automationsettings` | user | Per-user discovery/email automation settings | Unique per user; `user_id` optional only for migrated legacy global settings |
| `automationruns` | user | Discovery run status/counts/timestamps | Referenced by user |
| `automationlogs` | user/global | Execution logs (includes `legacy_id` for migration) | Separate for high write volume |
| `automationqueueitems` | user | Staged discoveries for human review (`pending/approved/dismissed`) | Unique per user/job |
| `aiusagedailies` | global/provider | Daily request/token counters for budget controls | — |
| `aiusageevents` | user/global | Per-call audit events (`legacy_id` supported) | High write volume, separate collection |
| `aiproviderstates` | global/provider | Circuit breaker/rate-limit state | — |
| `aicacheentries` | global | Hashed cache key → JSON response with TTL | TTL index |
| `ratelimitbuckets` | keyed | Login/register fixed-window counters | TTL index |
| `joblocks` | keyed | Distributed overlap-prevention locks | TTL expiry |

## Key indexes and constraints

- `users.email` unique.
- `usersessions.token_hash` unique + TTL on `expires_at`; index on `user_id`.
- `profiles.user_id` unique.
- `resumeversions` index `(user_id, created_at desc)`.
- `joblistings` unique canonical key/source+external id; text/regular indexes on title/company/location/skills/source/posted date for search and filters.
- `savedsearches` unique `(user_id, name)` (where defined) and index `user_id`.
- `matchresults` unique `(user_id, job_id)`.
- `applications` indexes on `(user_id, updated_at)`, `(user_id, status)`, normalized URL for duplicate protection; unique per user normalized URL where enforced in service.
- `applicationevents` index `(application_id, created_at)` and `user_id`.
- `emailaccounts` index `(user_id, provider)`.
- `emailoauthstates.state_hash` unique + TTL on `expires_at`.
- `emailmessages` unique `(account_id, provider_message_id)`, index `(user_id, received_at desc)`, review status index.
- `emailsyncruns` index `(user_id, account_id, started_at desc)`.
- `automationsettings.user_id` unique (partial behavior handled for optional global row).
- `automationruns` index `(user_id, started_at desc)`.
- `automationqueueitems` unique `(user_id, job_id)`.
- `aiusagedailies` unique `(provider, day)`.
- `aicacheentries.key_hash` unique + TTL.
- `ratelimitbuckets` TTL on `expires_at`; `joblocks` unique lock key + TTL.

### Migration identifiers

Migrated documents keep the legacy integer primary key in `legacy_id`. Unique `legacy_id` indexes use a **partial filter** `{ legacy_id: { $type: 'number' } }` rather than `sparse`, because Mongo sparse indexes still index documents containing explicit `null` and would collide. Application writes never set `legacy_id`.

### Integrity checks (`scripts/migrate-postgres-to-mongo.ts`)

The migration validation step checks:

- Counts per collection vs source counts.
- Every user-owned document resolves to a valid migrated owner.
- Application history events link to an existing application and owner.
- Email account references link to a valid user; OAuth tokens are intentionally not carried over (accounts marked `disconnected` with reconnect message).
- No orphaned `MatchResult` / `SavedSearch` / `AutomationSettings` rows.
- Idempotency: applying the same export twice creates no duplicates.

## Design notes

- Unbounded time-series/history data (events, logs, sync runs, usage events, email messages) uses separate collections instead of ever-growing embedded arrays.
- Stable small 1:1 settings/detail data (profile, automation settings) uses one document per user where it avoids joins.
- Public job listings are shared; user-specific match state lives in `matchresults`.
- Money/paid AI usage is deliberately blocked (`AI_PAID_USAGE_CEILING_INR=0`); only free provider/model identifiers pass validation.
