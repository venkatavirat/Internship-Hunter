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
    salary_text,
)

JOBICY_URL = "https://jobicy.com/api/jobs"


def normalize_jobicy(item: dict[str, Any]) -> dict[str, Any] | None:
    title = str(item.get("jobTitle") or item.get("title") or "").strip()
    url = normalize_url(str(item.get("url") or item.get("jobUrl") or ""))
    if not title or not url:
        return None
    company = str(item.get("companyName") or item.get("company") or "")
    description = clean_text(item.get("jobDescription") or item.get("description"))[:12000]
    location = str(item.get("jobGeo") or item.get("location") or "")
    tags_raw = item.get("jobIndustry")
    tags = [str(tag) for tag in tags_raw if str(tag).strip()][:12] if isinstance(tags_raw, list) else []
    job_type_raw = item.get("jobType")
    job_type = ", ".join(str(value) for value in job_type_raw) if isinstance(job_type_raw, list) else str(job_type_raw or "")
    return {
        "external_id": id_for("jobicy", str(item.get("id") or item.get("jobId") or ""), title, company, url),
        "source": "jobicy",
        "title": title,
        "company": company,
        "location": location,
        "country": infer_country(location),
        "work_mode": infer_work_mode(location, job_type, description),
        "url": url,
        "application_url": url,
        "description": description,
        "tags": tags,
        "required_skills": extract_skills(tags, description),
        "salary_text": salary_text(item.get("annualSalaryMin"), item.get("annualSalaryMax"), item.get("salaryCurrency")),
        "posted_at": parse_posted_at(item.get("pubDate") or item.get("publishedAt")),
        "job_type": job_type,
        "category": infer_category(title, tags, job_type),
    }


class JobicySource:
    name = "jobicy"
    refresh_after_seconds = 60 * 60
    max_pages = 2

    async def search(self, client: httpx.AsyncClient, params: JobSearchParams) -> SourceSearchResult:
        jobs: list[dict[str, Any]] = []
        warnings: list[str] = []
        cursor = ""
        for _ in range(self.max_pages):
            request_params: dict[str, Any] = {"count": 100}
            if cursor:
                request_params["cursor"] = cursor
            data, warning = await fetch_json(client, "Jobicy", JOBICY_URL, request_params)
            if warning:
                warnings.append(warning)
                break
            items = data.get("jobs")
            if not isinstance(items, list):
                warnings.append("Jobicy returned an unexpected job list; saved listings are still available.")
                break
            jobs.extend(job for item in items if isinstance(item, dict) if (job := normalize_jobicy(item)))
            cursor = str(data.get("nextCursor") or "")
            if not cursor:
                break

        checked_at = datetime.now(timezone.utc).isoformat()
        status = "unavailable" if warnings and not jobs else "partial" if warnings else "available"
        return SourceSearchResult(
            jobs=jobs,
            status=SourceStatus(self.name, status, len(jobs), checked_at, " ".join(warnings)),
        )
