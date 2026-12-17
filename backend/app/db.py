from collections.abc import Generator
import logging
from pathlib import Path

from sqlalchemy import create_engine, event, inspect, make_url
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


def _ensure_sqlite_columns() -> None:
    """Best-effort additive migration for local SQLite (create_all won't add columns)."""
    if not engine.dialect.name.startswith("sqlite"):
        return
    stmts = [
        "ALTER TABLE job_listings ADD COLUMN country VARCHAR(120) DEFAULT ''",
        "ALTER TABLE job_listings ADD COLUMN work_mode VARCHAR(40) DEFAULT ''",
        "ALTER TABLE job_listings ADD COLUMN application_url TEXT DEFAULT ''",
        "ALTER TABLE job_listings ADD COLUMN required_skills TEXT DEFAULT ''",
        "ALTER TABLE job_listings ADD COLUMN salary_text VARCHAR(300) DEFAULT ''",
        "ALTER TABLE job_listings ADD COLUMN discovered_at DATETIME",
        "ALTER TABLE job_listings ADD COLUMN last_seen_at DATETIME",
        "ALTER TABLE job_listings ADD COLUMN expires_at DATETIME",
        "ALTER TABLE job_listings ADD COLUMN is_expired BOOLEAN DEFAULT 0",
        "ALTER TABLE job_listings ADD COLUMN category VARCHAR(100) DEFAULT ''",
    ]
    with engine.begin() as conn:
        for stmt in stmts:
            try:
                conn.exec_driver_sql(stmt)
            except Exception:
                pass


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

    # SQLite cannot drop the legacy global unique constraint. Rebuild table when present.
    legacy_global = "uq_match_result_cache_key" in unique_names or "sqlite_autoindex_match_results_1" in unique_names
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
    }
    for col_name, stmt in additions.items():
        if col_name in cols:
            continue
        with target_engine.begin() as conn:
            conn.exec_driver_sql(stmt)


def init_db() -> None:
    if not get_settings().db_auto_create:
        return
    # Import models so metadata is registered.
    from .models import db_models  # noqa: F401

    Base.metadata.create_all(bind=engine)
    _ensure_sqlite_columns()
    _ensure_user_ownership_columns()
    _ensure_application_columns()
    _ensure_automation_columns()
    _ensure_match_result_schema()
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
