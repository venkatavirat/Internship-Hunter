import hashlib
import re
from typing import Any

import httpx

from ..models.schemas import JobOut

REMOTIVE_URL = "https://remotive.com/api/remote-jobs"
ARBEITNOW_URL = "https://www.arbeitnow.com/api/job-board-api"
USER_AGENT = "InternshipHunter/1.0 (+local student project)"


def _clean_text(value: str | None) -> str:
    if not value:
        return ""
    # strip simple HTML tags from descriptions
    text = re.sub(r"<[^>]+>", " ", value)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def _id_for(source: str, *parts: str) -> str:
    raw = "|".join([source, *parts])
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]


def _normalize_remotive(item: dict[str, Any], query: str) -> JobOut | None:
    title = str(item.get("title") or "")
    company = str(item.get("company_name") or "")
    desc = _clean_text(item.get("description"))
    hay = f"{title} {company} {desc}".lower()
    # Remotive search can be broad; apply a light client-side filter when query given.
    if query:
        terms = [t for t in re.split(r"\s+", query.lower()) if t]
        if terms and not any(t in hay for t in terms):
            # still allow if title contains 'intern' when user searched intern
            if not ("intern" in query.lower() and "intern" in hay):
                return None
    return JobOut(
        id=_id_for("remotive", str(item.get("id") or ""), title, company),
        source="remotive",
        title=title,
        company=company,
        location=str(item.get("candidate_required_location") or "Remote"),
        url=str(item.get("url") or ""),
        description=desc[:4000],
        tags=[str(t) for t in (item.get("tags") or [])][:12],
        posted_at=str(item.get("publication_date") or ""),
        job_type=str(item.get("job_type") or ""),
    )


def _normalize_arbeitnow(item: dict[str, Any], query: str) -> JobOut | None:
    title = str(item.get("title") or "")
    company = str(item.get("company_name") or "")
    desc = _clean_text(item.get("description"))
    location = str(item.get("location") or "")
    remote = item.get("remote")
    if remote and not location:
        location = "Remote"
    hay = f"{title} {company} {desc} {location}".lower()
    if query:
        terms = [t for t in re.split(r"\s+", query.lower()) if t]
        if terms and not any(t in hay for t in terms):
            if not ("intern" in query.lower() and "intern" in hay):
                return None
    slug = str(item.get("slug") or "")
    return JobOut(
        id=_id_for("arbeitnow", slug, title, company),
        source="arbeitnow",
        title=title,
        company=company,
        location=location,
        url=str(item.get("url") or ""),
        description=desc[:4000],
        tags=[str(t) for t in (item.get("tags") or [])][:12],
        posted_at=str(item.get("created_at") or ""),
        job_type=str(item.get("job_types", [""])[0] if item.get("job_types") else ""),
    )


async def search_jobs_detailed(query: str, *, limit: int = 20) -> tuple[list[JobOut], list[str]]:
    query = (query or "").strip()
    limit = max(1, min(limit, 50))
    results: list[JobOut] = []
    warnings: list[str] = []
    seen: set[tuple[str, str]] = set()

    async with httpx.AsyncClient(timeout=20.0, headers={"User-Agent": USER_AGENT}) as client:
        # Remotive
        try:
            params = {"search": query or "intern", "limit": 50}
            r = await client.get(REMOTIVE_URL, params=params)
            if r.status_code != 200:
                warnings.append(f"Remotive returned HTTP {r.status_code}; results may be incomplete.")
            else:
                data = r.json()
                for item in data.get("jobs", [])[:100]:
                    job = _normalize_remotive(item, query)
                    if not job:
                        continue
                    key = (job.title.lower(), job.company.lower())
                    if key in seen:
                        continue
                    seen.add(key)
                    results.append(job)
        except Exception:
            # One source failing must not break the whole search.
            warnings.append("Remotive is temporarily unavailable; results may be incomplete.")

        # Arbeitnow
        try:
            r = await client.get(ARBEITNOW_URL)
            if r.status_code != 200:
                warnings.append(f"Arbeitnow returned HTTP {r.status_code}; results may be incomplete.")
            else:
                data = r.json()
                for item in data.get("data", [])[:200]:
                    job = _normalize_arbeitnow(item, query)
                    if not job:
                        continue
                    key = (job.title.lower(), job.company.lower())
                    if key in seen:
                        continue
                    seen.add(key)
                    results.append(job)
        except Exception:
            warnings.append("Arbeitnow is temporarily unavailable; results may be incomplete.")

    # Prefer items that look like internships when query mentions intern.
    def score(job: JobOut) -> int:
        text = f"{job.title} {job.description} {' '.join(job.tags)}".lower()
        s = 0
        if "intern" in text:
            s += 5
        if query:
            for term in re.split(r"\s+", query.lower()):
                if term and term in text:
                    s += 1
        return -s

    results.sort(key=score)
    return results[:limit], warnings


async def search_jobs(query: str, *, limit: int = 20) -> list[JobOut]:
    """Backward-compatible helper for callers that only need results."""
    results, _warnings = await search_jobs_detailed(query, limit=limit)
    return results
