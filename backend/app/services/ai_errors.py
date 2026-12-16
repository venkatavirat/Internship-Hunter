"""Safe error types for the AI engine.

Messages from these errors are returned to API clients, so they must never
contain credentials, raw provider bodies, or private user data.
"""


class AIServiceError(RuntimeError):
    """Safe, user-facing AI error."""


class AITransientError(AIServiceError):
    """Retryable provider failure (rate limit, timeout, malformed response)."""


class AIQuotaExceeded(AIServiceError):
    """Local free-tier safeguard or provider quota was reached."""


class AIFreePolicyError(AIServiceError):
    """A provider/model candidate violates the free-only allowlist."""
