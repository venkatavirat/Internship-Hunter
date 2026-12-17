import hashlib
import logging
import re
from datetime import datetime, timezone
from html import unescape
from typing import Any, Callable
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import httpx

logger = logging.getLogger(__name__)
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
    raw = (value or "").strip()
    if not raw:
        return ""
    try:
        parts = urlsplit(raw)
        query = [
            (key, item)
            for key, item in parse_qsl(parts.query, keep_blank_values=True)
            if not key.lower().startswith("utm_")
            and key.lower() not in {"ref", "fbclid", "gclid"}
        ]
        return urlunsplit((parts.scheme.lower(), parts.netloc.lower(), parts.path.rstrip("/"), urlencode(query), ""))
    except ValueError:
        return raw


def safe_normalize_items(
    items: list[Any],
    normalizer: Callable[[dict[str, Any]], dict[str, Any] | None],
    source_name: str,
) -> list[dict[str, Any]]:
    """Normalize valid source items while isolating individual malformed entries."""
    normalized: list[dict[str, Any]] = []
    skipped = 0
    for item in items:
        if not isinstance(item, dict):
            skipped += 1
            continue
        try:
            job = normalizer(item)
        except Exception as exc:
            skipped += 1
            logger.warning("Skipping malformed %s job item (%s)", source_name, type(exc).__name__)
            continue
        if job is not None:
            normalized.append(job)
    if skipped:
        logger.debug("%s skipped %d malformed/empty item(s)", source_name, skipped)
    return normalized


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


def infer_work_mode(location: str = "", job_type: str = "", description: str = "") -> str:
    primary = f"{location or ''} {job_type or ''}".lower()
    if "hybrid" in primary:
        return "hybrid"
    if any(term in primary for term in ("remote", "work from home", "anywhere", "worldwide")):
        return "remote"
    if any(term in primary for term in ("on-site", "onsite", "in office", "in-person")):
        return "onsite"

    desc = (description or "").lower()
    if re.search(r"\bhybrid\s+(?:work|role|model|schedule|position|environment|office|setup)\b", desc):
        return "hybrid"
    if any(term in desc for term in ("fully remote", "100% remote", "work from home", "remote position", "remote role", "remote")):
        return "remote"
    if any(term in desc for term in ("on-site", "onsite", "in-office", "in person")):
        return "onsite"
    return "unknown"


def infer_category(title: str, tags: list[str], job_type: str, job_level: str = "") -> str:
    value = f"{title} {' '.join(tags)} {job_type} {job_level}".lower()
    if any(term in value for term in ("intern", "co-op", "coop", "apprentice", "trainee")):
        return "internship"
    if any(term in value for term in ("junior", "entry", "graduate", "new grad", "early career", "fresher")):
        return "entry_level"
    return "job"


_SKILL_PATTERNS: tuple[str, ...] = (
    "python", "java", "javascript", "typescript", "react", "next.js", "node", "node.js",
    "fastapi", "django", "flask", "spring", "sql", "postgresql", "postgres", "mysql",
    "mongodb", "redis", "graphql", "aws", "gcp", "azure", "docker", "kubernetes",
    "git", "linux", "c++", "c#", "go", "rust", "pandas", "numpy", "scikit-learn",
    "pytorch", "tensorflow", "machine learning", "data analysis", "excel", "tableau",
    "power bi", "figma", "ci/cd", "terraform",
)


def extract_skills(tags: list[str], description: str) -> list[str]:
    skills: list[str] = []
    seen: set[str] = set()
    for tag in tags:
        value = str(tag).strip()[:60]
        if value and value.casefold() not in seen:
            skills.append(value)
            seen.add(value.casefold())
    text = (description or "").lower()
    for token in _SKILL_PATTERNS:
        pattern = (
            rf"(?<![a-z0-9]){re.escape(token)}(?![a-z0-9])"
            if len(token) <= 3 or any(ch in token for ch in "+#./")
            else rf"\b{re.escape(token)}\b"
        )
        if re.search(pattern, text) and token.casefold() not in seen:
            skills.append(token)
            seen.add(token.casefold())
    return skills[:20]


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
        if value is None or isinstance(value, bool):
            continue
        if isinstance(value, (int, float)) and value > 0:
            return str(int(value)) if isinstance(value, float) and value.is_integer() else str(value)
        text = str(value).strip()
        if text and text.lower() not in {"0", "none", "null", "nan"}:
            return text[:120]
    return ""


def format_salary_range(min_val: Any = None, max_val: Any = None, currency: Any = None) -> str:
    def _num(val: Any) -> str:
        if val is None or val == "" or isinstance(val, bool):
            return ""
        if isinstance(val, (int, float)):
            if val <= 0:
                return ""
            return f"{int(val):,}" if float(val).is_integer() else f"{val:,}"
        text = str(val).strip()
        if not text or text.lower() in {"0", "none", "null", "nan"}:
            return ""
        return text

    lo = _num(min_val)
    hi = _num(max_val)
    cur = str(currency or "").strip().upper()
    if cur in {"NONE", "NULL", "NAN"}:
        cur = ""
    if lo and hi and lo != hi:
        out = f"{lo} - {hi}"
    elif lo or hi:
        out = lo or hi
    else:
        return ""
    return f"{out} {cur}".strip()[:120]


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
