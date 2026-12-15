"""Create missing database tables using the configured production database.

This is an explicit, idempotent schema-initialization helper for managed
Postgres deployments. It never drops or alters existing tables.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.db import Base, engine  # noqa: E402
from app.models import db_models  # noqa: E402,F401


def main() -> None:
    Base.metadata.create_all(bind=engine)
    print("Database schema is ready")


if __name__ == "__main__":
    main()
