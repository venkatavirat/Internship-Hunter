import hashlib
import re
from typing import Any

import httpx
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from ..models.db_models import JobListing, utcnow
from ..models.schemas import JobOut

REMOTIVE_URL = "https://remotive.com/api/remote-jobs"
ARBEITNOW_URL = "https://www.arbeitnow.com/api/job-board-api"
JOBICY_URL = "https://jobicy.com/api/v2/remote-jobs"
USER_AGENT = "InternshipHunter/1.0 (+local student project)"

COUNTRY_HINTS = {
    "india": "India", "united states": "United States", "usa": "United States", "us": "United States",
    "uk": "United Kingdom", "united kingdom": "United Kingdom", "canada": "Canada", "germany": "Germany",
    "australia": "Australia", "singapore": "Singapore", "ireland": "Ireland", "france": "France",
}


def _clean_text(value: str | None) -> str:
    if not value:
        return ""
    text = re.sub(r"<[^>]+>", " ", str(value))
    return re.sub(r"\s+", " ", text).strip()


def _id_for(source: str, *parts: str) -> str:
    raw = "|".join([source, *parts])
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip().lower())


def _normalize_url(url: str) -> str:
    u = (url or "").strip()
    if not u:
        return ""
    u = re.sub(r"#.*$", "", u)
    u = re.sub(r"[?&](utm_[^=&]+|ref=[^=&]+|fbclid=[^=&]+)=[^&]*", "", u)
    u = re.sub(r"[?&]$", "", u)
    return u.rstrip("/")


def job_dedupe_key(source: str, title: str, company: str, url: str) -> str:
    norm_url = _normalize_url(url)
    if norm_url:
        return f"url::{norm_url.lower()}"
    return f"tc::{_norm(title)}::{_norm(company)}::{_norm(source)}"


def _infer_work_mode(*parts: str) -> str:
    text = " ".join(p for p in parts if p).lower()
    if "hybrid" in text:
        return "hybrid"
    if "remote" in text or "work from home" in text or "anywhere" in text or "worldwide" in text:
        return "remote"
    if "on-site" in text or "onsite" in text or "in office" in text:
        return "onsite"
    return "unknown"


def _infer_country(location: str) -> str:
    low = (location or "").lower()
    for hint, name in COUNTRY_HINTS.items():
        if re.search(rf"\b{re.escape(hint)}\b", low):
            return name
    if "," in (location or ""):
        tail = location.split(",")[-1].strip()
        if 2 <= len(tail) <= 40 and not any(ch.isdigit() for ch in tail):
            return tail
    return ""


def _infer_category(title: str, tags: list[str], job_type: str) -> str:
    text = f"{title} {' '.join(tags)} {job_type}".lower()
    if "intern" in text:
        return "internship"
    if "junior" in text or "entry" in text or "graduate" in text:
        return "entry_level"
    return "job"


def _extract_skills(tags: list[str], description: str) -> list[str]:
    skills: list[str] = []
    seen: set[str] = set()
    for t in tags:
        tt = str(t).strip()
        if tt and tt.lower() not in seen:
            seen.add(tt.lower()); skills.append(tt[:60])
    for token in ["python", "java", "javascript", "typescript", "react", "node", "sql", "aws", "docker", "git", "excel", "figma"]:
        if re.search(rf"\b{re.escape(token)}\b", (description or "").lower()) and token not in seen:
            seen.add(token); skills.append(token)
    return skills[:15]


def _salary_text(*values: Any) -> str:
    for v in values:
        if v is None:
            continue
        if isinstance(v, (int, float)) and v > 0:
            return str(int(v)) if isinstance(v, float) and v.is_integer() else str(v)
        s = str(v).strip()
        if s and s.lower() not in {"0", "none", "null", "nan"}:
            return s[:120]
    return ""


def _parse_dt(value: str | None) -> str:
    if not value:
        return ""
    return str(value).strip()[:100]


def _query_matches(query: str, haystack: str) -> bool:
    q = (query or "").strip().lower()
    if not q:
        return True
    terms = [t for t in re.split(r"\s+", q) if t]
    if not terms:
        return True
    if any(t in haystack for t in terms):
        return True
    if "intern" in q and "intern" in haystack:
        return True
    return False


def _job_to_out(job: JobListing) -> JobOut:
    tags = [t.strip() for t in (job.tags or "").split(",") if t.strip()]
    skills = [s.strip() for s in (job.required_skills or "").split(",") if s.strip()]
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
    )


def _normalize_remotive(item: dict[str, Any], query: str) -> dict[str, Any] | None:
    title = str(item.get("title") or "")
    company = str(item.get("company_name") or "")
    desc = _clean_text(item.get("description"))
    location = str(item.get("candidate_required_location") or "Remote")
    tags = [str(t) for t in (item.get("tags") or [])][:12]
    hay = f"{title} {company} {desc} {location} {' '.join(tags)}".lower()
    if not _query_matches(query, hay):
        return None
    url = _normalize_url(str(item.get("url") or ""))
    job_type = str(item.get("job_type") or "")
    return {
        "external_id": _id_for("remotive", str(item.get("id") or ""), title, company),
        "source": "remotive", "title": title, "company": company, "location": location,
        "country": _infer_country(location), "work_mode": _infer_work_mode(location, job_type, desc),
        "url": url, "application_url": url, "description": desc[:4000], "tags": tags,
        "required_skills": _extract_skills(tags, desc), "salary_text": _salary_text(item.get("salary")),
        "posted_at": _parse_dt(str(item.get("publication_date") or "")), "job_type": job_type,
        "category": _infer_category(title, tags, job_type),
    }


def _normalize_arbeitnow(item: dict[str, Any], query: str) -> dict[str, Any] | None:
    title = str(item.get("title") or "")
    company = str(item.get("company_name") or "")
    desc = _clean_text(item.get("description"))
    location = str(item.get("location") or "")
    remote = item.get("remote")
    if remote and not location:
        location = "Remote"
    tags = [str(t) for t in (item.get("tags") or [])][:12]
    hay = f"{title} {company} {desc} {location} {' '.join(tags)}".lower()
    if not _query_matches(query, hay):
        return None
    url = _normalize_url(str(item.get("url") or ""))
    job_type = str((item.get("job_types") or [""])[0] if item.get("job_types") else "")
    return {
        "external_id": _id_for("arbeitnow", str(item.get("slug") or ""), title, company),
        "source": "arbeitnow", "title": title, "company": company, "location": location or ("Remote" if remote else ""),
        "country": _infer_country(location), "work_mode": _infer_work_mode(location, "remote" if remote else "", desc),
        "url": url, "application_url": url, "description": desc[:4000], "tags": tags,
        "required_skills": _extract_skills(tags, desc), "salary_text": "",
        "posted_at": _parse_dt(str(item.get("created_at") or "")), "job_type": job_type,
        "category": _infer_category(title, tags, job_type),
    }


def _normalize_jobicy(item: dict[str, Any], query: str) -> dict[str, Any] | None:
    title = str(item.get("jobTitle") or item.get("title") or "")
    company = str(item.get("companyName") or item.get("company") or "")
    desc = _clean_text(item.get("jobDescription") or item.get("description"))
    location = str(item.get("jobGeo") or item.get("location") or "Remote")
    tags_raw = item.get("jobIndustry")
    tags = [str(t) for t in (tags_raw or [])][:8] if isinstance(tags_raw, list) else []
    job_type = str(item.get("jobType") or "")
    hay = f"{title} {company} {desc} {location} {' '.join(tags)} {job_type}".lower()
    if not _query_matches(query, hay):
        return None
    url = _normalize_url(str(item.get("url") or item.get("jobUrl") or ""))
    return {
        "external_id": _id_for("jobicy", str(item.get("id") or item.get("jobId") or ""), title, company),
        "source": "jobicy", "title": title, "company": company, "location": location,
        "country": _infer_country(location), "work_mode": _infer_work_mode(location, job_type, desc),
        "url": url, "application_url": url, "description": desc[:4000], "tags": tags,
        "required_skills": _extract_skills(tags, desc),
        "salary_text": _salary_text(item.get("annualSalaryMin"), item.get("annualSalaryMax"), item.get("salaryCurrency")),
        "posted_at": _parse_dt(str(item.get("pubDate") or item.get("publishedAt") or "")),
        "job_type": job_type, "category": _infer_category(title, tags, job_type),
    }


def _score(job: dict[str, Any], query: str) -> int:
    text = f"{job.get('title','')} {job.get('description','')} {' '.join(job.get('tags') or [])}".lower()
    s = 0
    if "intern" in text:
        s += 5
    for term in re.split(r"\s+", (query or "").lower()):
        if term and term in text:
            s += 1
    return -s


async def _fetch_normalized(*, query: str, limit: int) -> tuple[list[dict[str, Any]], list[str]]:
    query = (query or "").strip()
    raw: list[dict[str, Any]] = []
    warnings: list[str] = []
    seen: set[str] = set()

    async with httpx.AsyncClient(timeout=20.0, headers={"User-Agent": USER_AGENT}) as client:
        try:
            r = await client.get(REMOTIVE_URL, params={"search": query or "intern", "limit": 50})
            if r.status_code != 200:
                warnings.append(f"Remotive returned HTTP {r.status_code}; results may be incomplete.")
            else:
                for item in (r.json().get("jobs") or [])[:100]:
                    n = _normalize_remotive(item, query)
                    if n:
                        raw.append(n)
        except Exception:
            warnings.append("Remotive is temporarily unavailable; results may be incomplete.")
        try:
            r = await client.get(ARBEITNOW_URL)
            if r.status_code != 200:
                warnings.append(f"Arbeitnow returned HTTP {r.status_code}; results may be incomplete.")
            else:
                for item in (r.json().get("data") or [])[:200]:
                    n = _normalize_arbeitnow(item, query)
                    if n:
                        raw.append(n)
        except Exception:
            warnings.append("Arbeitnow is temporarily unavailable; results may be incomplete.")
        try:
            params: dict[str, Any] = {"count": 50}
            if query:
                params["tag"] = query.split()[0][:30]
            r = await client.get(JOBICY_URL, params=params)
            if r.status_code == 200:
                for item in (r.json().get("jobs") or [])[:100]:
                    n = _normalize_jobicy(item, query)
                    if n:
                        raw.append(n)
        except Exception:
            pass

    deduped: list[dict[str, Any]] = []
    for job in raw:
        key = job_dedupe_key(job.get("source",""), job.get("title",""), job.get("company",""), job.get("url",""))
        if key in seen:
            continue
        seen.add(key)
        job["dedupe_key"] = key
        deduped.append(job)
    deduped.sort(key=lambda j: _score(j, query))
    return deduped[: max(1, min(limit, 50))], warnings


async def search_jobs_detailed(query: str, *, limit: int = 20) -> tuple[list[JobOut], list[str]]:
    """Backward-compatible search used by automation; no DB persistence."""
    fetched, warnings = await _fetch_normalized(query=(query or "").strip(), limit=limit)
    results = [JobOut(
        id=j["external_id"], source=j["source"], title=j["title"], company=j["company"], location=j.get("location",""),
        country=j.get("country",""), work_mode=j.get("work_mode","unknown"), url=j.get("url",""),
        application_url=j.get("application_url", j.get("url","")), description=j.get("description",""),
        tags=j.get("tags", []), required_skills=j.get("required_skills", []), salary_text=j.get("salary_text",""),
        posted_at=j.get("posted_at",""), job_type=j.get("job_type",""), category=j.get("category",""),
    ) for j in fetched]
    return results, warnings


async def search_jobs(query: str, *, limit: int = 20) -> list[JobOut]:
    results, _warnings = await search_jobs_detailed(query, limit=limit)
    return results


async def discover_and_store_jobs(db: Session, *, query: str, limit: int = 20) -> tuple[int, list[str]]:
    """Fetch from sources and upsert into DB. Returns (created_count, warnings)."""
    query = (query or "").strip() or "intern"
    fetched, warnings = await _fetch_normalized(query=query, limit=limit)
    now = utcnow()
    created = 0
    for job in fetched:
        key = job["dedupe_key"]
        existing = db.query(JobListing).filter(JobListing.dedupe_key == key).first()
        if existing:
            existing.title = job.get("title") or existing.title
            existing.company = job.get("company") or existing.company
            existing.location = job.get("location") or existing.location
            existing.country = job.get("country") or existing.country
            existing.work_mode = job.get("work_mode") or existing.work_mode
            existing.url = job.get("url") or existing.url
            existing.application_url = job.get("application_url") or existing.application_url or existing.url
            existing.description = job.get("description") or existing.description
            existing.tags = ",".join(job.get("tags") or [])[:1000]
            existing.required_skills = ",".join(job.get("required_skills") or [])[:1000]
            existing.salary_text = job.get("salary_text") or existing.salary_text
            existing.posted_at = job.get("posted_at") or existing.posted_at
            existing.job_type = job.get("job_type") or existing.job_type
            existing.category = job.get("category") or existing.category
            existing.last_seen_at = now
            existing.is_expired = False
            existing.expires_at = None
            db.add(existing)
        else:
            db.add(JobListing(
                dedupe_key=key, external_id=job.get("external_id",""), source=job.get("source",""),
                title=job.get("title",""), company=job.get("company",""), location=job.get("location",""),
                country=job.get("country",""), work_mode=job.get("work_mode","unknown"), url=job.get("url",""),
                application_url=job.get("application_url") or job.get("url",""), description=job.get("description",""),
                tags=",".join(job.get("tags") or []), required_skills=",".join(job.get("required_skills") or []),
                salary_text=job.get("salary_text",""), posted_at=job.get("posted_at",""),
                discovered_at=now, last_seen_at=now, is_expired=False,
                job_type=job.get("job_type",""), category=job.get("category",""), status="discovered",
            ))
            created += 1
    # Mark stale listings as expired (not seen in 45 days). Conservative; no deletion.
    try:
        from datetime import timedelta
        cutoff = now - timedelta(days=45)
        stale = db.query(JobListing).filter(JobListing.is_expired.is_(False), JobListing.last_seen_at < cutoff).all()
        for row in stale:
            row.is_expired = True
            row.expires_at = now
            db.add(row)
    except Exception:
        pass
    db.commit()
    return created, warnings


def query_jobs(
    db: Session,
    *,
    q: str = "",
    limit: int = 20,
    offset: int = 0,
    source: str = "",
    location: str = "",
    country: str = "",
    work_mode: str = "",
    category: str = "",
    sort: str = "recent",
    include_expired: bool = False,
) -> tuple[list[JobOut], int]:
    qry = db.query(JobListing)
    if not include_expired:
        qry = qry.filter(JobListing.is_expired.is_(False))
    if q:
        terms = [t for t in re.split(r"\s+", q.strip().lower()) if t]
        # Match any token across searchable fields (portable LIKE-based).
        token_clauses = []
        for term in terms[:8]:
            like = f"%{term}%"
            token_clauses.append(or_(
                func.lower(JobListing.title).like(like),
                func.lower(JobListing.company).like(like),
                func.lower(JobListing.description).like(like),
                func.lower(JobListing.tags).like(like),
                func.lower(JobListing.location).like(like),
                func.lower(JobListing.country).like(like),
            ))
        if token_clauses:
            # any token matches (broad, consistent with source fetch)
            qry = qry.filter(or_(*token_clauses))
    if source:
        qry = qry.filter(JobListing.source == source)
    if location:
        qry = qry.filter(func.lower(JobListing.location).like(f"%{location.lower()}%"))
    if country:
        qry = qry.filter(func.lower(JobListing.country).like(f"%{country.lower()}%"))
    if work_mode:
        qry = qry.filter(JobListing.work_mode == work_mode)
    if category:
        qry = qry.filter(JobListing.category == category)

    total = qry.count()
    if sort == "company":
        qry = qry.order_by(JobListing.company.asc(), JobListing.id.desc())
    elif sort == "title":
        qry = qry.order_by(JobListing.title.asc(), JobListing.id.desc())
    else:
        qry = qry.order_by(JobListing.last_seen_at.desc(), JobListing.discovered_at.desc(), JobListing.id.desc())

    rows = qry.offset(max(0, offset)).limit(max(1, min(limit, 100))).all()
    return [_job_to_out(r) for r in rows], total


def get_job(db: Session, job_id: int) -> JobOut | None:
    row = db.get(JobListing, job_id)
    if not row:
        return None
    return _job_to_out(row)
