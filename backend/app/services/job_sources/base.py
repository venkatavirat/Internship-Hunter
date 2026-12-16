from dataclasses import dataclass, field
from typing import Any, Protocol

import httpx


@dataclass(frozen=True)
class JobSearchParams:
    query: str = ""
    location: str = ""
    country: str = ""
    limit: int = 20


@dataclass
class SourceStatus:
    source: str
    status: str
    result_count: int = 0
    checked_at: str = ""
    warning: str = ""


@dataclass
class SourceSearchResult:
    jobs: list[dict[str, Any]] = field(default_factory=list)
    status: SourceStatus | None = None


class JobSource(Protocol):
    name: str
    refresh_after_seconds: int

    async def search(self, client: httpx.AsyncClient, params: JobSearchParams) -> SourceSearchResult: ...
