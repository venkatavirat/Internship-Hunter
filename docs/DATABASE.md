# Database and Migrations

Internship Hunter uses SQLAlchemy 2 with SQLite locally and PostgreSQL in production.

## Startup initialization

`init_db()` in `backend/app/db.py` runs on startup when `DB_AUTO_CREATE=true` (default). It is serialized with an in-process lock on SQLite and a PostgreSQL advisory lock on Postgres.

Order of operations:

1. `Base.metadata.create_all(bind=engine)` creates missing tables.
2. Additive column/index helpers run. They only add missing columns/indexes and never drop or overwrite user data:
   - `_ensure_job_listing_columns`
   - `_ensure_user_ownership_columns`
   - `_ensure_application_columns`
   - `_ensure_automation_columns`
   - `_ensure_match_result_schema`
   - `_ensure_user_session_columns`
3. Demo/local-dev seeding runs only when explicitly enabled and never in `APP_ENV=production`.

When `DB_AUTO_CREATE=false`, run `python backend/scripts/init_db.py` before serving traffic.

## User sessions and CSRF token field

Table: `user_sessions` (model `UserSession` in `backend/app/models/db_models.py`).

- `id` — SHA-256 hash of the session token (primary key).
- `user_id`, `created_at`, `expires_at`, `revoked_at`, `last_seen_at`, `user_agent_hash`, `ip_hash`.
- `csrf_token` — nullable `VARCHAR(64)`. Holds the current server-side synchronizer token for the session.

The `csrf_token` column is created automatically for new databases by `create_all`. Existing SQLite and PostgreSQL databases get it through `_ensure_user_session_columns()`:

```sql
ALTER TABLE user_sessions ADD COLUMN csrf_token VARCHAR(64)
```

The helper checks for the column first, so running it repeatedly is safe. Existing rows keep `NULL`, which means no CSRF token is bound yet; the frontend fetches a token from `GET /api/csrf-token` and the next state-changing request stores and uses it.

## Local verification performed

- Fresh SQLite initialization through the pytest suite (`init_db()` idempotency tests).
- Upgrade path: created a `user_sessions` table without `csrf_token`, ran `_ensure_user_session_columns()`, confirmed the column was added, existing rows were preserved with `NULL`, and a second run made no change.
- Backend suite: 104 passed, 1 skipped.

## PostgreSQL

All new schema changes use additive `ALTER TABLE ... ADD COLUMN` statements supported by both SQLite and PostgreSQL. The schema and migration path were not run against a disposable PostgreSQL instance in this environment because no local PostgreSQL server, `psql`, or Docker was available. Production was not touched. Verify with the PostgreSQL section of the deployment checklist before relying on it:

1. Point `DATABASE_URL` at a disposable PostgreSQL database.
2. Run `python backend/scripts/init_db.py`.
3. Confirm `user_sessions.csrf_token` exists and `init_db()` is repeatable.
