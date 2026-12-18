# PostgreSQL-to-MongoDB Migration Guide

> **Never run this against the production PostgreSQL database or a production MongoDB cluster as part of development.**
> The legacy PostgreSQL database remains the source of truth until explicit cutover approval. The CLI is read-only against PostgreSQL and defaults to dry-run.

## Tooling

- `mern/backend/scripts/migrate/transform.ts` — pure row → document transforms (tested in isolation).
- `mern/backend/scripts/migrate-postgres-to-mongo.ts` — CLI: connects to PostgreSQL with a **read-only transaction** (`BEGIN TRANSACTION READ ONLY ... ROLLBACK`), reads legacy tables, transforms rows, upserts into the target MongoDB with `legacy_id` idempotency, then validates counts/references/ownership.
- `mern/backend/tests/migration.test.ts` — tests transforms, idempotent apply, validation, and legacy PBKDF2 password verification against an ephemeral MongoDB.

## Safety properties

1. **Dry-run by default** — no writes unless `--apply` is passed.
2. **Read-only PostgreSQL access** — all source queries run inside a read-only transaction that is rolled back; no updates/deletes/DDL.
3. **No dual writes** — nothing in the MERN app writes to PostgreSQL; the legacy app is untouched.
4. **Explicit target** — requires `MIGRATION_PG_URL`/`--pg-url` and `MIGRATION_MONGODB_URI`/`--mongo-uri`; refuses to run if target is missing. Use a dedicated non-production snapshot/read replica and a separate MongoDB database.
5. **Idempotent** — re-running upserts by `legacy_id` (partial unique indexes) and does not create duplicates; validates before reporting success.
6. **Ownership for legacy null owners** — `--owner-email` assigns legacy `user_id IS NULL` rows to an existing target user (defaults to admin/first migrated user).

## Legacy mappings

| Legacy (PostgreSQL) | MERN (MongoDB) | Notes |
| --- | --- | --- |
| users | `users` + `profiles` | Password hash preserved; PBKDF2 200k accepted and rehashed to 210k at next login; email normalized lowercase |
| sessions | not migrated | Users sign in again in MERN; session cookies are MERN-specific |
| resumes / resume versions | `resumeversions` | Profile/resume text & structured fields preserved |
| saved searches | `savedsearches` | Filters preserved |
| match results | `matchresults` | Linked by `legacy_id` job/user references |
| applications | `applications` | Fields/dates/notes/links preserved; normalized URL retained |
| application events/history | `applicationevents` | Linked to migrated application; history order preserved |
| email accounts / OAuth state | `emailaccounts` | **Tokens are NOT migrated** (Fernet→AES-256-GCM); accounts become `disconnected` with a reconnect message; account metadata/references preserved |
| email messages | `emailmessages` | Metadata/classification/app links preserved where available |
| email sync runs | `emailsyncruns` | Preserved for history |
| automation settings/runs/logs/queue | `automationsettings`, `automationruns`, `automationlogs`, `automationqueueitems` | `legacy_id` preserved where present |
| AI usage daily/events | `aiusagedailies`, `aiusageevents` | Usage/budget history preserved |

## Procedure (staging / rehearsal only)

```bash
cd mern/backend
npm ci
npm run build

# 1) Dry run against a NON-PRODUCTION source snapshot and a NEW empty Mongo database
MIGRATION_PG_URL="postgresql://readonly_user:pass@host:5432/legacy_copy" \
MIGRATION_MONGODB_URI="mongodb://127.0.0.1:27017/internship_hunter_mern_migration_test" \
npm run migrate -- --dry-run

# 2) Apply to the separate migration target
MIGRATION_PG_URL="..." MIGRATION_MONGODB_URI="mongodb://127.0.0.1:27017/internship_hunter_mern_migration_test" \
npm run migrate -- --apply --owner-email owner@example.com

# 3) Re-run the same command to verify idempotency (no duplicates; validation re-runs)
```

(Use `npm run start:migrate -- --dry-run` with compiled `dist/` in production-like environments.)

## Validation performed by the CLI

- Per-collection migrated count equals expected transformed rows from source.
- Every migrated document with `user_id` references a migrated user.
- Every application event references an existing application and owner.
- Email accounts reference valid users and are marked `disconnected` until reconnected.
- No duplicate `legacy_id` values in target.
- Dry-run reports planned upserts without modifying data.

## Current verification status

- **Verified in automated tests:** transforms, idempotent apply/validation on synthetic fixture data, legacy 200k PBKDF2 password login + rehash.
- **Not verified against real production data:** no non-production legacy database snapshot/credentials were provided in this environment, and production data was intentionally never touched. Before cutover, run the dry-run and apply against a masked/copy snapshot, compare counts and spot-check records, and record results in the PR/cutover plan.
- **Rollback/recovery:** because PostgreSQL is untouched and Mongo writes are isolated to the migration target, recovery is simply discarding the target database and/or rerunning idempotently. No production rollback action is needed during development.
