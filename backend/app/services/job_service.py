import asyncio
from datetime import datetime, timedelta, timezone
import hashlib
import logging
import re
from typing import Any
from weakref import WeakKeyDictionary

import httpx
from sqlalchemy import and_, case, func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..models.db_models import JobListing, JobSourceState, utcnow
from ..models.schemas import JobOut, JobSourceStatusOut
from .job_sources import JobSearchParams, SOURCES, SourceSearchResult, SourceStatus
from .job_sources.common import normalize_url, query_matches

logger = logging.getLogger(__name__)
USER_AGENT = "InternshipHunter/2.0 (+https://github.com/venkatavirat/Internship-Hunter)"
UNAVAILABLE_RETRY_SECONDS = 60
_DISCOVERY_LOCKS: WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock] = WeakKeyDictionary()


def _get_discovery_lock() -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    lock = _DISCOVERY_LOCKS.get(loop)
    if lock is None:
        lock = asyncio.Lock()
        _DISCOVERY_LOCKS[loop] = lock
    return lock


def _like_pattern(term: str) -> str:
    escaped = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip().lower())


def _normalize_url(url: str) -> str:
    return normalize_url(url)


def job_dedupe_key(source: str, title: str, company: str, url: str) -> str:
    normalized_url = normalize_url(url)
    if normalized_url:
        raw = f"url::{normalized_url.casefold()}"
    else:
        raw = f"tc::{_norm(title)}::{_norm(company)}::{_norm(source)}"
    if len(raw) <= 295:
        return raw
    return f"urlh::{hashlib.sha256(raw.encode('utf-8')).hexdigest()}"


def _job_to_out(job: JobListing, freshness: str = "previously_stored") -> JobOut:
    tags = [value.strip() for value in (job.tags or "").split(",") if value.strip()]
    skills = [value.strip() for value in (job.required_skills or "").split(",") if value.strip()]
    return JobOut(
        id=job.external_id or str(job.id),
        db_id=job.id,
        source=job.source or "",
        title=job.title or "",
        company=job.company or "",
        location=job.location or "",
        country=job.country or "",
        work_mode=job.work_mode or "unknown",
        url=job.url or "",
        application_url=job.application_url or job.url or "",
        description=job.description or "",
        tags=tags[:20],
        required_skills=skills[:20],
        salary_text=job.salary_text or "",
        posted_at=job.posted_at or "",
        discovered_at=job.discovered_at.isoformat() if job.discovered_at else "",
        last_seen_at=job.last_seen_at.isoformat() if job.last_seen_at else "",
        is_expired=bool(job.is_expired),
        job_type=job.job_type or "",
        category=job.category or "",
        freshness="expired" if job.is_expired else freshness,
    )


def _utc_datetime(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _source_age_seconds(value: datetime | None, now: datetime) -> float | None:
    if value is None:
        return None
    return (_utc_datetime(now) - _utc_datetime(value)).total_seconds()


def _status_from_state(source: str, state: JobSourceState | None, *, cached: bool = False) -> JobSourceStatusOut:
    if state is None:
        return JobSourceStatusOut(source=source, status="unknown")
    successful = state.status in {"available", "partial"} and state.last_success_at is not None
    status = "cached" if cached and successful else state.status
    checked_at = (state.last_success_at or state.last_attempt_at) if successful else (state.last_attempt_at or state.last_success_at)
    return JobSourceStatusOut(
        source=source,
        status=status if status in {"available", "partial", "unavailable", "cached"} else "unknown",
        result_count=state.result_count,
        checked_at=checked_at.isoformat() if checked_at else "",
        warning=state.warning or "",
    )


async def _search_source(adapter, client: httpx.AsyncClient, params: JobSearchParams) -> SourceSearchResult:
    try:
        result = await adapter.search(client, params)
    except Exception as error:
        logger.exception("Job source adapter failed: %s", adapter.name)
        warning = f"{adapter.name} failed unexpectedly ({type(error).__name__}); saved listings are still available."
        return SourceSearchResult(
            status=SourceStatus(adapter.name, "unavailable", warning=warning),
        )
    if result.status is None:
        message = f"{adapter.name} returned no source status."
        logger.error("%s", message)
        return SourceSearchResult(status=SourceStatus(adapter.name, "unavailable", warning=message))
    return result


def _filter_and_rank(jobs: list[dict[str, Any]], query: str, limit: int) -> list[dict[str, Any]]:
    matched = [
        job for job in jobs
        if query_matches(
            query,
            " ".join(
                str(job.get(key) or "")
                for key in ("title", "company", "description", "location", "country", "source")
            ) + " " + " ".join(job.get("tags") or []),
        )
    ]

    def relevance(job: dict[str, Any]) -> int:
        terms = [term for term in re.split(r"\s+", query.casefold().strip()) if term]
        title = str(job.get("title") or "").casefold()
        tags = " ".join(job.get("tags") or []).casefold()
        description = str(job.get("description") or "").casefold()
        return sum(
            (8 if term in title else 0)
            + (3 if term in tags else 0)
            + (1 if term in description else 0)
            for term in terms
        )

    matched.sort(key=lambda job: str(job.get("posted_at") or ""), reverse=True)
    matched.sort(key=relevance, reverse=True)
    return matched[: max(1, min(limit, 100))]


async def _fetch_normalized_with_status(
    *,
    query: str,
    limit: int,
    location: str = "",
    country: str = "",
    source: str = "",
    db: Session | None = None,
) -> tuple[list[dict[str, Any]], list[str], list[JobSourceStatusOut], set[str]]:
    params = JobSearchParams(
        query=query.strip(),
        location=location.strip(),
        country=country.strip(),
        limit=limit,
    )
    selected_sources = [adapter for adapter in SOURCES if not source or adapter.name == source]
    source_statuses: dict[str, JobSourceStatusOut] = {
        adapter.name: JobSourceStatusOut(source=adapter.name, status="not_requested")
        for adapter in SOURCES
    }
    now = utcnow()
    warnings: list[str] = []

    def _plan_sources() -> list[Any]:
        to_fetch = []
        for adapter in selected_sources:
            state = db.get(JobSourceState, adapter.name) if db is not None else None
            age = _source_age_seconds(state.last_attempt_at, now) if state else None
            if (
                db is not None
                and state is not None
                and age is not None
                and (
                    (state.status in {"available", "partial"} and age < adapter.refresh_after_seconds)
                    or (state.status == "unavailable" and age < UNAVAILABLE_RETRY_SECONDS)
                )
            ):
                cached_flag = state.status in {"available", "partial"}
                previous = _status_from_state(adapter.name, state, cached=cached_flag)
                source_statuses[adapter.name] = previous
                if state.status == "unavailable" and state.warning:
                    warnings.append(state.warning)
                continue
            to_fetch.append(adapter)
        return to_fetch

    fetched_jobs: list[dict[str, Any]] = []
    results_to_fetch: list[Any] = []
    results: list[SourceSearchResult] = []

    async def _run_fetches(adapters_to_fetch: list[Any]) -> None:
        nonlocal results
        if not adapters_to_fetch:
            results = []
            return
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(connect=5.0, read=15.0, write=5.0, pool=5.0),
            headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
        ) as client:
            results = list(
                await asyncio.gather(
                    *(_search_source(adapter, client, params) for adapter in adapters_to_fetch)
                )
            )

    if db is not None:
        async with _get_discovery_lock():
            now = utcnow()
            results_to_fetch = _plan_sources()
            # Release any read transaction/connection back to the pool before slow external HTTP awaits.
            if not db.new and not db.dirty and not db.deleted:
                db.rollback()
            await _run_fetches(results_to_fetch)
            for adapter, result in zip(results_to_fetch, results):
                status = result.status
                if status is None:
                    continue
                source_statuses[adapter.name] = JobSourceStatusOut(
                    source=status.source,
                    status=status.status,
                    result_count=status.result_count,
                    checked_at=status.checked_at,
                    warning=status.warning,
                )
                if status.warning:
                    warnings.append(status.warning)
                if status.status in {"available", "partial"}:
                    fetched_jobs.extend(result.jobs)
                _upsert_source_state(db, adapter.name, status, now)
    else:
        results_to_fetch = _plan_sources()
        await _run_fetches(results_to_fetch)
        for adapter, result in zip(results_to_fetch, results):
            status = result.status
            if status is None:
                continue
            source_statuses[adapter.name] = JobSourceStatusOut(
                source=status.source,
                status=status.status,
                result_count=status.result_count,
                checked_at=status.checked_at,
                warning=status.warning,
            )
            if status.warning:
                warnings.append(status.warning)
            if status.status in {"available", "partial"}:
                fetched_jobs.extend(result.jobs)

    fresh_dedupe_keys: set[str] = set()
    deduped: list[dict[str, Any]] = []
    seen: set[str] = set()
    seen_tc: set[tuple[str, str]] = set()
    for job in fetched_jobs:
        if not isinstance(job, dict):
            continue
        if not str(job.get("title") or "").strip() or not str(job.get("url") or "").strip():
            continue
        key = job_dedupe_key(
            str(job.get("source") or ""),
            str(job.get("title") or ""),
            str(job.get("company") or ""),
            str(job.get("url") or ""),
        )
        tc_key = (_norm(str(job.get("title") or "")), _norm(str(job.get("company") or "")))
        if key in seen:
            continue
        if tc_key[0] and tc_key[1] and tc_key in seen_tc:
            continue
        seen.add(key)
        if tc_key[0] and tc_key[1]:
            seen_tc.add(tc_key)
        job["dedupe_key"] = key
        deduped.append(job)
        fresh_dedupe_keys.add(key)

    return (
        deduped,
        warnings,
        [source_statuses[adapter.name] for adapter in SOURCES],
        fresh_dedupe_keys,
    )


def _upsert_source_state(db: Session, source_name: str, status: SourceStatus, now: datetime) -> None:
    def _apply(row: JobSourceState) -> None:
        row.last_attempt_at = now
        row.status = str(status.status or "unknown")[:30]
        row.result_count = int(status.result_count or 0)
        row.warning = str(status.warning or "")[:1000]
        if row.status in {"available", "partial"}:
            row.last_success_at = now

    state = db.get(JobSourceState, source_name)
    if state is not None:
        _apply(state)
        db.add(state)
        return
    try:
        with db.begin_nested():
            row = JobSourceState(source=source_name[:100])
            _apply(row)
            db.add(row)
    except IntegrityError:
        existing = db.get(JobSourceState, source_name)
        if existing is not None:
            _apply(existing)
            db.add(existing)


async def _fetch_normalized(*, query: str, limit: int) -> tuple[list[dict[str, Any]], list[str]]:
    """Compatibility wrapper used by callers that do not need source status."""
    jobs, warnings, _statuses, _fresh_keys = await _fetch_normalized_with_status(
        query=query,
        limit=limit,
    )
    return _filter_and_rank(jobs, query, limit), warnings


async def search_jobs_detailed(query: str, *, limit: int = 20) -> tuple[list[JobOut], list[str]]:
    """Search public sources for automation without database persistence."""
    fetched, warnings = await _fetch_normalized(query=(query or "").strip(), limit=limit)
    results = [
        JobOut(
            id=job["external_id"],
            source=job["source"],
            title=job["title"],
            company=job.get("company", ""),
            location=job.get("location", ""),
            country=job.get("country", ""),
            work_mode=job.get("work_mode", "unknown"),
            url=job.get("url", ""),
            application_url=job.get("application_url", job.get("url", "")),
            description=job.get("description", ""),
            tags=job.get("tags", []),
            required_skills=job.get("required_skills", []),
            salary_text=job.get("salary_text", ""),
            posted_at=job.get("posted_at", ""),
            job_type=job.get("job_type", ""),
            category=job.get("category", ""),
            freshness="freshly_fetched",
        )
        for job in fetched
    ]
    return results, warnings


async def search_jobs(query: str, *, limit: int = 20) -> list[JobOut]:
    results, _warnings = await search_jobs_detailed(query, limit=limit)
    return results


def _update_listing_fields(target: JobListing, job: dict[str, Any], now: datetime) -> None:
    target.title = str(job.get("title") or target.title or "")[:300]
    target.company = str(job.get("company") or target.company or "")[:300]
    target.location = str(job.get("location") or target.location or "")[:200]
    target.country = str(job.get("country") or target.country or "")[:120]
    target.work_mode = str(job.get("work_mode") or target.work_mode or "unknown")[:40]
    target.url = str(job.get("url") or target.url or "")
    target.application_url = str(job.get("application_url") or target.application_url or target.url or "")
    target.description = str(job.get("description") or target.description or "")
    tags = job.get("tags") or []
    skills = job.get("required_skills") or []
    target.tags = (",".join(str(t) for t in tags) if isinstance(tags, list) else str(tags))[:2000]
    target.required_skills = (",".join(str(s) for s in skills) if isinstance(skills, list) else str(skills))[:2000]
    target.salary_text = str(job.get("salary_text") or target.salary_text or "")[:300]
    target.posted_at = str(job.get("posted_at") or target.posted_at or "")[:100]
    target.job_type = str(job.get("job_type") or target.job_type or "")[:100]
    target.category = str(job.get("category") or target.category or "")[:100]
    target.last_seen_at = now
    target.is_expired = False
    target.expires_at = None


def _upsert_jobs(db: Session, fetched: list[dict[str, Any]]) -> tuple[int, set[str]]:
    now = utcnow()
    created = 0
    fresh_keys: set[str] = set()
    unique_by_key: dict[str, dict[str, Any]] = {}
    for job in fetched:
        if not isinstance(job, dict):
            continue
        if not str(job.get("title") or "").strip() or not str(job.get("url") or "").strip():
            continue
        key = str(job.get("dedupe_key") or job_dedupe_key(
            str(job.get("source") or ""),
            str(job.get("title") or ""),
            str(job.get("company") or ""),
            str(job.get("url") or ""),
        ))[:300]
        if key not in unique_by_key:
            unique_by_key[key] = job

    for key, job in unique_by_key.items():
        fresh_keys.add(key)
        existing = db.query(JobListing).filter(JobListing.dedupe_key == key).first()
        if existing:
            _update_listing_fields(existing, job, now)
            db.add(existing)
        else:
            try:
                with db.begin_nested():
                    row = JobListing(
                        dedupe_key=key,
                        external_id=str(job.get("external_id") or "")[:200],
                        source=str(job.get("source") or "")[:100],
                        discovered_at=now,
                        last_seen_at=now,
                        is_expired=False,
                        status="discovered",
                    )
                    _update_listing_fields(row, job, now)
                    db.add(row)
                created += 1
            except IntegrityError:
                existing_retry = db.query(JobListing).filter(JobListing.dedupe_key == key).first()
                if existing_retry:
                    _update_listing_fields(existing_retry, job, now)
                    db.add(existing_retry)

    cutoff = now - timedelta(days=45)
    stale = db.query(JobListing).filter(
        or_(JobListing.is_expired.is_(False), JobListing.is_expired.is_(None)),
        JobListing.last_seen_at.isnot(None),
        JobListing.last_seen_at < cutoff,
    ).all()
    for row in stale:
        row.is_expired = True
        row.expires_at = now
        db.add(row)
    return created, fresh_keys


async def discover_and_store_jobs_with_status(
    db: Session,
    *,
    query: str,
    limit: int = 20,
    location: str = "",
    country: str = "",
    source: str = "",
) -> tuple[int, list[str], list[JobSourceStatusOut], set[str]]:
    fetched, warnings, statuses, _fresh_keys = await _fetch_normalized_with_status(
        query=query,
        limit=limit,
        location=location,
        country=country,
        source=source,
        db=db,
    )
    created, fresh_keys = _upsert_jobs(db, fetched)
    try:
        db.commit()
    except IntegrityError:
        logger.warning("Concurrent job discovery commit conflict resolved via retry")
        db.rollback()
        created, fresh_keys = _upsert_jobs(db, fetched)
        db.commit()
    return created, warnings, statuses, fresh_keys


async def discover_and_store_jobs(db: Session, *, query: str, limit: int = 20) -> tuple[int, list[str]]:
    """Backward-compatible upsert wrapper for existing callers."""
    created, warnings, _statuses, _fresh_keys = await discover_and_store_jobs_with_status(
        db,
        query=query,
        limit=limit,
    )
    return created, warnings


def get_source_statuses(db: Session, source: str = "", *, cached: bool = False) -> list[JobSourceStatusOut]:
    statuses = []
    for adapter in SOURCES:
        if source and adapter.name != source:
            statuses.append(JobSourceStatusOut(source=adapter.name, status="not_requested"))
            continue
        statuses.append(_status_from_state(adapter.name, db.get(JobSourceState, adapter.name), cached=cached))
    return statuses


def query_jobs(
    db: Session,
    *,
    q: str = "",
    limit: int = 20,
    offset: int = 0,
    source: str = "",
    location: str = "",
    country: str = "",
    skills: str = "",
    work_mode: str = "",
    category: str = "",
    sort: str = "relevance",
    include_expired: bool = False,
) -> tuple[list[JobOut], int]:
    query = db.query(JobListing)
    if not include_expired:
        query = query.filter(or_(JobListing.is_expired.is_(False), JobListing.is_expired.is_(None)))
    terms = [term for term in re.split(r"\s+", q.strip().lower()) if term][:8]
    for term in terms:
        like = _like_pattern(term)
        query = query.filter(or_(
            func.lower(JobListing.title).like(like, escape="\\"),
            func.lower(JobListing.company).like(like, escape="\\"),
            func.lower(JobListing.description).like(like, escape="\\"),
            func.lower(JobListing.tags).like(like, escape="\\"),
            func.lower(JobListing.location).like(like, escape="\\"),
            func.lower(JobListing.country).like(like, escape="\\"),
        ))
    if source:
        query = query.filter(JobListing.source == source)
    if location:
        loc_like = _like_pattern(location.strip().lower())
        query = query.filter(or_(
            func.lower(JobListing.location).like(loc_like, escape="\\"),
            func.lower(JobListing.country).like(loc_like, escape="\\"),
        ))
    if country:
        query = query.filter(func.lower(JobListing.country).like(_like_pattern(country.strip().lower()), escape="\\"))
    skill_terms = [term.strip().lower() for term in re.split(r"[,\n]+", skills) if term.strip()][:8]
    for term in skill_terms:
        like = _like_pattern(term)
        query = query.filter(or_(
            func.lower(JobListing.tags).like(like, escape="\\"),
            func.lower(JobListing.required_skills).like(like, escape="\\"),
            func.lower(JobListing.description).like(like, escape="\\"),
        ))
    if work_mode:
        query = query.filter(JobListing.work_mode == work_mode)
    if category:
        query = query.filter(JobListing.category == category)

    if sort == "company":
        query = query.order_by(JobListing.company.asc(), JobListing.id.desc())
    elif sort == "title":
        query = query.order_by(JobListing.title.asc(), JobListing.id.desc())
    elif sort == "recent":
        query = query.order_by(JobListing.posted_at.desc(), JobListing.last_seen_at.desc(), JobListing.id.desc())
    else:
        relevance = case((JobListing.category == "internship", 2), else_=0)
        phrase = " ".join(terms)
        if len(terms) >= 2:
            relevance += case((func.lower(JobListing.title).like(_like_pattern(phrase), escape="\\"), 6), else_=0)
        for term in terms:
            like = _like_pattern(term)
            relevance += (
                case((func.lower(JobListing.title).like(like, escape="\\"), 8), else_=0)
                + case((func.lower(JobListing.tags).like(like, escape="\\"), 3), else_=0)
                + case((func.lower(JobListing.company).like(like, escape="\\"), 2), else_=0)
                + case((func.lower(JobListing.description).like(like, escape="\\"), 1), else_=0)
            )
        if terms:
            query = query.order_by(
                relevance.desc(),
                JobListing.posted_at.desc(),
                JobListing.last_seen_at.desc(),
                JobListing.id.desc(),
            )
        else:
            query = query.order_by(
                relevance.desc(),
                JobListing.posted_at.desc(),
                JobListing.last_seen_at.desc(),
                JobListing.id.desc(),
            )

    safe_offset = max(0, offset)
    safe_limit = max(1, min(limit, 100))

    if source:
        total = query.count()
        rows = query.offset(safe_offset).limit(safe_limit).all()
        return [_job_to_out(row) for row in rows], total

    # Cross-source search: deduplicate listings with identical normalized (title, company)
    # while keeping exact pagination counts.
    candidates = query.with_entities(JobListing.id, JobListing.title, JobListing.company).all()
    unique_ids: list[int] = []
    seen_tc: set[tuple[str, str]] = set()
    for row_id, row_title, row_company in candidates:
        tc_key = (_norm(row_title or ""), _norm(row_company or ""))
        if tc_key[0] and tc_key[1]:
            if tc_key in seen_tc:
                continue
            seen_tc.add(tc_key)
        unique_ids.append(row_id)

    total = len(unique_ids)
    page_ids = unique_ids[safe_offset : safe_offset + safe_limit]
    if not page_ids:
        return [], total
    rows_by_id = {row.id: row for row in db.query(JobListing).filter(JobListing.id.in_(page_ids)).all()}
    ordered_rows = [rows_by_id[row_id] for row_id in page_ids if row_id in rows_by_id]
    return [_job_to_out(row) for row in ordered_rows], total


def get_job(db: Session, job_id: int) -> JobOut | None:
    row = db.get(JobListing, job_id)
    if row is None:
        return None
    return _job_to_out(row)
