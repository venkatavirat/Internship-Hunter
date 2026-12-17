"""Safely seed or verify the local development demo user without overwriting existing data.

Usage (from repo root or backend/):
    python backend/scripts/seed_demo.py

Set AUTH_DEMO_ENABLED=true in .env (and optionally AUTH_DEMO_EMAIL / AUTH_DEMO_PASSWORD).
Disabled automatically when APP_ENV=production.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import get_settings  # noqa: E402
from app.db import SessionLocal, init_db  # noqa: E402
from app.services.auth_service import ensure_demo_user, is_demo_login_enabled  # noqa: E402


def main() -> None:
    settings = get_settings()
    if getattr(settings, "app_env", "development").lower() == "production":
        raise SystemExit("Refusing to seed a demo account when APP_ENV=production.")
    if not is_demo_login_enabled(settings):
        raise SystemExit(
            "AUTH_DEMO_ENABLED is false. Set AUTH_DEMO_ENABLED=true in .env for local development."
        )
    init_db()
    with SessionLocal() as db:
        user, generated_pw = ensure_demo_user(db, settings)
    seed_path = Path(settings.auth_dev_seed_file).with_name("dev_demo_credentials.txt")
    print(f"Demo user ready: {user.email} (id={user.id})")
    if generated_pw:
        print(f"Generated dev demo password saved locally to: {seed_path}")
    elif settings.auth_demo_password:
        print("Configured AUTH_DEMO_PASSWORD from .env is active for this demo user.")
    elif seed_path.exists():
        print(f"Existing demo user preserved. Local credentials file: {seed_path}")
    else:
        print("Existing demo user preserved with its current password.")


if __name__ == "__main__":
    main()
