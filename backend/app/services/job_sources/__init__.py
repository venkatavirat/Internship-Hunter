from .arbeitnow import ArbeitnowSource
from .base import JobSearchParams, JobSource, SourceSearchResult, SourceStatus
from .jobicy import JobicySource
from .remotive import RemotiveSource

SOURCES: tuple[JobSource, ...] = (
    RemotiveSource(),
    ArbeitnowSource(),
    JobicySource(),
)

__all__ = [
    "JobSearchParams",
    "JobSource",
    "SOURCES",
    "SourceSearchResult",
    "SourceStatus",
]
