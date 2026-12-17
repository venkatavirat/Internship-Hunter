"""Encryption-at-rest helpers for OAuth tokens.

The encryption key comes from EMAIL_TOKEN_ENCRYPTION_KEY (a Fernet key). If it is
not set in local development, a generated key is stored in the gitignored data
directory so tokens are never written as plaintext. Production deployments should
set the environment variable explicitly.
"""

from __future__ import annotations

import logging
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken

from ..config import REPO_ROOT, get_settings

logger = logging.getLogger(__name__)
_LOCAL_KEY_PATH = REPO_ROOT / "data" / ".email_token_key"


def _load_key() -> bytes:
    settings = get_settings()
    configured = (getattr(settings, "email_token_encryption_key", "") or "").strip()
    if configured:
        return configured.encode("utf-8")
    if (getattr(settings, "app_env", "development") or "").lower() == "production":
        raise ValueError("EMAIL_TOKEN_ENCRYPTION_KEY is required to store OAuth tokens in production.")
    _LOCAL_KEY_PATH.parent.mkdir(parents=True, exist_ok=True)
    if _LOCAL_KEY_PATH.exists():
        raw = _LOCAL_KEY_PATH.read_text(encoding="utf-8").strip()
        if raw:
            return raw.encode("utf-8")
    key = Fernet.generate_key()
    _LOCAL_KEY_PATH.write_text(key.decode("utf-8"), encoding="utf-8")
    try:
        _LOCAL_KEY_PATH.chmod(0o600)
    except OSError:
        pass
    logger.warning("EMAIL_TOKEN_ENCRYPTION_KEY is not set; using a local dev key file.")
    return key


def _fernet() -> Fernet:
    try:
        return Fernet(_load_key())
    except Exception as exc:  # invalid key or unavailable crypto backend
        raise ValueError(
            "Email token encryption is not configured correctly. Set a valid Fernet key in EMAIL_TOKEN_ENCRYPTION_KEY."
        ) from exc


def encrypt_secret(value: str | None) -> str:
    if not value:
        return ""
    return _fernet().encrypt(value.encode("utf-8")).decode("utf-8")


def decrypt_secret(value: str | None) -> str:
    if not value:
        return ""
    try:
        return _fernet().decrypt(value.encode("utf-8")).decode("utf-8")
    except InvalidToken as exc:
        raise ValueError("Stored email token could not be decrypted. Reconnect the account.") from exc


def encryption_configured() -> bool:
    try:
        _fernet()
        return True
    except Exception:
        return False
