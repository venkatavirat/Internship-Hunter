from datetime import datetime, timezone
from typing import Any

import httpx

from .base import JobSearchParams, SourceSearchResult, SourceStatus
from .common import (
    USER_AGENT,
    clean_text,
    extract_skills,
    id_for,
    infer_category,
    infer_country,
    infer_work_mode,
    normalize_url,
    parse_posted_at,
    safe_normalize_items,
    salary_text,
)

REMOTIVE_URL = "https://remotive.com/api/remote-jobs"


def normalize_remotive(item: dict[str, Any]) -> dict[str, Any] | None:
    title = clean_text(item.get("title"))
    url = normalize_url(str(item.get("url") or ""))
    if not title or not url:
        return None
    company = clean_text(item.get("company_name"))
    description = clean_text(item.get("description"))[:12000]
    location = clean_text(item.get("candidate_required_location")) or "Remote"
    raw_tags = item.get("tags")
    tags = [clean_text(tag) for tag in raw_tags if clean_text(tag)][:12] if isinstance(raw_tags, list) else []
    job_type = clean_text(item.get("job_type"))
    work_mode = infer_work_mode(location, job_type, description)
    if work_mode == "unknown":
        work_mode = "remote"
    return {
        "external_id": id_for("remotive", str(item.get("id") or ""), title, company, url),
        "source": "remotive",
        "title": title,
        "company": company,
        "location": location,
        "country": infer_country(location),
        "work_mode": work_mode,
        "url": url,
        "application_url": url,
        "description": description,
        "tags": tags,
        "required_skills": extract_skills(tags, description),
        "salary_text": salary_text(item.get("salary")),
        "posted_at": parse_posted_at(item.get("publication_date")),
        "job_type": job_type,
        "category": infer_category(title, tags, job_type),
    }


class RemotiveSource:
    name = "remotive"
    refresh_after_seconds = 6 * 60 * 60

    async def search(self, client: httpx.AsyncClient, params: JobSearchParams) -> SourceSearchResult:
        # Fetch a broad feed so different user-entered roles can be filtered locally
        # without repeatedly querying Remotive, which advises at most four requests/day.
        data, warning = await _fetch_remotive(client)
        checked_at = datetime.now(timezone.utc).isoformat()
        if warning:
            return SourceSearchResult(status=SourceStatus(self.name, "unavailable", checked_at=checked_at, warning=warning))
        items = data.get("jobs")
        if not isinstance(items, list):
            message = "Remotive returned an unexpected job list; saved listings are still available."
            return SourceSearchResult(status=SourceStatus(self.name, "unavailable", checked_at=checked_at, warning=message))
        jobs = safe_normalize_items(items, normalize_remotive, "Remotive")
        return SourceSearchResult(jobs=jobs, status=SourceStatus(self.name, "available", len(jobs), checked_at))


async def _fetch_remotive(client: httpx.AsyncClient) -> tuple[dict[str, Any], str]:
    from .common import fetch_json

    data, warning = await fetch_json(client, "Remotive", REMOTIVE_URL, {"limit": 100})
    return data or {}, warning
