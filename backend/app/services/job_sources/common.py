from datetime import datetime, timezone
from html import unescape
import hashlib
import re
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import httpx

USER_AGENT = "InternshipHunter/2.0 (+https://github.com/venkatavirat/Internship-Hunter)"

COUNTRY_HINTS = {
    "india": "India",
    "united states": "United States",
    "usa": "United States",
    "us": "United States",
    "uk": "United Kingdom",
    "united kingdom": "United Kingdom",
    "canada": "Canada",
    "germany": "Germany",
    "australia": "Australia",
    "singapore": "Singapore",
    "ireland": "Ireland",
    "france": "France",
}


def clean_text(value: Any) -> str:
    if not value:
        return ""
    text = re.sub(r"<[^>]+>", " ", str(value))
    return re.sub(r"\s+", " ", unescape(text)).strip()


def normalize_url(value: str) -> str:
    if not value:
        return ""
    parts = urlsplit(value.strip())
    query = [
        (key, item)
        for key, item in parse_qsl(parts.query, keep_blank_values=True)
        if not key.lower().startswith("utm_")
        and key.lower() not in {"ref", "fbclid", "gclid"}
    ]
    return urlunsplit((parts.scheme.lower(), parts.netloc.lower(), parts.path.rstrip("/"), urlencode(query), ""))


def id_for(source: str, *parts: str) -> str:
    raw = "|".join((source, *parts))
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]


def infer_country(location: str) -> str:
    value = (location or "").lower()
    for hint, country in COUNTRY_HINTS.items():
        if re.search(rf"\b{re.escape(hint)}\b", value):
            return country
    if "," in (location or ""):
        tail = location.split(",")[-1].strip()
        if 2 <= len(tail) <= 40 and not any(char.isdigit() for char in tail):
            return tail
    return ""


def infer_work_mode(*parts: str) -> str:
    value = " ".join(part for part in parts if part).lower()
    if "hybrid" in value:
        return "hybrid"
    if any(term in value for term in ("remote", "work from home", "anywhere", "worldwide")):
        return "remote"
    if any(term in value for term in ("on-site", "onsite", "in office")):
        return "onsite"
    return "unknown"


def infer_category(title: str, tags: list[str], job_type: str) -> str:
    value = f"{title} {' '.join(tags)} {job_type}".lower()
    if "intern" in value:
        return "internship"
    if any(term in value for term in ("junior", "entry", "graduate", "early career")):
        return "entry_level"
    return "job"


def extract_skills(tags: list[str], description: str) -> list[str]:
    skills: list[str] = []
    seen: set[str] = set()
    for tag in tags:
        value = str(tag).strip()[:60]
        if value and value.casefold() not in seen:
            skills.append(value)
            seen.add(value.casefold())
    text = (description or "").lower()
    for token in ("python", "java", "javascript", "typescript", "react", "node", "sql", "aws", "docker", "git", "excel", "figma"):
        if re.search(rf"\b{re.escape(token)}\b", text) and token.casefold() not in seen:
            skills.append(token)
            seen.add(token.casefold())
    return skills[:15]


def parse_posted_at(value: Any) -> str:
    if value is None or value == "":
        return ""
    if isinstance(value, (int, float)):
        try:
            return datetime.fromtimestamp(value, tz=timezone.utc).isoformat()
        except (OverflowError, OSError, ValueError):
            return ""
    return str(value).strip()[:100]


def salary_text(*values: Any) -> str:
    for value in values:
        if value is None:
            continue
        if isinstance(value, (int, float)) and value > 0:
            return str(int(value)) if isinstance(value, float) and value.is_integer() else str(value)
        text = str(value).strip()
        if text and text.lower() not in {"0", "none", "null", "nan"}:
            return text[:120]
    return ""


def query_matches(query: str, haystack: str) -> bool:
    terms = [term for term in re.split(r"\s+", query.casefold().strip()) if term]
    normalized = haystack.casefold()
    return all(term in normalized for term in terms)


async def fetch_json(
    client: httpx.AsyncClient,
    source: str,
    url: str,
    params: dict[str, Any] | None = None,
) -> tuple[dict[str, Any] | None, str]:
    try:
        response = await client.get(url, params=params)
    except httpx.TimeoutException:
        return None, f"{source} timed out; saved listings are still available."
    except httpx.RequestError:
        return None, f"{source} could not be reached; saved listings are still available."

    if response.status_code == 429:
        retry_after = response.headers.get("Retry-After")
        retry_hint = f" Retry after {retry_after}." if retry_after else ""
        return None, f"{source} rate-limited this request.{retry_hint}"
    if not response.is_success:
        return None, f"{source} returned HTTP {response.status_code}; saved listings are still available."
    try:
        data = response.json()
    except ValueError:
        return None, f"{source} returned invalid JSON; saved listings are still available."
    if not isinstance(data, dict):
        return None, f"{source} returned an unexpected response; saved listings are still available."
    return data, ""


def empty_result(source: str, warning: str) -> tuple[list[dict[str, Any]], str]:
    return [], f"{source}: {warning}"
