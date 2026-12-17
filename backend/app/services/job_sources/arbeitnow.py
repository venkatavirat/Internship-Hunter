from datetime import datetime, timezone
from typing import Any

import httpx

from .base import JobSearchParams, SourceSearchResult, SourceStatus
from .common import (
    clean_text,
    extract_skills,
    fetch_json,
    id_for,
    infer_category,
    infer_country,
    infer_work_mode,
    normalize_url,
    parse_posted_at,
    safe_normalize_items,
)

ARBEITNOW_URL = "https://www.arbeitnow.com/api/job-board-api"


def normalize_arbeitnow(item: dict[str, Any]) -> dict[str, Any] | None:
    title = clean_text(item.get("title"))
    url = normalize_url(str(item.get("url") or ""))
    if not title or not url:
        return None
    company = clean_text(item.get("company_name"))
    description = clean_text(item.get("description"))[:12000]
    location = clean_text(item.get("location"))
    remote = bool(item.get("remote"))
    if remote and not location:
        location = "Remote"
    raw_tags = item.get("tags")
    tags = [clean_text(tag) for tag in raw_tags if clean_text(tag)][:12] if isinstance(raw_tags, list) else []
    job_types = item.get("job_types")
    job_type = clean_text(job_types[0]) if isinstance(job_types, list) and job_types else ""
    return {
        "external_id": id_for("arbeitnow", str(item.get("slug") or ""), title, company, url),
        "source": "arbeitnow",
        "title": title,
        "company": company,
        "location": location,
        "country": infer_country(location),
        "work_mode": infer_work_mode(location, "remote" if remote else "", description),
        "url": url,
        "application_url": url,
        "description": description,
        "tags": tags,
        "required_skills": extract_skills(tags, description),
        "salary_text": "",
        "posted_at": parse_posted_at(item.get("created_at")),
        "job_type": job_type,
        "category": infer_category(title, tags, job_type),
    }


class ArbeitnowSource:
    name = "arbeitnow"
    refresh_after_seconds = 60 * 60
    max_pages = 2

    async def search(self, client: httpx.AsyncClient, params: JobSearchParams) -> SourceSearchResult:
        jobs: list[dict[str, Any]] = []
        warnings: list[str] = []
        for page in range(1, self.max_pages + 1):
            data, warning = await fetch_json(client, "Arbeitnow", ARBEITNOW_URL, {"page": page})
            if warning:
                warnings.append(warning)
                break
            items = data.get("data")
            if not isinstance(items, list):
                warnings.append("Arbeitnow returned an unexpected job list; saved listings are still available.")
                break
            jobs.extend(safe_normalize_items(items, normalize_arbeitnow, "Arbeitnow"))
            links = data.get("links") or {}
            if not isinstance(links, dict) or not links.get("next"):
                break

        checked_at = datetime.now(timezone.utc).isoformat()
        status = "unavailable" if warnings and not jobs else "partial" if warnings else "available"
        return SourceSearchResult(
            jobs=jobs,
            status=SourceStatus(self.name, status, len(jobs), checked_at, " ".join(warnings)),
        )
