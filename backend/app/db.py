from collections.abc import Generator
import logging
from pathlib import Path
import threading

from sqlalchemy import create_engine, event, inspect, make_url, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from .config import get_settings

logger = logging.getLogger(__name__)


class Base(DeclarativeBase):
    pass


def _normalize_db_url(url: str) -> str:
    # Accept common Postgres URL forms and use the installed psycopg v3 driver.
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://") :]
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://") :]
        # Supabase Marketplace URLs include a vendor-only `supa` query marker.
        # psycopg treats unknown query keys as libpq connection options and
        # rejects it, so keep only driver-compatible parameters such as sslmode.
        parsed = make_url(url)
        query = {key: value for key, value in parsed.query.items() if key not in {"supa", "pgbouncer"}}
        if query != parsed.query:
            url = parsed.set(query=query).render_as_string(hide_password=False)
    return url


def _configured_database_url(settings=None) -> str:
    settings = settings or get_settings()
    # An explicitly supplied DATABASE_URL always wins. Otherwise prefer the
    # pooled URL injected by the Vercel Marketplace Postgres integration.
    if "database_url" in settings.model_fields_set and settings.database_url:
        return settings.database_url
    return settings.postgres_url or settings.database_url


def _make_engine(url: str | None = None):
    settings = get_settings()
    db_url = _normalize_db_url(url or _configured_database_url(settings))
    if db_url.startswith("sqlite"):
        connect_args = {"check_same_thread": False, "timeout": 30}
        is_memory = False
        try:
            parsed = make_url(db_url)
            db_path = parsed.database
            if db_path and db_path != ":memory:":
                Path(db_path).expanduser().parent.mkdir(parents=True, exist_ok=True)
            else:
                is_memory = True
        except Exception:
            # Let SQLAlchemy surface a clear error if the URL is invalid.
            pass
        sq_engine = create_engine(db_url, connect_args=connect_args, future=True)
        if not is_memory:
            @event.listens_for(sq_engine, "connect")
            def _configure_sqlite_connection(dbapi_conn, _connection_record):
                cursor = dbapi_conn.cursor()
                try:
                    cursor.execute("PRAGMA busy_timeout = 30000")
                    cursor.execute("PRAGMA journal_mode = WAL")
                except Exception:
                    pass
                finally:
                    cursor.close()
        return sq_engine

    # Pooled Postgres services (including Supabase's transaction pooler) do not
    # reliably support psycopg3 server-side prepared statements across reused
    # connections. Disable them so warm serverless instances cannot reuse a
    # prepared statement name that the pooler has already discarded or reused.
    return create_engine(
        db_url,
        future=True,
        connect_args={"prepare_threshold": None},
        pool_pre_ping=True,
        pool_recycle=1800,
        pool_size=1,
        max_overflow=2,
    )


engine = _make_engine()
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)


def configure_engine(url: str | None = None):
    """Reconfigure the global engine/session (used by tests or runtime overrides)."""
    global engine
    engine = _make_engine(url)
    SessionLocal.configure(bind=engine)
    return engine


def get_db() -> Generator:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _ensure_job_listing_columns(target_engine=None) -> None:
    """Additive Job Discovery columns for SQLite and PostgreSQL without data loss."""
    target_engine = target_engine or engine
    inspector = inspect(target_engine)
    if not inspector.has_table("job_listings"):
        return
    is_sqlite = target_engine.dialect.name.startswith("sqlite")
    bool_default = "0" if is_sqlite else "FALSE"
    timestamp_type = "DATETIME" if is_sqlite else "TIMESTAMP WITH TIME ZONE"
    additions = [
        ("country", "VARCHAR(120) DEFAULT ''"),
        ("work_mode", "VARCHAR(40) DEFAULT ''"),
        ("application_url", "TEXT DEFAULT ''"),
        ("required_skills", "TEXT DEFAULT ''"),
        ("salary_text", "VARCHAR(300) DEFAULT ''"),
        ("discovered_at", timestamp_type),
        ("last_seen_at", timestamp_type),
        ("expires_at", timestamp_type),
        ("is_expired", f"BOOLEAN DEFAULT {bool_default}"),
        ("category", "VARCHAR(100) DEFAULT ''"),
    ]
    existing = {column["name"] for column in inspector.get_columns("job_listings")}
    missing = [(name, ddl) for name, ddl in additions if name not in existing]
    if missing:
        with target_engine.begin() as conn:
            for name, ddl in missing:
                conn.exec_driver_sql(f"ALTER TABLE job_listings ADD COLUMN {name} {ddl}")

    # Backfill legacy nullable rows without overwriting existing values.
    with target_engine.begin() as conn:
        conn.exec_driver_sql(
            "UPDATE job_listings SET last_seen_at = COALESCE(last_seen_at, discovered_at, created_at, CURRENT_TIMESTAMP) "
            "WHERE last_seen_at IS NULL"
        )
        conn.exec_driver_sql("UPDATE job_listings SET discovered_at = last_seen_at WHERE discovered_at IS NULL")
        conn.exec_driver_sql(f"UPDATE job_listings SET is_expired = {bool_default} WHERE is_expired IS NULL")
        conn.exec_driver_sql(
            "UPDATE job_listings SET application_url = url "
            "WHERE (application_url IS NULL OR application_url = '') AND url IS NOT NULL AND url <> ''"
        )
        for column in ("country", "work_mode", "required_skills", "salary_text", "category"):
            conn.exec_driver_sql(f"UPDATE job_listings SET {column} = '' WHERE {column} IS NULL")


def _ensure_sqlite_columns(target_engine=None) -> None:
    """Backward-compatible alias; Job Discovery migration now runs on all dialects."""
    _ensure_job_listing_columns(target_engine)


def _existing_index_names(target_engine, table_name: str) -> set[str]:
    """List all index names, including expression indexes ignored by SQLAlchemy reflection."""
    names: set[str] = set()
    dialect = target_engine.dialect.name
    try:
        with target_engine.connect() as conn:
            if dialect.startswith("sqlite"):
                rows = conn.exec_driver_sql(
                    "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ?",
                    (table_name,),
                ).fetchall()
            elif dialect.startswith("postgres"):
                rows = conn.exec_driver_sql(
                    "SELECT indexname FROM pg_indexes WHERE tablename = ?",
                    (table_name,),
                ).fetchall()
            else:
                return names
            names.update(str(row[0]) for row in rows if row and row[0])
    except Exception:
        logger.debug("Could not list index names for %s", table_name, exc_info=True)
    return names


def _ensure_match_result_schema(target_engine=None) -> None:
    """Apply additive cache-schema changes on SQLite and PostgreSQL."""
    target_engine = target_engine or engine
    inspector = inspect(target_engine)
    if not inspector.has_table("match_results"):
        return

    column_names = {column["name"] for column in inspector.get_columns("match_results")}
    if "algorithm_version" not in column_names:
        with target_engine.begin() as conn:
            conn.exec_driver_sql(
                "ALTER TABLE match_results ADD COLUMN algorithm_version "
                "VARCHAR(30) NOT NULL DEFAULT 'deterministic_v1'"
            )
        inspector = inspect(target_engine)
        column_names = {column["name"] for column in inspector.get_columns("match_results")}

    if "user_id" not in column_names:
        with target_engine.begin() as conn:
            conn.exec_driver_sql("ALTER TABLE match_results ADD COLUMN user_id INTEGER")
        inspector = inspect(target_engine)

    unique_names = {
        constraint.get("name")
        for constraint in inspector.get_unique_constraints("match_results")
    }
    unique_names.update(
        index.get("name")
        for index in inspector.get_indexes("match_results")
        if index.get("unique")
    )
    unique_names.update(_existing_index_names(target_engine, "match_results"))

    # SQLite cannot drop the legacy global unique constraint. Rebuild table when present.
    legacy_global = "uq_match_result_cache_key" in unique_names or "sqlite_autoindex_match_results_1" in unique_names
    if target_engine.dialect.name.startswith("postgresql") and "uq_match_result_cache_key" in unique_names:
        # The pre-multi-user cache key was globally unique. Replace it with the per-user
        # expression index below so different users can cache the same job/profile pair.
        with target_engine.begin() as conn:
            conn.exec_driver_sql("ALTER TABLE match_results DROP CONSTRAINT IF EXISTS uq_match_result_cache_key")
            conn.exec_driver_sql("DROP INDEX IF EXISTS uq_match_result_cache_key")
        unique_names.discard("uq_match_result_cache_key")
        logger.info("Removed legacy global match cache uniqueness constraint.")
    if target_engine.dialect.name.startswith("sqlite") and legacy_global:
        with target_engine.begin() as conn:
            cols = [row[1] for row in conn.exec_driver_sql("PRAGMA table_info(match_results)").fetchall()]
            if "user_id" not in cols:
                # Should not happen; keep safe.
                conn.exec_driver_sql("ALTER TABLE match_results ADD COLUMN user_id INTEGER")
                cols = [row[1] for row in conn.exec_driver_sql("PRAGMA table_info(match_results)").fetchall()]
            conn.exec_driver_sql("PRAGMA foreign_keys=OFF")
            conn.exec_driver_sql(
                """
                CREATE TABLE IF NOT EXISTS match_results__new (
                    id INTEGER NOT NULL PRIMARY KEY,
                    user_id INTEGER,
                    job_id INTEGER NOT NULL,
                    profile_fingerprint VARCHAR(64) NOT NULL,
                    job_fingerprint VARCHAR(64) NOT NULL,
                    overall_score INTEGER NOT NULL DEFAULT 0,
                    match_category VARCHAR(50) NOT NULL DEFAULT '',
                    confidence_label VARCHAR(30) NOT NULL DEFAULT '',
                    confidence_overall FLOAT NOT NULL DEFAULT 0.0,
                    ai_used BOOLEAN NOT NULL DEFAULT 0,
                    ai_status VARCHAR(50) NOT NULL DEFAULT 'not_requested',
                    algorithm_version VARCHAR(30) NOT NULL DEFAULT 'deterministic_v1',
                    result_json TEXT NOT NULL DEFAULT '{}',
                    created_at DATETIME NOT NULL,
                    updated_at DATETIME NOT NULL
                )
                """
            )
            copy_cols = [c for c in ["id","user_id","job_id","profile_fingerprint","job_fingerprint","overall_score","match_category","confidence_label","confidence_overall","ai_used","ai_status","algorithm_version","result_json","created_at","updated_at"] if c in cols]
            cols_sql = ", ".join(copy_cols)
            conn.exec_driver_sql(f"INSERT INTO match_results__new ({cols_sql}) SELECT {cols_sql} FROM match_results")
            conn.exec_driver_sql("DROP TABLE match_results")
            conn.exec_driver_sql("ALTER TABLE match_results__new RENAME TO match_results")
            conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_match_results_id ON match_results (id)")
            conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_match_results_user_id ON match_results (user_id)")
            conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_match_results_job_id ON match_results (job_id)")
            conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_match_results_profile_fingerprint ON match_results (profile_fingerprint)")
            conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_match_results_job_fingerprint ON match_results (job_fingerprint)")
            conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_match_results_algorithm_version ON match_results (algorithm_version)")
            conn.exec_driver_sql("PRAGMA foreign_keys=ON")
        inspector = inspect(target_engine)
        unique_names = {
            constraint.get("name")
            for constraint in inspector.get_unique_constraints("match_results")
        }
        unique_names.update(
            index.get("name")
            for index in inspector.get_indexes("match_results")
            if index.get("unique")
        )
        unique_names.update(_existing_index_names(target_engine, "match_results"))

    index_name = "uq_match_result_cache_key_v2"
    if index_name not in unique_names:
        try:
            with target_engine.begin() as conn:
                conn.exec_driver_sql(
                    "CREATE UNIQUE INDEX uq_match_result_cache_key_v2 "
                    "ON match_results "
                    "(COALESCE(user_id, 0), job_id, profile_fingerprint, job_fingerprint, algorithm_version)"
                )
        except IntegrityError:
            logger.warning(
                "Could not enforce per-user unique match cache key because duplicate rows exist."
            )
        except Exception:
            if index_name not in _existing_index_names(target_engine, "match_results"):
                logger.warning("Could not create per-user unique match cache index.")


def _ensure_user_ownership_columns(target_engine=None) -> None:
    """Additive ownership columns for Phase 1 auth without data loss."""
    target_engine = target_engine or engine
    inspector = inspect(target_engine)
    table_columns = {
        "profiles": "ALTER TABLE profiles ADD COLUMN user_id INTEGER",
        "applications": "ALTER TABLE applications ADD COLUMN user_id INTEGER",
        "saved_searches": "ALTER TABLE saved_searches ADD COLUMN user_id INTEGER",
        "resume_versions": "ALTER TABLE resume_versions ADD COLUMN user_id INTEGER",
        "automation_settings": "ALTER TABLE automation_settings ADD COLUMN user_id INTEGER",
        "automation_runs": "ALTER TABLE automation_runs ADD COLUMN user_id INTEGER",
        "automation_logs": "ALTER TABLE automation_logs ADD COLUMN user_id INTEGER",
    }
    for table, stmt in table_columns.items():
        if not inspector.has_table(table):
            continue
        cols = {c["name"] for c in inspector.get_columns(table)}
        if "user_id" in cols:
            continue
        with target_engine.begin() as conn:
            conn.exec_driver_sql(stmt)
        inspector = inspect(target_engine)


def _ensure_application_columns(target_engine=None) -> None:
    """Additive columns for Application Tracker on SQLite and PostgreSQL."""
    target_engine = target_engine or engine
    inspector = inspect(target_engine)
    if not inspector.has_table("applications"):
        return
    cols = {c["name"] for c in inspector.get_columns("applications")}
    for col_name in ("applied_date", "deadline_date", "follow_up_date"):
        if col_name in cols:
            continue
        with target_engine.begin() as conn:
            conn.exec_driver_sql(f"ALTER TABLE applications ADD COLUMN {col_name} VARCHAR(32) DEFAULT ''")
    if "origin" not in cols:
        with target_engine.begin() as conn:
            conn.exec_driver_sql("ALTER TABLE applications ADD COLUMN origin VARCHAR(30) DEFAULT 'manual'")
        cols = {c["name"] for c in inspect(target_engine).get_columns("applications")}
    bool_default = "0" if target_engine.dialect.name.startswith("sqlite") else "FALSE"
    additions = {
        "employment_type": "VARCHAR(80) DEFAULT ''",
        "salary_text": "VARCHAR(300) DEFAULT ''",
        "resume_used": "VARCHAR(300) DEFAULT ''",
        "cover_letter": "TEXT DEFAULT ''",
        "recruiter_name": "VARCHAR(200) DEFAULT ''",
        "recruiter_email": "VARCHAR(200) DEFAULT ''",
        "next_action": "VARCHAR(500) DEFAULT ''",
        "interview_date": "VARCHAR(64) DEFAULT ''",
        "assessment_deadline": "VARCHAR(64) DEFAULT ''",
        "follow_up_done": f"BOOLEAN DEFAULT {bool_default}",
    }
    for col_name, ddl in additions.items():
        if col_name in cols:
            continue
        with target_engine.begin() as conn:
            conn.exec_driver_sql(f"ALTER TABLE applications ADD COLUMN {col_name} {ddl}")
    with target_engine.begin() as conn:
        conn.exec_driver_sql(f"UPDATE applications SET follow_up_done = {bool_default} WHERE follow_up_done IS NULL")
        for col_name in ("employment_type", "salary_text", "resume_used", "cover_letter", "recruiter_name", "recruiter_email", "next_action", "interview_date", "assessment_deadline"):
            conn.exec_driver_sql(f"UPDATE applications SET {col_name} = '' WHERE {col_name} IS NULL")


def _ensure_automation_columns(target_engine=None) -> None:
    """Additive schedule/query columns for Phase 7 Automation on SQLite and PostgreSQL."""
    target_engine = target_engine or engine
    inspector = inspect(target_engine)
    if not inspector.has_table("automation_settings"):
        return
    cols = {c["name"] for c in inspector.get_columns("automation_settings")}
    additions = {
        "default_query": "ALTER TABLE automation_settings ADD COLUMN default_query VARCHAR(120) DEFAULT 'software engineering intern'",
        "schedule_frequency": "ALTER TABLE automation_settings ADD COLUMN schedule_frequency VARCHAR(32) DEFAULT 'daily'",
        "schedule_timezone": "ALTER TABLE automation_settings ADD COLUMN schedule_timezone VARCHAR(64) DEFAULT 'UTC'",
        "email_sync_enabled": "ALTER TABLE automation_settings ADD COLUMN email_sync_enabled BOOLEAN DEFAULT FALSE",
        "email_sync_frequency": "ALTER TABLE automation_settings ADD COLUMN email_sync_frequency VARCHAR(32) DEFAULT 'every_6h'",
    }
    for col_name, stmt in additions.items():
        if col_name in cols:
            continue
        with target_engine.begin() as conn:
            conn.exec_driver_sql(stmt)


_INIT_LOCK = threading.Lock()
_PG_INIT_ADVISORY_LOCK_ID = 738291640


def _ensure_user_session_columns(target_engine=None) -> None:
    """Additive CSRF token column for user_sessions on SQLite and PostgreSQL."""
    target_engine = target_engine or engine
    inspector = inspect(target_engine)
    if not inspector.has_table("user_sessions"):
        return
    cols = {c["name"] for c in inspector.get_columns("user_sessions")}
    if "csrf_token" in cols:
        return
    with target_engine.begin() as conn:
        conn.exec_driver_sql("ALTER TABLE user_sessions ADD COLUMN csrf_token VARCHAR(64)")


def _init_db_locked() -> None:
    Base.metadata.create_all(bind=engine)
    _ensure_job_listing_columns()
    _ensure_user_ownership_columns()
    _ensure_application_columns()
    _ensure_automation_columns()
    _ensure_match_result_schema()
    _ensure_user_session_columns()
    # Seed local-dev/demo users and attach legacy orphan data only when explicitly enabled.
    try:
        from .services.auth_service import ensure_demo_user, is_demo_login_enabled, seed_local_dev_users_and_attach_orphans

        settings = get_settings()
        with SessionLocal() as db:
            seed_local_dev_users_and_attach_orphans(db, settings)
            if is_demo_login_enabled(settings):
                ensure_demo_user(db, settings)
    except Exception:
        logger.exception("Auth seed/orphan attachment step failed")


def init_db() -> None:
    if not get_settings().db_auto_create:
        return
    # Import models so metadata is registered.
    from .models import db_models  # noqa: F401

    with _INIT_LOCK:
        if engine.dialect.name.startswith("postgresql"):
            # Serialize additive schema setup across concurrent serverless cold starts.
            with engine.connect() as lock_conn:
                lock_conn.execute(text("SELECT pg_advisory_lock(:key)"), {"key": _PG_INIT_ADVISORY_LOCK_ID})
                try:
                    _init_db_locked()
                finally:
                    lock_conn.execute(text("SELECT pg_advisory_unlock(:key)"), {"key": _PG_INIT_ADVISORY_LOCK_ID})
        else:
            _init_db_locked()
