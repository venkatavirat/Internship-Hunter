from datetime import datetime, timezone
from typing import Any

import httpx

from .base import JobSearchParams, SourceSearchResult, SourceStatus
from .common import (
    clean_text,
    extract_skills,
    fetch_json,
    format_salary_range,
    id_for,
    infer_category,
    infer_country,
    infer_work_mode,
    normalize_url,
    parse_posted_at,
)

JOBICY_URL = "https://jobicy.com/api/jobs"


def normalize_jobicy(item: dict[str, Any]) -> dict[str, Any] | None:
    title = clean_text(item.get("jobTitle") or item.get("title"))
    url = normalize_url(str(item.get("url") or item.get("jobUrl") or ""))
    if not title or not url:
        return None
    company = clean_text(item.get("companyName") or item.get("company"))
    description = clean_text(item.get("jobDescription") or item.get("description") or item.get("jobExcerpt"))[:12000]
    location = clean_text(item.get("jobGeo") or item.get("location"))
    tags_raw = item.get("jobIndustry")
    tags = [clean_text(tag) for tag in tags_raw if clean_text(tag)][:12] if isinstance(tags_raw, list) else []
    job_type_raw = item.get("jobType")
    job_type = ", ".join(clean_text(value) for value in job_type_raw if clean_text(value)) if isinstance(job_type_raw, list) else clean_text(job_type_raw)
    job_level_raw = item.get("jobLevel") or item.get("jobLevelSlugs")
    job_level = ", ".join(clean_text(v) for v in job_level_raw if clean_text(v)) if isinstance(job_level_raw, list) else clean_text(job_level_raw)
    work_mode = infer_work_mode(location, job_type, description)
    if work_mode == "unknown":
        work_mode = "remote"
    return {
        "external_id": id_for("jobicy", str(item.get("id") or item.get("jobId") or ""), title, company, url),
        "source": "jobicy",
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
        "salary_text": format_salary_range(
            item.get("annualSalaryMin") or item.get("salaryMin"),
            item.get("annualSalaryMax") or item.get("salaryMax"),
            item.get("salaryCurrency"),
        ),
        "posted_at": parse_posted_at(item.get("pubDate") or item.get("publishedAt")),
        "job_type": job_type,
        "category": infer_category(title, tags, job_type, job_level),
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
