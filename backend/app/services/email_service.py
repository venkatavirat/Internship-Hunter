"""Read-only Gmail and Outlook OAuth email integration and application sync.

Security notes:
- OAuth tokens are encrypted at rest with Fernet (token_crypto.py).
- Only read-only mail scopes are requested.
- Email content is untrusted data: deterministic parsing only, no AI calls.
- Logs and API errors never include tokens or full email bodies.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import html
import json
import logging
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlencode

import httpx
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models.db_models import (
    Application,
    ApplicationEvent,
    AutomationSettings,
    EmailAccount,
    EmailMessage,
    EmailOAuthState,
    EmailSyncRun,
    User,
    utcnow,
)
from .application_service import (
    add_application_event,
    parse_iso_datetime,
    should_advance_status,
)
from .email_classifier import classify_email
from .job_sources.common import normalize_url
from .token_crypto import decrypt_secret, encrypt_secret, encryption_configured

logger = logging.getLogger(__name__)

GMAIL_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/gmail.readonly"]
OUTLOOK_SCOPES = ["offline_access", "User.Read", "Mail.Read"]
GMAIL_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GMAIL_TOKEN_URL = "https://oauth2.googleapis.com/token"
GMAIL_REVOKE_URL = "https://oauth2.googleapis.com/revoke"
GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me"
OUTLOOK_AUTH_URL = "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize"
OUTLOOK_TOKEN_URL = "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token"
GRAPH_API = "https://graph.microsoft.com/v1.0"

FREQUENCY_INTERVALS_SECONDS: dict[str, int | None] = {
    "manual": None,
    "every_6h": 6 * 3600,
    "every_12h": 12 * 3600,
    "daily": 24 * 3600,
    "weekly": 7 * 24 * 3600,
}

_SYNC_LOCKS: dict[int, asyncio.Lock] = {}


class EmailIntegrationError(Exception):
    """Safe error shown to users; never contains tokens or raw provider bodies."""


class EmailConfigError(EmailIntegrationError):
    pass


class EmailAuthError(EmailIntegrationError):
    pass


class EmailRateLimitError(EmailIntegrationError):
    def __init__(self, message: str = "Provider rate limit reached. Try again later.", retry_after: int | None = None):
        super().__init__(message)
        self.retry_after = retry_after


class EmailTransientError(EmailIntegrationError):
    pass


class EmailProviderError(EmailIntegrationError):
    def __init__(self, message: str, status_code: int | None = None):
        super().__init__(message)
        self.status_code = status_code


def _as_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def _json_safe(data: Any) -> str:
    try:
        return json.dumps(data, ensure_ascii=False, default=str)
    except Exception:
        return "{}"


def _load_json(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def _strip_html(value: str) -> str:
    text = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", value or "")
    text = re.sub(r"(?i)<br\s*/?>|</p>|</div>|</li>", "\n", text)
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(text)
    text = text.replace("\xa0", " ")
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in text.splitlines()]
    return "\n".join(line for line in lines if line)[:30000]


def _clean_header(value: Any, max_len: int = 500) -> str:
    return re.sub(r"[\r\n\t]+", " ", str(value or "")).strip()[:max_len]


def provider_configured(provider: str, settings=None) -> bool:
    settings = settings or get_settings()
    if provider == "gmail":
        return bool((getattr(settings, "gmail_client_id", "") or "").strip() and (getattr(settings, "gmail_client_secret", "") or "").strip())
    if provider == "outlook":
        return bool((getattr(settings, "outlook_client_id", "") or "").strip() and (getattr(settings, "outlook_client_secret", "") or "").strip())
    return False


def provider_info(settings=None) -> list[dict]:
    settings = settings or get_settings()
    encryption_ready = encryption_configured()
    return [
        {
            "provider": "gmail",
            "label": "Gmail",
            "configured": provider_configured("gmail", settings),
            "encryption_ready": encryption_ready,
            "scopes": GMAIL_SCOPES,
            "permissions_explanation": "Read-only access to your Gmail messages so Internship Hunter can find application confirmations, assessments, interviews, and offers. It cannot send, delete, or modify email.",
            "read_only": True,
            "setup_hint": "Set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET on the backend and add the callback URI in Google Cloud OAuth credentials.",
        },
        {
            "provider": "outlook",
            "label": "Outlook / Microsoft 365",
            "configured": provider_configured("outlook", settings),
            "encryption_ready": encryption_ready,
            "scopes": OUTLOOK_SCOPES,
            "permissions_explanation": "Read-only access to your Outlook mailbox (Mail.Read) and basic profile email. It cannot send, delete, or modify email.",
            "read_only": True,
            "setup_hint": "Set OUTLOOK_CLIENT_ID and OUTLOOK_CLIENT_SECRET on the backend and add the callback URI in Microsoft Entra app registration.",
        },
    ]


def _redirect_base(request=None, settings=None) -> str:
    settings = settings or get_settings()
    configured = (getattr(settings, "oauth_redirect_base", "") or "").strip().rstrip("/")
    if configured:
        return configured
    if request is not None:
        return str(request.base_url).rstrip("/")
    return "http://127.0.0.1:8000"


def build_redirect_uri(provider: str, request=None, settings=None) -> str:
    return f"{_redirect_base(request, settings)}/api/emails/oauth/{provider}/callback"


def frontend_redirect_url(settings=None, *, connected: bool, message: str = "") -> str:
    settings = settings or get_settings()
    origins = [o.strip() for o in (getattr(settings, "frontend_origins", "") or "").split(",") if o.strip()]
    legacy = (getattr(settings, "frontend_origin", "") or "").strip()
    base = (origins[0] if origins else legacy or "http://localhost:5173").rstrip("/")
    params = {"tab": "emails"}
    if connected:
        params["email_connected"] = "1"
    else:
        params["email_error"] = (message or "Could not connect the email account.")[:200]
    return f"{base}/app?{urlencode(params)}"


def _require_provider(provider: str) -> str:
    normalized = (provider or "").strip().lower()
    if normalized not in {"gmail", "outlook"}:
        raise EmailConfigError("Unsupported email provider.")
    return normalized


def _hash_state(state: str) -> str:
    return hashlib.sha256(state.encode("utf-8")).hexdigest()


def create_connect_url(db: Session, user: User, provider: str, request=None) -> dict:
    provider = _require_provider(provider)
    settings = get_settings()
    if not provider_configured(provider, settings):
        raise EmailConfigError(f"{provider.title()} OAuth is not configured on this server. Add backend client credentials first.")
    if not encryption_configured():
        raise EmailConfigError("Token encryption is not configured on this server. Set EMAIL_TOKEN_ENCRYPTION_KEY first.")
    redirect_uri = build_redirect_uri(provider, request, settings)
    state = secrets.token_urlsafe(32)
    now = utcnow()
    # Clean up this user's expired/used states without touching other users.
    db.query(EmailOAuthState).filter(
        EmailOAuthState.user_id == user.id,
        EmailOAuthState.expires_at < now - timedelta(hours=1),
    ).delete(synchronize_session=False)
    db.add(
        EmailOAuthState(
            state_hash=_hash_state(state),
            user_id=user.id,
            provider=provider,
            redirect_uri=redirect_uri,
            created_at=now,
            expires_at=now + timedelta(minutes=10),
        )
    )
    db.commit()
    if provider == "gmail":
        params = {
            "client_id": settings.gmail_client_id.strip(),
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": " ".join(GMAIL_SCOPES),
            "access_type": "offline",
            "prompt": "consent",
            "include_granted_scopes": "true",
            "state": state,
        }
        auth_url = f"{GMAIL_AUTH_URL}?{urlencode(params)}"
        explanation = "Read-only access to Gmail. Internship Hunter cannot send, delete, or modify email."
        scopes = GMAIL_SCOPES
    else:
        tenant = re.sub(r"[^A-Za-z0-9.\-]", "", (getattr(settings, "outlook_tenant", "common") or "common")) or "common"
        params = {
            "client_id": settings.outlook_client_id.strip(),
            "response_type": "code",
            "redirect_uri": redirect_uri,
            "response_mode": "query",
            "scope": " ".join(OUTLOOK_SCOPES),
            "state": state,
        }
        auth_url = f"{OUTLOOK_AUTH_URL.format(tenant=tenant)}?{urlencode(params)}"
        explanation = "Read-only access to Outlook mail (Mail.Read). Internship Hunter cannot send, delete, or modify email."
        scopes = OUTLOOK_SCOPES
    return {
        "provider": provider,
        "authorization_url": auth_url,
        "state": state,
        "redirect_uri": redirect_uri,
        "scopes": scopes,
        "permissions_explanation": explanation,
    }


def _token_expiry(expires_in: Any) -> datetime | None:
    try:
        seconds = int(expires_in)
    except (TypeError, ValueError):
        return None
    if seconds <= 0:
        return None
    return utcnow() + timedelta(seconds=max(seconds - 60, 0))


async def exchange_code_for_tokens(provider: str, code: str, redirect_uri: str) -> dict:
    provider = _require_provider(provider)
    settings = get_settings()
    if provider == "gmail":
        url = GMAIL_TOKEN_URL
        data = {
            "client_id": settings.gmail_client_id.strip(),
            "client_secret": settings.gmail_client_secret.strip(),
            "code": code,
            "grant_type": "authorization_code",
            "redirect_uri": redirect_uri,
        }
    else:
        tenant = re.sub(r"[^A-Za-z0-9.\-]", "", (getattr(settings, "outlook_tenant", "common") or "common")) or "common"
        url = OUTLOOK_TOKEN_URL.format(tenant=tenant)
        data = {
            "client_id": settings.outlook_client_id.strip(),
            "client_secret": settings.outlook_client_secret.strip(),
            "code": code,
            "grant_type": "authorization_code",
            "redirect_uri": redirect_uri,
            "scope": " ".join(OUTLOOK_SCOPES),
        }
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            response = await client.post(url, data=data, headers={"Accept": "application/json"})
    except httpx.TimeoutException as exc:
        raise EmailTransientError("Email provider timed out while completing sign-in.") from exc
    except httpx.RequestError as exc:
        raise EmailTransientError("Could not reach the email provider while completing sign-in.") from exc
    if not response.is_success:
        raise EmailAuthError(f"{provider.title()} rejected the sign-in request (HTTP {response.status_code}). Try again.")
    try:
        payload = response.json()
    except ValueError as exc:
        raise EmailProviderError("Email provider returned an invalid token response.") from exc
    if not isinstance(payload, dict) or not payload.get("access_token"):
        raise EmailAuthError("Email provider did not return an access token.")
    return payload


async def fetch_account_email(provider: str, access_token: str) -> str:
    provider = _require_provider(provider)
    headers = {"Authorization": f"Bearer {access_token}", "Accept": "application/json"}
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            if provider == "gmail":
                response = await client.get(f"{GMAIL_API}/profile", headers=headers)
            else:
                response = await client.get(f"{GRAPH_API}/me?$select=mail,userPrincipalName", headers=headers)
    except httpx.TimeoutException as exc:
        raise EmailTransientError("Email provider timed out while reading the account profile.") from exc
    except httpx.RequestError as exc:
        raise EmailTransientError("Could not reach the email provider while reading the account profile.") from exc
    if response.status_code == 401:
        raise EmailAuthError("Email provider rejected the access token.")
    if not response.is_success:
        raise EmailProviderError(f"Could not read the email account profile (HTTP {response.status_code}).", response.status_code)
    try:
        data = response.json()
    except ValueError as exc:
        raise EmailProviderError("Email provider returned an invalid profile response.") from exc
    email = str(data.get("emailAddress") or data.get("mail") or data.get("userPrincipalName") or "").strip().lower()
    if not email or "@" not in email:
        raise EmailProviderError("Email provider did not return an account email address.")
    return email[:320]


async def complete_oauth_callback(db: Session, provider: str, state: str, code: str, error: str = "") -> EmailAccount:
    provider = _require_provider(provider)
    if error:
        raise EmailAuthError("Email sign-in was cancelled or denied.")
    if not state or not code:
        raise EmailAuthError("Missing OAuth state or authorization code.")
    now = utcnow()
    row = db.query(EmailOAuthState).filter(EmailOAuthState.state_hash == _hash_state(state)).first()
    if not row or row.provider != provider or row.used_at is not None:
        raise EmailAuthError("OAuth state is invalid or was already used.")
    if _as_utc(row.expires_at) < now:
        raise EmailAuthError("OAuth sign-in expired. Start the connection again.")
    row.used_at = now
    db.add(row)
    db.commit()

    token_payload = await exchange_code_for_tokens(provider, code, row.redirect_uri)
    access_token = str(token_payload.get("access_token") or "")
    refresh_token = str(token_payload.get("refresh_token") or "")
    email_address = await fetch_account_email(provider, access_token)
    scopes = str(token_payload.get("scope") or (" ".join(GMAIL_SCOPES if provider == "gmail" else OUTLOOK_SCOPES)))[:1000]

    account = (
        db.query(EmailAccount)
        .filter(
            EmailAccount.user_id == row.user_id,
            EmailAccount.provider == provider,
            EmailAccount.email_address == email_address,
        )
        .first()
    )
    if not account:
        account = EmailAccount(
            user_id=row.user_id,
            provider=provider,
            email_address=email_address,
            encrypted_access_token="",
            encrypted_refresh_token="",
            status="connected",
        )
    account.encrypted_access_token = encrypt_secret(access_token)
    if refresh_token:
        account.encrypted_refresh_token = encrypt_secret(refresh_token)
    account.token_expires_at = _token_expiry(token_payload.get("expires_in"))
    account.scopes = scopes
    account.status = "connected"
    account.last_error = ""
    account.connected_at = now if not account.id else account.connected_at
    account.sync_cursor = ""
    account.sync_cursor_type = ""
    db.add(account)
    db.commit()
    db.refresh(account)
    return account


def serialize_account(account: EmailAccount) -> dict:
    return {
        "id": account.id,
        "provider": account.provider,
        "email_address": account.email_address,
        "status": account.status,
        "scopes": account.scopes or "",
        "connected_at": account.connected_at,
        "last_sync_at": account.last_sync_at,
        "last_attempt_at": account.last_attempt_at,
        "last_error": account.last_error or "",
        "token_expires_at": account.token_expires_at,
        "sync_cursor_present": bool(account.sync_cursor),
    }


def serialize_message(message: EmailMessage) -> dict:
    return {
        "id": message.id,
        "account_id": message.account_id,
        "provider": message.provider or "",
        "sender": message.sender or "",
        "sender_name": message.sender_name or "",
        "subject": message.subject or "",
        "received_at": message.received_at,
        "snippet": (message.snippet or "")[:500],
        "platform": message.platform or "",
        "classification": message.classification or "unrelated",
        "confidence": message.confidence or 0.0,
        "confidence_band": message.confidence_band or "low",
        "status": message.status or "ignored",
        "reason": message.reason or "",
        "extracted": _load_json(message.extracted_json),
        "application_id": message.application_id,
        "duplicate_of_id": message.duplicate_of_id,
        "created_at": message.created_at,
        "updated_at": message.updated_at,
    }


def serialize_sync_run(run: EmailSyncRun) -> dict:
    return {
        "id": run.id,
        "account_id": run.account_id,
        "kind": run.kind,
        "status": run.status,
        "fetched": run.fetched,
        "processed": run.processed,
        "created_apps": run.created_apps,
        "updated_apps": run.updated_apps,
        "review_items": run.review_items,
        "duplicates": run.duplicates,
        "ignored": run.ignored,
        "failed": run.failed,
        "message": run.message or "",
        "created_at": run.created_at,
        "finished_at": run.finished_at,
    }


def serialize_sync_result(run: EmailSyncRun, account: EmailAccount | None = None, *, db: Session | None = None) -> dict:
    review_count = 0
    if db is not None:
        review_count = (
            db.query(EmailMessage)
            .filter(EmailMessage.user_id == run.user_id, EmailMessage.status == "needs_review")
            .count()
        )
    return {
        "run": serialize_sync_run(run),
        "account": serialize_account(account) if account else None,
        "needs_review_count": review_count,
    }


async def refresh_access_token(db: Session, account: EmailAccount, force: bool = False) -> str:
    if account.status == "disconnected":
        raise EmailAuthError("This email account is disconnected. Reconnect it to resume synchronization.")
    expires = _as_utc(account.token_expires_at)
    if not force and account.encrypted_access_token and (expires is None or expires > utcnow() + timedelta(seconds=60)):
        return decrypt_secret(account.encrypted_access_token)

    refresh_token = decrypt_secret(account.encrypted_refresh_token) if account.encrypted_refresh_token else ""
    if not refresh_token:
        account.status = "error"
        account.last_error = "Authorization expired and no refresh token is available. Reconnect the account."
        db.add(account)
        db.commit()
        raise EmailAuthError(account.last_error)
    settings = get_settings()
    if account.provider == "gmail":
        url = GMAIL_TOKEN_URL
        data = {
            "client_id": settings.gmail_client_id.strip(),
            "client_secret": settings.gmail_client_secret.strip(),
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
        }
    else:
        tenant = re.sub(r"[^A-Za-z0-9.\-]", "", (getattr(settings, "outlook_tenant", "common") or "common")) or "common"
        url = OUTLOOK_TOKEN_URL.format(tenant=tenant)
        data = {
            "client_id": settings.outlook_client_id.strip(),
            "client_secret": settings.outlook_client_secret.strip(),
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
            "scope": " ".join(OUTLOOK_SCOPES),
        }
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            response = await client.post(url, data=data, headers={"Accept": "application/json"})
    except httpx.TimeoutException as exc:
        raise EmailTransientError("Email provider timed out while refreshing authorization.") from exc
    except httpx.RequestError as exc:
        raise EmailTransientError("Could not reach the email provider while refreshing authorization.") from exc
    if response.status_code in {400, 401}:
        account.status = "error"
        account.last_error = "Email authorization expired or was revoked. Reconnect the account."
        db.add(account)
        db.commit()
        raise EmailAuthError(account.last_error)
    if response.status_code == 429:
        retry_after = None
        try:
            retry_after = int(response.headers.get("Retry-After", ""))
        except ValueError:
            pass
        raise EmailRateLimitError("Email provider rate-limited token refresh. Try again later.", retry_after)
    if not response.is_success:
        raise EmailProviderError(f"Email token refresh failed (HTTP {response.status_code}).")
    try:
        token_payload = response.json()
    except ValueError as exc:
        raise EmailProviderError("Email provider returned an invalid token refresh response.") from exc
    access_token = str(token_payload.get("access_token") or "")
    if not access_token:
        raise EmailAuthError("Email provider did not return a refreshed access token.")
    account.encrypted_access_token = encrypt_secret(access_token)
    if token_payload.get("refresh_token"):
        account.encrypted_refresh_token = encrypt_secret(str(token_payload["refresh_token"]))
    account.token_expires_at = _token_expiry(token_payload.get("expires_in"))
    account.status = "connected"
    account.last_error = ""
    db.add(account)
    db.commit()
    return access_token


async def disconnect_account(db: Session, account: EmailAccount) -> EmailAccount:
    """Revoke provider access when possible and remove stored tokens; preserve data."""
    token = ""
    try:
        if account.encrypted_refresh_token:
            token = decrypt_secret(account.encrypted_refresh_token)
        elif account.encrypted_access_token:
            token = decrypt_secret(account.encrypted_access_token)
    except Exception:
        token = ""
    if token and account.provider == "gmail":
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                await client.post(GMAIL_REVOKE_URL, data={"token": token}, headers={"Content-Type": "application/x-www-form-urlencoded"})
        except Exception:
            logger.info("Gmail revocation request failed; tokens will still be removed locally.")
    account.status = "disconnected"
    account.encrypted_access_token = ""
    account.encrypted_refresh_token = ""
    account.token_expires_at = None
    account.sync_cursor = ""
    account.sync_cursor_type = ""
    account.last_error = ""
    db.add(account)
    db.commit()
    db.refresh(account)
    return account


def _decode_gmail_part(part: dict) -> str:
    body = part.get("body") if isinstance(part, dict) else None
    data = body.get("data") if isinstance(body, dict) else None
    if not data:
        return ""
    try:
        padded = data + "=" * (-len(data) % 4)
        return base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8", errors="replace")
    except Exception:
        return ""


def _extract_gmail_body(payload: dict) -> str:
    if not isinstance(payload, dict):
        return ""
    mime = str(payload.get("mimeType") or "").lower()
    if mime == "text/plain":
        return _decode_gmail_part(payload)
    if mime == "text/html":
        return _strip_html(_decode_gmail_part(payload))
    parts = payload.get("parts")
    if isinstance(parts, list):
        plain = []
        html_parts = []
        for part in parts:
            text = _extract_gmail_body(part)
            if text:
                if str(part.get("mimeType") or "").lower() == "text/html":
                    html_parts.append(text)
                else:
                    plain.append(text)
        if plain:
            return "\n".join(plain)
        if html_parts:
            return "\n".join(html_parts)
    data = _decode_gmail_part(payload)
    if mime == "text/html":
        return _strip_html(data)
    return data


async def _gmail_get(client: httpx.AsyncClient, url: str, token: str, params: dict | None = None) -> dict:
    try:
        response = await client.get(url, headers={"Authorization": f"Bearer {token}", "Accept": "application/json"}, params=params)
    except httpx.TimeoutException as exc:
        raise EmailTransientError("Gmail timed out. Try again later.") from exc
    except httpx.RequestError as exc:
        raise EmailTransientError("Could not reach Gmail. Try again later.") from exc
    if response.status_code == 401:
        raise EmailAuthError("Gmail authorization expired. Reconnect the account.")
    if response.status_code == 429:
        retry_after = None
        try:
            retry_after = int(response.headers.get("Retry-After", ""))
        except ValueError:
            pass
        raise EmailRateLimitError("Gmail rate limit reached. Try again later.", retry_after)
    if response.status_code == 404:
        raise EmailProviderError("Gmail resource was not found.", 404)
    if not response.is_success:
        raise EmailProviderError(f"Gmail returned HTTP {response.status_code}.", response.status_code)
    try:
        data = response.json()
    except ValueError as exc:
        raise EmailProviderError("Gmail returned an invalid response.") from exc
    if not isinstance(data, dict):
        raise EmailProviderError("Gmail returned an unexpected response.")
    return data


async def _gmail_message_payload(client: httpx.AsyncClient, token: str, message_id: str) -> dict | None:
    data = await _gmail_get(client, f"{GMAIL_API}/messages/{message_id}", token, params={"format": "full"})
    payload = data.get("payload") if isinstance(data.get("payload"), dict) else {}
    headers = {}
    for header in payload.get("headers", []) if isinstance(payload.get("headers"), list) else []:
        name = str(header.get("name") or "").lower()
        if name in {"from", "subject", "message-id", "date"}:
            headers[name] = str(header.get("value") or "")
    raw_from = _clean_header(headers.get("from", ""), 500)
    sender_name, sender = "", raw_from
    match = re.match(r"\s*(.*?)\s*<([^>]+)>", raw_from)
    if match:
        sender_name, sender = match.group(1).strip().strip('"'), match.group(2).strip()
    body_text = _extract_gmail_body(payload)[:30000]
    received_at = None
    try:
        if data.get("internalDate"):
            received_at = datetime.fromtimestamp(int(data["internalDate"]) / 1000.0, tz=timezone.utc)
    except (TypeError, ValueError, OSError):
        received_at = parse_iso_datetime(headers.get("date"))
    if not body_text:
        body_text = str(data.get("snippet") or "")[:30000]
    return {
        "provider_message_id": str(data.get("id") or message_id)[:300],
        "internet_message_id": _clean_header(headers.get("message-id", ""), 500),
        "thread_id": str(data.get("threadId") or "")[:300],
        "sender": sender[:500],
        "sender_name": sender_name[:300],
        "subject": _clean_header(headers.get("subject", ""), 500),
        "received_at": received_at,
        "body_text": body_text,
        "snippet": _clean_header(data.get("snippet") or body_text[:300], 500),
    }


async def fetch_gmail_messages(account: EmailAccount, access_token: str, max_messages: int = 50, client: httpx.AsyncClient | None = None) -> tuple[list[dict], str, str]:
    own_client = client is None
    http = client or httpx.AsyncClient(timeout=20.0)
    try:
        profile = await _gmail_get(http, f"{GMAIL_API}/profile", access_token)
        latest_history = str(profile.get("historyId") or "")
        ids: list[str] = []
        cursor = latest_history
        cursor_type = "gmail_history"
        used_history = False
        if account.sync_cursor and account.sync_cursor_type == "gmail_history":
            try:
                history = await _gmail_get(
                    http,
                    f"{GMAIL_API}/history",
                    access_token,
                    params={"startHistoryId": account.sync_cursor, "historyTypes": "messageAdded", "maxResults": 100},
                )
                for entry in history.get("history", []) if isinstance(history.get("history"), list) else []:
                    for added in entry.get("messagesAdded", []) if isinstance(entry.get("messagesAdded"), list) else []:
                        message_id = str((added.get("message") or {}).get("id") or "")
                        if message_id and message_id not in ids:
                            ids.append(message_id)
                cursor = str(history.get("historyId") or latest_history)
                used_history = True
            except EmailProviderError as exc:
                if exc.status_code != 404:
                    raise
        if not used_history:
            listing = await _gmail_get(
                http,
                f"{GMAIL_API}/messages",
                access_token,
                params={"maxResults": max(1, min(max_messages, 100)), "q": "newer_than:30d"},
            )
            ids = [str(item.get("id")) for item in listing.get("messages", []) if isinstance(item, dict) and item.get("id")]
            cursor = latest_history
        payloads: list[dict] = []
        for message_id in ids[:max_messages]:
            try:
                payload = await _gmail_message_payload(http, access_token, message_id)
            except EmailProviderError as exc:
                if exc.status_code == 404:
                    continue
                raise
            if payload:
                payloads.append(payload)
        return payloads, cursor_type, cursor
    finally:
        if own_client:
            await http.aclose()


def _parse_outlook_message(item: dict) -> dict:
    sender_obj = ((item.get("from") or {}).get("emailAddress") or {}) if isinstance(item.get("from"), dict) else {}
    sender_name = _clean_header(sender_obj.get("name", ""), 300)
    sender = _clean_header(sender_obj.get("address", ""), 500)
    content = ""
    body = item.get("body")
    if isinstance(body, dict):
        raw_content = str(body.get("content") or "")
        content = _strip_html(raw_content) if str(body.get("contentType") or "").lower() == "html" else raw_content[:30000]
    if not content:
        content = _strip_html(str(item.get("bodyPreview") or ""))[:30000]
    return {
        "provider_message_id": str(item.get("id") or "")[:300],
        "internet_message_id": _clean_header(item.get("internetMessageId", ""), 500),
        "thread_id": str(item.get("conversationId") or "")[:300],
        "sender": sender,
        "sender_name": sender_name,
        "subject": _clean_header(item.get("subject", ""), 500),
        "received_at": parse_iso_datetime(item.get("receivedDateTime")),
        "body_text": content[:30000],
        "snippet": _clean_header(item.get("bodyPreview") or content[:300], 500),
    }


async def _graph_get(client: httpx.AsyncClient, url: str, token: str) -> dict:
    try:
        response = await client.get(
            url,
            headers={"Authorization": f"Bearer {token}", "Accept": "application/json", "Prefer": 'outlook.body-content-type="text"'},
        )
    except httpx.TimeoutException as exc:
        raise EmailTransientError("Outlook timed out. Try again later.") from exc
    except httpx.RequestError as exc:
        raise EmailTransientError("Could not reach Outlook. Try again later.") from exc
    if response.status_code == 401:
        raise EmailAuthError("Outlook authorization expired. Reconnect the account.")
    if response.status_code == 429:
        retry_after = None
        try:
            retry_after = int(response.headers.get("Retry-After", ""))
        except ValueError:
            pass
        raise EmailRateLimitError("Outlook rate limit reached. Try again later.", retry_after)
    if not response.is_success:
        raise EmailProviderError(f"Outlook returned HTTP {response.status_code}.", response.status_code)
    try:
        data = response.json()
    except ValueError as exc:
        raise EmailProviderError("Outlook returned an invalid response.") from exc
    if not isinstance(data, dict):
        raise EmailProviderError("Outlook returned an unexpected response.")
    return data


async def fetch_outlook_messages(account: EmailAccount, access_token: str, max_messages: int = 50, client: httpx.AsyncClient | None = None) -> tuple[list[dict], str, str]:
    own_client = client is None
    http = client or httpx.AsyncClient(timeout=20.0)
    try:
        select = "id,internetMessageId,conversationId,from,subject,receivedDateTime,bodyPreview,body,webLink"
        base = f"{GRAPH_API}/me/mailFolders/inbox/messages/delta?$select={select}&$top={max(1, min(max_messages, 100))}"
        url = account.sync_cursor if account.sync_cursor and account.sync_cursor_type in {"outlook_delta", "outlook_next"} else base
        payloads: list[dict] = []
        next_cursor = account.sync_cursor if account.sync_cursor_type == "outlook_next" else ""
        cursor_type = account.sync_cursor_type or "outlook_delta"
        pages = 0
        while url and len(payloads) < max_messages and pages < 5:
            pages += 1
            data = await _graph_get(http, url, access_token)
            for item in data.get("value", []) if isinstance(data.get("value"), list) else []:
                if isinstance(item, dict) and item.get("id"):
                    payload = _parse_outlook_message(item)
                    if payload["provider_message_id"] and len(payloads) < max_messages:
                        payloads.append(payload)
            next_link = str(data.get("@odata.nextLink") or "")
            delta_link = str(data.get("@odata.deltaLink") or "")
            if next_link and len(payloads) < max_messages:
                url = next_link
                next_cursor, cursor_type = next_link, "outlook_next"
            elif next_link:
                # More pages remain; resume here on the next sync.
                next_cursor, cursor_type = next_link, "outlook_next"
                url = ""
            elif delta_link:
                next_cursor, cursor_type = delta_link, "outlook_delta"
                url = ""
            else:
                url = ""
        return payloads, cursor_type, next_cursor
    finally:
        if own_client:
            await http.aclose()


async def fetch_messages_for_account(account: EmailAccount, access_token: str, max_messages: int | None = None) -> tuple[list[dict], str, str]:
    settings = get_settings()
    limit = max_messages or max(1, min(int(getattr(settings, "email_sync_max_messages", 50) or 50), 100))
    if account.provider == "gmail":
        return await fetch_gmail_messages(account, access_token, limit)
    if account.provider == "outlook":
        return await fetch_outlook_messages(account, access_token, limit)
    raise EmailConfigError("Unsupported email provider.")


async def _fetch_with_retries(account: EmailAccount, access_token: str, max_messages: int | None = None) -> tuple[list[dict], str, str]:
    last_error: Exception | None = None
    for attempt in range(3):
        try:
            return await fetch_messages_for_account(account, access_token, max_messages)
        except EmailRateLimitError as exc:
            last_error = exc
            if attempt == 2:
                break
            if exc.retry_after is not None and exc.retry_after > 5:
                break
            await asyncio.sleep(min(exc.retry_after or 0.3, 1.0))
        except EmailTransientError as exc:
            last_error = exc
            if attempt == 2:
                break
            await asyncio.sleep(0.3 * (attempt + 1))
    assert last_error is not None
    raise last_error


def _clean_norm(value: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9 ]", " ", (value or "").lower())).strip()


def _similar_title(a: str, b: str) -> bool:
    na, nb = _clean_norm(a), _clean_norm(b)
    if not na or not nb:
        return False
    if na == nb or (len(na) >= 5 and len(nb) >= 5 and (na in nb or nb in na)):
        return True
    ta, tb = set(na.split()), set(nb.split())
    if not ta or not tb:
        return False
    return len(ta & tb) / max(1, min(len(ta), len(tb))) >= 0.7


def find_matching_application(db: Session, user_id: int, extracted: dict, *, thread_id: str = "") -> Application | None:
    apps = db.query(Application).filter(Application.user_id == user_id).order_by(Application.id.desc()).all()
    if not apps:
        return None
    job_url = normalize_url(str(extracted.get("job_url") or "")) if extracted.get("job_url") else ""
    if job_url:
        for app in apps:
            if app.url and normalize_url(app.url) == job_url:
                return app
    company = _clean_norm(str(extracted.get("company") or ""))
    title = _clean_norm(str(extracted.get("title") or ""))
    if company and title:
        for app in apps:
            app_company = _clean_norm(app.company or "")
            if not app_company:
                continue
            company_match = company == app_company or company in app_company or app_company in company
            if company_match and _similar_title(title, app.title or ""):
                return app
    if company:
        company_apps = [app for app in apps if company == _clean_norm(app.company or "") or (len(company) >= 4 and company in _clean_norm(app.company or ""))]
        if len(company_apps) == 1:
            return company_apps[0]
        if title:
            titled = [app for app in company_apps if _similar_title(title, app.title or "")]
            if len(titled) == 1:
                return titled[0]
    if title and not company:
        title_apps = [app for app in apps if _similar_title(title, app.title or "")]
        if len(title_apps) == 1:
            return title_apps[0]
    if thread_id:
        prior = (
            db.query(EmailMessage)
            .filter(
                EmailMessage.user_id == user_id,
                EmailMessage.thread_id == thread_id,
                EmailMessage.application_id.isnot(None),
            )
            .order_by(EmailMessage.id.desc())
            .first()
        )
        if prior and prior.application_id:
            app = next((a for a in apps if a.id == prior.application_id), None)
            if app:
                return app
    return None


def _sender_email(sender: str) -> str:
    match = re.search(r"[\w.+\-]+@[\w.\-]+\.[A-Za-z]{2,}", sender or "")
    return match.group(0)[:200] if match else ""


def _apply_extracted_fields(application: Application, extracted: dict, classification: str, suggested_status: str, received_at: datetime | None, sender: str) -> bool:
    changed = False
    if not (application.title or "").strip() and extracted.get("title"):
        application.title = str(extracted["title"])[:300]
        changed = True
    if not (application.company or "").strip() and extracted.get("company"):
        application.company = str(extracted["company"])[:300]
        changed = True
    if not (application.url or "").strip() and extracted.get("job_url"):
        application.url = str(extracted["job_url"])[:2000]
        changed = True
    if not (application.source or "").strip() and extracted.get("platform"):
        application.source = str(extracted["platform"])[:100]
        changed = True
    if not (application.applied_date or "").strip() and suggested_status in {"applied", "application_received"}:
        date_value = extracted.get("application_date") or (received_at.date().isoformat() if received_at else "")
        if date_value:
            application.applied_date = str(date_value)[:32]
            changed = True
    if classification == "assessment_invitation":
        deadline = extracted.get("assessment_date") or extracted.get("deadline")
        if deadline and not (application.assessment_deadline or "").strip():
            application.assessment_deadline = str(deadline)[:64]
            changed = True
        if not (application.next_action or "").strip():
            application.next_action = "Complete online assessment"
            changed = True
    if classification == "interview_invitation":
        interview_date = extracted.get("interview_date") or extracted.get("deadline")
        if interview_date and not (application.interview_date or "").strip():
            application.interview_date = str(interview_date)[:64]
            changed = True
        if not (application.next_action or "").strip():
            application.next_action = "Prepare for interview"
            changed = True
    if classification == "information_request" and not (application.next_action or "").strip():
        application.next_action = "Respond to recruiter request"
        changed = True
    recruiter_email = _sender_email(sender)
    if recruiter_email and not (application.recruiter_email or "").strip() and not any(x in recruiter_email.lower() for x in ("noreply", "no-reply", "donotreply")):
        application.recruiter_email = recruiter_email
        changed = True
    return changed


def _create_application_from_email(
    db: Session,
    *,
    user_id: int,
    account: EmailAccount,
    message: EmailMessage,
    classification: str,
    suggested_status: str,
    extracted: dict,
    subject: str,
    received_at: datetime | None,
    sender: str,
    note: str = "",
) -> Application:
    title = str(extracted.get("title") or "").strip() or _clean_header(subject, 200) or "External application"
    company = str(extracted.get("company") or "").strip()
    platform = str(extracted.get("platform") or "").strip()
    status = suggested_status or "applied"
    application = Application(
        user_id=user_id,
        job_id="",
        source=(platform or account.provider)[:100],
        origin="email",
        title=title[:300],
        company=company[:300],
        location="",
        url=str(extracted.get("job_url") or "")[:2000],
        status=status,
        notes=(f"Detected from {account.provider} email: {subject[:200]}" + (f"\n{note}" if note else ""))[:10000],
        job_description="",
        applied_date="",
        deadline_date=str(extracted.get("deadline") or "")[:32],
        follow_up_date="",
    )
    _apply_extracted_fields(application, extracted, classification, status, received_at, sender)
    db.add(application)
    db.flush()
    add_application_event(
        db,
        application=application,
        event_type="email_created",
        previous_status="",
        new_status=application.status,
        source="email",
        email_message_id=message.id,
        note=f"{classification} email linked ({message.subject[:160]}).",
        occurred_at=received_at or utcnow(),
    )
    return application


def _apply_email_to_application(
    db: Session,
    *,
    application: Application,
    message: EmailMessage,
    classification: str,
    suggested_status: str,
    extracted: dict,
    received_at: datetime | None,
    sender: str,
    source: str = "email",
    apply_status: bool = True,
    note: str = "",
) -> tuple[Application, bool]:
    changed = _apply_extracted_fields(application, extracted, classification, suggested_status, received_at, sender)
    updated_status = False
    previous_status = application.status
    if apply_status and suggested_status and should_advance_status(previous_status, suggested_status):
        application.status = suggested_status
        updated_status = True
        changed = True
        add_application_event(
            db,
            application=application,
            event_type="status_change",
            previous_status=previous_status,
            new_status=suggested_status,
            source=source,
            email_message_id=message.id,
            note=f"Status updated from {classification} email ({message.confidence_band} confidence).",
            occurred_at=received_at or utcnow(),
        )
    add_application_event(
        db,
        application=application,
        event_type="email_linked",
        previous_status=previous_status,
        new_status=application.status,
        source=source,
        email_message_id=message.id,
        note=note or f"{classification} email linked ({message.subject[:160]}).",
        occurred_at=received_at or utcnow(),
    )
    if changed:
        application.updated_at = utcnow()
        db.add(application)
    return application, updated_status


def _message_dedupe_hash(user_id: int, payload: dict, sender: str, received_at: datetime | None) -> str:
    internet_id = _clean_header(payload.get("internet_message_id", ""), 500).strip().lower()
    if internet_id:
        raw = f"msgid|{user_id}|{internet_id}"
    else:
        body_key = _clean_header(payload.get("body_text", ""), 600).lower()
        received_key = received_at.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M") if received_at else ""
        raw = f"content|{user_id}|{sender.lower()}|{_clean_header(payload.get('subject', ''), 500).lower()}|{received_key}|{body_key}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def process_email_payload(db: Session, user_id: int, account: EmailAccount, payload: dict) -> dict:
    """Persist and classify one provider message. Idempotent by account message ID and dedupe hash."""
    provider_message_id = _clean_header(payload.get("provider_message_id", ""), 300)
    if not provider_message_id:
        raise EmailProviderError("Email message is missing its provider ID.")
    existing_same = (
        db.query(EmailMessage)
        .filter(EmailMessage.account_id == account.id, EmailMessage.provider_message_id == provider_message_id)
        .first()
    )
    if existing_same:
        return {"action": "duplicate", "email_message": existing_same, "application": None}

    sender = _clean_header(payload.get("sender", ""), 500)
    sender_name = _clean_header(payload.get("sender_name", ""), 300)
    if not sender_name and "<" in sender:
        match = re.match(r"\s*(.*?)\s*<([^>]+)>", sender)
        if match:
            sender_name, sender = match.group(1).strip().strip('"'), match.group(2).strip()
    subject = _clean_header(payload.get("subject", ""), 500)
    body_text = str(payload.get("body_text") or "")[:30000]
    snippet = _clean_header(payload.get("snippet") or body_text[:300], 500)
    received_at = parse_iso_datetime(payload.get("received_at"))
    internet_message_id = _clean_header(payload.get("internet_message_id", ""), 500)
    thread_id = _clean_header(payload.get("thread_id", ""), 300)
    dedupe_hash = _message_dedupe_hash(user_id, payload, sender, received_at)

    duplicate = (
        db.query(EmailMessage)
        .filter(EmailMessage.user_id == user_id, EmailMessage.dedupe_hash == dedupe_hash)
        .order_by(EmailMessage.id.asc())
        .first()
    )
    if duplicate:
        message = EmailMessage(
            user_id=user_id,
            account_id=account.id,
            provider=account.provider,
            provider_message_id=provider_message_id,
            internet_message_id=internet_message_id,
            thread_id=thread_id,
            dedupe_hash=dedupe_hash,
            sender=sender,
            sender_name=sender_name,
            subject=subject,
            received_at=received_at,
            snippet=snippet,
            body_text=body_text,
            platform=duplicate.platform or "",
            classification=duplicate.classification or "duplicate",
            confidence=duplicate.confidence or 0.0,
            confidence_band=duplicate.confidence_band or "low",
            status="duplicate",
            reason="Same message was already detected in another connected account.",
            extracted_json=duplicate.extracted_json or "{}",
            application_id=duplicate.application_id,
            duplicate_of_id=duplicate.id,
        )
        db.add(message)
        db.commit()
        db.refresh(message)
        return {"action": "duplicate", "email_message": message, "application": None}

    result = classify_email(
        subject=subject,
        body=body_text,
        sender=sender,
        sender_name=sender_name,
        received_at=received_at,
    )
    message = EmailMessage(
        user_id=user_id,
        account_id=account.id,
        provider=account.provider,
        provider_message_id=provider_message_id,
        internet_message_id=internet_message_id,
        thread_id=thread_id,
        dedupe_hash=dedupe_hash,
        sender=sender,
        sender_name=sender_name,
        subject=subject,
        received_at=received_at,
        snippet=snippet,
        body_text=body_text,
        platform=result["platform"],
        classification=result["classification"],
        confidence=result["confidence"],
        confidence_band=result["confidence_band"],
        status="ignored",
        reason=result["reason"],
        extracted_json=_json_safe(result["extracted"]),
    )
    db.add(message)
    db.flush()

    extracted = result["extracted"]
    band = result["confidence_band"]
    classification = result["classification"]
    suggested_status = result["suggested_status"]
    application: Application | None = None

    if band == "high" and result["application_related"] and suggested_status:
        existing_app = find_matching_application(db, user_id, extracted, thread_id=thread_id)
        if existing_app:
            application, updated = _apply_email_to_application(
                db,
                application=existing_app,
                message=message,
                classification=classification,
                suggested_status=suggested_status,
                extracted=extracted,
                received_at=received_at,
                sender=sender,
            )
            message.status = "processed"
            message.application_id = application.id
            action = "updated" if updated else "linked"
        else:
            application = _create_application_from_email(
                db,
                user_id=user_id,
                account=account,
                message=message,
                classification=classification,
                suggested_status=suggested_status,
                extracted=extracted,
                subject=subject,
                received_at=received_at,
                sender=sender,
            )
            message.status = "processed"
            message.application_id = application.id
            action = "created"
    elif band == "medium" and result["application_related"]:
        existing_app = find_matching_application(db, user_id, extracted, thread_id=thread_id)
        if existing_app:
            message.application_id = existing_app.id
        message.status = "needs_review"
        message.reason = f"{result['reason']} Manual review required before creating or changing an application."
        action = "needs_review"
    else:
        message.status = "ignored"
        action = "ignored"

    db.add(message)
    db.commit()
    db.refresh(message)
    if application is not None:
        db.refresh(application)
    return {"action": action, "email_message": message, "application": application}


async def sync_account(db: Session, account: EmailAccount, *, kind: str = "manual") -> EmailSyncRun:
    """Incrementally synchronize one connected account with duplicate-run protection."""
    account_id = account.id
    lock = _SYNC_LOCKS.setdefault(account_id, asyncio.Lock())
    if lock.locked():
        skipped = EmailSyncRun(
            user_id=account.user_id,
            account_id=account.id,
            kind=kind,
            status="skipped",
            message="Another synchronization is already running for this account.",
            finished_at=utcnow(),
        )
        db.add(skipped)
        db.commit()
        db.refresh(skipped)
        return skipped
    async with lock:
        # Reload in case settings/account changed while waiting.
        account = db.query(EmailAccount).filter(EmailAccount.id == account_id).first()
        if not account:
            raise EmailIntegrationError("Email account not found.")
        cutoff = utcnow() - timedelta(minutes=5)
        active = (
            db.query(EmailSyncRun)
            .filter(EmailSyncRun.account_id == account_id, EmailSyncRun.status == "running")
            .order_by(EmailSyncRun.id.desc())
            .first()
        )
        if active and (_as_utc(active.created_at) or cutoff) >= cutoff:
            skipped = EmailSyncRun(
                user_id=account.user_id,
                account_id=account.id,
                kind=kind,
                status="skipped",
                message="Skipped: a synchronization run is already in progress.",
                finished_at=utcnow(),
            )
            db.add(skipped)
            db.commit()
            db.refresh(skipped)
            return skipped

        run = EmailSyncRun(
            user_id=account.user_id,
            account_id=account.id,
            kind=kind,
            status="running",
        )
        db.add(run)
        account.last_attempt_at = utcnow()
        db.add(account)
        db.commit()
        db.refresh(run)

        if account.status != "connected":
            run.status = "skipped"
            run.message = "Account is disconnected or needs reconnection. No messages were fetched."
            run.finished_at = utcnow()
            db.add(run)
            db.commit()
            db.refresh(run)
            return run

        try:
            token = await refresh_access_token(db, account)
            try:
                payloads, cursor_type, cursor = await _fetch_with_retries(account, token)
            except EmailAuthError:
                # Token may have been revoked between expiry checks; force a refresh once.
                token = await refresh_access_token(db, account, force=True)
                payloads, cursor_type, cursor = await _fetch_with_retries(account, token)
            run.fetched = len(payloads)
            for payload in payloads:
                try:
                    outcome = process_email_payload(db, account.user_id, account, payload)
                    run.processed += 1
                    action = outcome["action"]
                    if action == "created":
                        run.created_apps += 1
                    elif action == "updated":
                        run.updated_apps += 1
                    elif action == "linked":
                        run.updated_apps += 1
                    elif action == "needs_review":
                        run.review_items += 1
                    elif action == "duplicate":
                        run.duplicates += 1
                    else:
                        run.ignored += 1
                except Exception as exc:
                    db.rollback()
                    account = db.query(EmailAccount).filter(EmailAccount.id == account_id).first()
                    run = db.query(EmailSyncRun).filter(EmailSyncRun.id == run.id).first()
                    run.failed += 1
                    logger.warning("Email processing failed (%s)", type(exc).__name__)
            account = db.query(EmailAccount).filter(EmailAccount.id == account_id).first()
            # Keep the previous cursor when any message failed, so the next sync retries it
            # instead of permanently skipping past an unprocessed message.
            if cursor and run.failed == 0:
                account.sync_cursor = cursor
                account.sync_cursor_type = cursor_type
            account.last_sync_at = utcnow()
            account.last_error = ""
            account.status = "connected"
            run.status = "completed"
            run.message = (
                f"Synchronization completed: fetched {run.fetched}, created {run.created_apps}, "
                f"updated {run.updated_apps}, review {run.review_items}, duplicates {run.duplicates}, failed {run.failed}."
            )
            run.finished_at = utcnow()
            db.add(account)
            db.add(run)
            db.commit()
            db.refresh(run)
            db.refresh(account)
            return run
        except EmailAuthError as exc:
            db.rollback()
            account = db.query(EmailAccount).filter(EmailAccount.id == account_id).first()
            run = db.query(EmailSyncRun).filter(EmailSyncRun.id == run.id).first()
            if account:
                account.status = "error"
                account.last_error = str(exc)[:1000]
                db.add(account)
            run.status = "failed"
            run.failed += 1
            run.message = str(exc)[:1000]
            run.finished_at = utcnow()
            db.add(run)
            db.commit()
            db.refresh(run)
            return run
        except EmailRateLimitError as exc:
            db.rollback()
            account = db.query(EmailAccount).filter(EmailAccount.id == account_id).first()
            run = db.query(EmailSyncRun).filter(EmailSyncRun.id == run.id).first()
            if account:
                account.last_error = str(exc)[:1000]
                db.add(account)
            run.status = "failed"
            run.failed += 1
            run.message = str(exc)[:1000]
            run.finished_at = utcnow()
            db.add(run)
            db.commit()
            db.refresh(run)
            return run
        except Exception as exc:
            db.rollback()
            account = db.query(EmailAccount).filter(EmailAccount.id == account_id).first()
            run = db.query(EmailSyncRun).filter(EmailSyncRun.id == run.id).first()
            if account:
                account.last_error = f"Synchronization failed ({type(exc).__name__}). Try again later."
                db.add(account)
            run.status = "failed"
            run.failed += 1
            run.message = f"Synchronization failed ({type(exc).__name__})."
            run.finished_at = utcnow()
            db.add(run)
            db.commit()
            db.refresh(run)
            return run


def _get_user_settings(db: Session, user_id: int) -> AutomationSettings | None:
    return (
        db.query(AutomationSettings)
        .filter(AutomationSettings.user_id == user_id)
        .order_by(AutomationSettings.id.asc())
        .first()
    )


def _interval_due(last_sync_at: datetime | None, frequency: str) -> bool:
    interval = FREQUENCY_INTERVALS_SECONDS.get(frequency or "every_6h")
    if interval is None:
        return False
    if last_sync_at is None:
        return True
    elapsed = (utcnow() - (_as_utc(last_sync_at) or utcnow())).total_seconds()
    return elapsed >= max(interval - 1800, 0)


async def sync_due_accounts(db: Session, *, user_id: int | None = None, max_accounts: int = 50) -> list[EmailSyncRun]:
    """Run scheduled sync for connected accounts whose owner enabled email automation."""
    accounts_query = (
        db.query(EmailAccount, AutomationSettings)
        .join(AutomationSettings, AutomationSettings.user_id == EmailAccount.user_id)
        .filter(EmailAccount.status == "connected")
        .filter(AutomationSettings.email_sync_enabled.is_(True))
        .filter(AutomationSettings.emergency_stop.is_(False))
        .filter(AutomationSettings.paused.is_(False))
    )
    if user_id is not None:
        accounts_query = accounts_query.filter(EmailAccount.user_id == user_id)
    pairs = accounts_query.order_by(EmailAccount.id.asc()).limit(max_accounts).all()
    runs: list[EmailSyncRun] = []
    for account, settings in pairs:
        if not _interval_due(account.last_sync_at, settings.email_sync_frequency or "every_6h"):
            continue
        run = await sync_account(db, account, kind="scheduled")
        runs.append(run)
    return runs


def update_sync_settings(db: Session, user_id: int, *, enabled: bool, frequency: str) -> AutomationSettings:
    settings = _get_user_settings(db, user_id)
    if not settings:
        settings = AutomationSettings(
            user_id=user_id,
            email_sync_enabled=enabled,
            email_sync_frequency=frequency,
        )
        db.add(settings)
    else:
        settings.email_sync_enabled = enabled
        settings.email_sync_frequency = frequency
        db.add(settings)
    db.commit()
    db.refresh(settings)
    return settings


def build_email_overview(db: Session, user_id: int) -> dict:
    accounts = (
        db.query(EmailAccount)
        .filter(EmailAccount.user_id == user_id)
        .order_by(EmailAccount.id.desc())
        .all()
    )
    messages_query = db.query(EmailMessage).filter(EmailMessage.user_id == user_id)
    review = (
        messages_query.filter(EmailMessage.status == "needs_review")
        .order_by(EmailMessage.received_at.desc().nullslast(), EmailMessage.id.desc())
        .limit(50)
        .all()
    )
    recent = (
        messages_query.filter(EmailMessage.status != "needs_review")
        .order_by(EmailMessage.received_at.desc().nullslast(), EmailMessage.id.desc())
        .limit(30)
        .all()
    )
    runs = (
        db.query(EmailSyncRun)
        .filter(EmailSyncRun.user_id == user_id)
        .order_by(EmailSyncRun.id.desc())
        .limit(15)
        .all()
    )
    review_count = messages_query.filter(EmailMessage.status == "needs_review").count()
    settings = _get_user_settings(db, user_id)
    return {
        "providers": provider_info(),
        "accounts": [serialize_account(a) for a in accounts],
        "needs_review_count": review_count,
        "recent_messages": [serialize_message(m) for m in recent],
        "review_queue": [serialize_message(m) for m in review],
        "recent_runs": [serialize_sync_run(r) for r in runs],
        "email_sync_enabled": bool(settings.email_sync_enabled) if settings else False,
        "email_sync_frequency": (settings.email_sync_frequency if settings else "every_6h") or "every_6h",
        "notes": "Read-only access is requested. Tokens are encrypted at rest. Email content is parsed deterministically and never sent to AI providers. Disconnecting preserves all application records.",
    }


def resolve_message_action(
    db: Session,
    *,
    user_id: int,
    message_id: int,
    action: str,
    application_id: int | None = None,
    apply_status: bool = True,
    override_classification: str | None = None,
    override_status: str | None = None,
    note: str = "",
) -> EmailMessage | None:
    message = (
        db.query(EmailMessage)
        .filter(EmailMessage.id == message_id, EmailMessage.user_id == user_id)
        .first()
    )
    if not message:
        return None
    account = db.query(EmailAccount).filter(EmailAccount.id == message.account_id).first()
    if not account:
        # Account deletion is not supported; this should be rare.
        raise EmailIntegrationError("Connected account for this message was not found.")
    extracted = _load_json(message.extracted_json)
    classification = (override_classification or message.classification or "application_update").strip()[:80]
    if override_status:
        suggested_status = override_status
    elif override_classification:
        status_map = {
            "application_confirmation": "applied",
            "application_received": "application_received",
            "assessment_invitation": "assessment",
            "interview_invitation": "interview",
            "shortlisted": "shortlisted",
            "offer": "offer",
            "rejection": "rejected",
            "information_request": "application_received",
        }
        suggested_status = status_map.get(classification, "")
    else:
        status_map = {
            "application_confirmation": "applied",
            "application_received": "application_received",
            "assessment_invitation": "assessment",
            "interview_invitation": "interview",
            "shortlisted": "shortlisted",
            "offer": "offer",
            "rejection": "rejected",
            "information_request": "application_received",
        }
        suggested_status = status_map.get(classification, "")

    if action == "dismiss":
        message.status = "ignored"
        message.reason = (note or "Dismissed by user during review.")[:1000]
        db.add(message)
        db.commit()
        db.refresh(message)
        return message

    target: Application | None = None
    if action == "reassign":
        if not application_id:
            raise EmailIntegrationError("Choose an application to link this email to.")
        target = (
            db.query(Application)
            .filter(Application.id == application_id, Application.user_id == user_id)
            .first()
        )
        if not target:
            raise EmailIntegrationError("Target application was not found.")
    else:
        target = find_matching_application(db, user_id, extracted, thread_id=message.thread_id)
        if message.application_id:
            linked = (
                db.query(Application)
                .filter(Application.id == message.application_id, Application.user_id == user_id)
                .first()
            )
            if linked:
                target = linked

    if override_classification:
        message.classification = classification
        message.reason = (message.reason + f" User reclassified as {classification}.")[:4000]
    if target:
        _apply_email_to_application(
            db,
            application=target,
            message=message,
            classification=classification,
            suggested_status=suggested_status,
            extracted=extracted,
            received_at=message.received_at,
            sender=message.sender,
            source="email_review",
            apply_status=bool(apply_status),
            note=(note or f"Reviewed and linked to {target.title}."),
        )
        message.application_id = target.id
    else:
        target = _create_application_from_email(
            db,
            user_id=user_id,
            account=account,
            message=message,
            classification=classification,
            suggested_status=suggested_status or "applied",
            extracted=extracted,
            subject=message.subject,
            received_at=message.received_at,
            sender=message.sender,
            note=note,
        )
        message.application_id = target.id
    message.status = "processed"
    db.add(message)
    db.commit()
    db.refresh(message)
    return message
