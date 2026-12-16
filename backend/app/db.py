from collections.abc import Generator
import logging
from pathlib import Path

from sqlalchemy import create_engine, inspect, make_url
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
        connect_args = {"check_same_thread": False}
        try:
            parsed = make_url(db_url)
            db_path = parsed.database
            if db_path and db_path != ":memory:":
                Path(db_path).expanduser().parent.mkdir(parents=True, exist_ok=True)
        except Exception:
            # Let SQLAlchemy surface a clear error if the URL is invalid.
            pass
        return create_engine(db_url, connect_args=connect_args, future=True)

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

    unique_names = {
        constraint.get("name")
        for constraint in inspector.get_unique_constraints("match_results")
    }
    unique_names.update(
        index.get("name")
        for index in inspector.get_indexes("match_results")
        if index.get("unique")
    )
    index_name = "uq_match_result_cache_key"
    if index_name not in unique_names:
        try:
            with target_engine.begin() as conn:
                conn.exec_driver_sql(
                    "CREATE UNIQUE INDEX uq_match_result_cache_key "
                    "ON match_results "
                    "(job_id, profile_fingerprint, job_fingerprint, algorithm_version)"
                )
        except IntegrityError:
            logger.warning(
                "Could not enforce unique match cache key because legacy duplicate rows exist."
            )


def init_db() -> None:
    if not get_settings().db_auto_create:
        return
    # Import models so metadata is registered.
    from .models import db_models  # noqa: F401

    Base.metadata.create_all(bind=engine)
    _ensure_sqlite_columns()
    _ensure_match_result_schema()
