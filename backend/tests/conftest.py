"""Shared pytest setup.

Rate-limit tests must be deterministic and must not touch an external Redis
instance. Removing AUTH_REDIS_URL forces the in-process fallback for the test
run; the Redis path is verified separately.
"""

import os

os.environ.pop("AUTH_REDIS_URL", None)
