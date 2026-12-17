from __future__ import annotations

import hashlib
import hmac
import logging
import os
import secrets
from datetime import timedelta, timezone
from pathlib import Path

from fastapi import Response
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from ..config import REPO_ROOT, Settings, get_settings
from ..models.db_models import (
    Application, AutomationLog, AutomationRun, AutomationSettings, MatchResult,
    Profile, ProfileExtra, ResumeVersion, SavedSearch, User, UserSession, utcnow,
)

logger = logging.getLogger(__name__)
PASSWORD_ITERATIONS = 200_000


def normalize_email(email: str) -> str:
    return (email or '').strip().lower()


def hash_password(password: str, salt_hex: str | None = None) -> tuple[str, str]:
    salt = bytes.fromhex(salt_hex) if salt_hex else secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, PASSWORD_ITERATIONS).hex()
    return digest, salt.hex()


def verify_password(password: str, password_hash: str, salt_hex: str) -> bool:
    candidate, _ = hash_password(password, salt_hex)
    return hmac.compare_digest(candidate, password_hash or '')


def hash_session_token(token: str) -> str:
    return hashlib.sha256(token.encode('utf-8')).hexdigest()


def _fingerprint(value: str | None) -> str:
    if not value:
        return ''
    return hashlib.sha256(value.encode('utf-8', errors='ignore')).hexdigest()


def get_user_by_email(db: Session, email: str) -> User | None:
    normalized = normalize_email(email)
    if not normalized:
        return None
    return db.query(User).filter(func.lower(User.email) == normalized).first()


def ensure_profile_for_user(db: Session, user: User) -> Profile:
    profile = db.query(Profile).filter(Profile.user_id == user.id).order_by(Profile.id.asc()).first()
    if profile:
        return profile
    profile = Profile(user_id=user.id, name='', email=user.email if user.role == 'user' else '')
    db.add(profile)
    db.flush()
    extra = db.query(ProfileExtra).filter(ProfileExtra.profile_id == profile.id).first()
    if not extra:
        db.add(ProfileExtra(profile_id=profile.id))
    db.flush()
    return profile


def create_user(db: Session, *, email: str, password: str, role: str = 'user') -> User:
    normalized = normalize_email(email)
    if get_user_by_email(db, normalized):
        raise ValueError('Email already registered')
    password_hash, salt = hash_password(password)
    user = User(email=normalized, password_hash=password_hash, password_salt=salt, role=role, is_active=True)
    db.add(user)
    db.flush()
    ensure_profile_for_user(db, user)
    return user


def get_or_create_legacy_admin(db: Session) -> User:
    settings = get_settings()
    email = normalize_email(getattr(settings, 'auth_dev_admin_email', '')) or 'legacy-admin@internshiphunter.local'
    user = get_user_by_email(db, email)
    if user:
        ensure_profile_for_user(db, user)
        return user
    user = create_user(db, email=email, password=secrets.token_urlsafe(24), role='admin')
    db.commit()
    db.refresh(user)
    return user


def authenticate_user(db: Session, *, email: str, password: str) -> User | None:
    user = get_user_by_email(db, email)
    if not user or not user.is_active:
        return None
    if not verify_password(password, user.password_hash, user.password_salt):
        return None
    user.last_login_at = utcnow()
    db.add(user)
    db.flush()
    return user


def create_session(db: Session, *, user_id: int, settings: Settings, user_agent: str | None = None, ip: str | None = None) -> str:
    token = secrets.token_urlsafe(48)
    now = utcnow()
    expires = now + timedelta(days=max(1, int(getattr(settings, 'session_ttl_days', 14))))
    record = UserSession(
        id=hash_session_token(token),
        user_id=user_id,
        created_at=now,
        expires_at=expires,
        last_seen_at=now,
        user_agent_hash=_fingerprint(user_agent),
        ip_hash=_fingerprint(ip),
    )
    db.add(record)
    db.flush()
    return token


def get_session_user(db: Session, token: str | None) -> User | None:
    if not token:
        return None
    session = db.get(UserSession, hash_session_token(token))
    if not session or session.revoked_at is not None:
        return None
    now = utcnow()
    expires_at = session.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    if expires_at <= now:
        return None
    user = db.get(User, session.user_id)
    if not user or not user.is_active:
        return None
    last_seen = session.last_seen_at
    if last_seen is not None and last_seen.tzinfo is None:
        last_seen = last_seen.replace(tzinfo=timezone.utc)
    if last_seen is None or (now - last_seen) >= timedelta(minutes=5):
        session.last_seen_at = now
        db.add(session)
        db.commit()
    return user


def revoke_session(db: Session, token: str | None) -> None:
    if not token:
        return
    session = db.get(UserSession, hash_session_token(token))
    if not session or session.revoked_at is not None:
        return
    session.revoked_at = utcnow()
    db.add(session)
    db.flush()


def _session_cookie_secure(settings: Settings) -> bool:
    # Production is HTTPS-only, so always mark session cookies Secure there even
    # when SESSION_COOKIE_SECURE was not explicitly configured.
    if str(getattr(settings, 'app_env', '')).strip().lower() == 'production':
        return True
    return bool(getattr(settings, 'session_cookie_secure', False))


def set_session_cookie(response: Response, token: str, settings: Settings) -> None:
    response.set_cookie(
        key=getattr(settings, 'session_cookie_name', 'ih_session'),
        value=token,
        max_age=max(1, int(getattr(settings, 'session_ttl_days', 14))) * 24 * 60 * 60,
        httponly=True,
        secure=_session_cookie_secure(settings),
        samesite=getattr(settings, 'session_cookie_samesite', 'lax'),
        path='/',
    )


def clear_session_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=getattr(settings, 'session_cookie_name', 'ih_session'),
        path='/',
        httponly=True,
        secure=_session_cookie_secure(settings),
        samesite=getattr(settings, 'session_cookie_samesite', 'lax'),
    )


def _attach_orphans_to_user(db: Session, user_id: int) -> None:
    # Preserve existing single-user data by attaching ownerless records to the normal user only.
    profile = db.query(Profile).filter(Profile.user_id == user_id).order_by(Profile.id.asc()).first()
    if not profile:
        legacy_profile = db.query(Profile).filter(Profile.user_id.is_(None)).order_by(Profile.id.asc()).first()
        if legacy_profile:
            legacy_profile.user_id = user_id
            db.add(legacy_profile)
            profile = legacy_profile
        else:
            profile = Profile(user_id=user_id)
            db.add(profile)
            db.flush()
    for row in db.query(Profile).filter(or_(Profile.user_id.is_(None), Profile.user_id == 0)).all():
        row.user_id = user_id
        db.add(row)
    for owned in db.query(Profile).filter(Profile.user_id == user_id).all():
        extra = db.query(ProfileExtra).filter(ProfileExtra.profile_id == owned.id).order_by(ProfileExtra.id.asc()).first()
        if not extra:
            db.add(ProfileExtra(profile_id=owned.id))
    for model in (Application, SavedSearch, ResumeVersion, MatchResult, AutomationSettings, AutomationRun, AutomationLog):
        col = getattr(model, 'user_id', None)
        if col is None:
            continue
        for row in db.query(model).filter(or_(col.is_(None), col == 0)).all():
            row.user_id = user_id
            db.add(row)
    owned_profile_ids = [p.id for p in db.query(Profile).filter(Profile.user_id == user_id).all()]
    primary_profile_id = owned_profile_ids[0] if owned_profile_ids else None
    if primary_profile_id is not None:
        for rv in db.query(ResumeVersion).filter(ResumeVersion.user_id == user_id).all():
            if not rv.profile_id or rv.profile_id not in owned_profile_ids:
                rv.profile_id = primary_profile_id
                db.add(rv)


def _write_seed_file(path: Path, *, admin_email: str, admin_password: str, user_email: str, user_password: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    content = (
        '# Local development credentials (generated). Do not commit.\n'
        f'ADMIN_EMAIL={admin_email}\n'
        f'ADMIN_PASSWORD={admin_password}\n'
        f'USER_EMAIL={user_email}\n'
        f'USER_PASSWORD={user_password}\n'
    )
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(content, encoding='utf-8')
    try:
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except Exception:
                pass
    try:
        os.chmod(path, 0o600)
    except Exception:
        pass


def is_demo_login_enabled(settings: Settings) -> bool:
    return (
        bool(getattr(settings, 'auth_demo_enabled', False))
        and getattr(settings, 'app_env', 'development').lower() != 'production'
    )


def ensure_demo_user(db: Session, settings: Settings) -> tuple[User, str | None]:
    if not is_demo_login_enabled(settings):
        raise ValueError('Demo account is disabled')
    demo_email = normalize_email(getattr(settings, 'auth_demo_email', '')) or 'demo@internshiphunter.local'
    configured_pw = (getattr(settings, 'auth_demo_password', '') or '').strip()
    user = get_user_by_email(db, demo_email)
    generated_pw: str | None = None

    if not user:
        password = configured_pw or secrets.token_urlsafe(18)
        if not configured_pw:
            generated_pw = password
        user = create_user(db, email=demo_email, password=password, role='user')
    else:
        ensure_profile_for_user(db, user)
        if configured_pw and not verify_password(configured_pw, user.password_hash, user.password_salt):
            pw_hash, salt = hash_password(configured_pw)
            user.password_hash = pw_hash
            user.password_salt = salt
            db.add(user)

    # Preserve legacy pre-auth single-user records when no other users own data yet.
    if db.query(User).filter(User.id != user.id).count() == 0:
        _attach_orphans_to_user(db, user.id)

    if generated_pw:
        seed_path = Path(getattr(settings, 'auth_dev_seed_file', str(REPO_ROOT / 'data' / 'dev_seed_credentials.txt')))
        demo_seed_path = seed_path.with_name('dev_demo_credentials.txt')
        demo_seed_path.parent.mkdir(parents=True, exist_ok=True)
        content = (
            '# Local development demo credentials (generated). Do not commit.\n'
            f'DEMO_EMAIL={demo_email}\n'
            f'DEMO_PASSWORD={generated_pw}\n'
        )
        tmp = demo_seed_path.with_suffix('.txt.tmp')
        tmp.write_text(content, encoding='utf-8')
        os.replace(tmp, demo_seed_path)
        try:
            os.chmod(demo_seed_path, 0o600)
        except Exception:
            pass

    db.commit()
    db.refresh(user)
    return user, generated_pw


def seed_local_dev_users_and_attach_orphans(db: Session, settings: Settings) -> dict[str, str]:
    result = {'seeded': 'false'}
    enabled = bool(getattr(settings, 'auth_seed_local_dev', False)) and getattr(settings, 'app_env', 'development').lower() != 'production'
    if not enabled:
        return result
    admin_email = normalize_email(getattr(settings, 'auth_dev_admin_email', ''))
    user_email = normalize_email(getattr(settings, 'auth_dev_user_email', ''))
    if not admin_email or not user_email or admin_email == user_email:
        logger.warning('Local dev auth seed skipped: invalid admin/user emails')
        return result

    admin = get_user_by_email(db, admin_email)
    user = get_user_by_email(db, user_email)
    created_admin_password = None
    created_user_password = None

    if not admin:
        created_admin_password = secrets.token_urlsafe(18)
        admin = create_user(db, email=admin_email, password=created_admin_password, role='admin')
    else:
        if admin.role != 'admin':
            admin.role = 'admin'
            db.add(admin)
        ensure_profile_for_user(db, admin)

    if not user:
        created_user_password = secrets.token_urlsafe(18)
        user = create_user(db, email=user_email, password=created_user_password, role='user')
    else:
        if user.role != 'user':
            user.role = 'user'
            db.add(user)
        ensure_profile_for_user(db, user)

    _attach_orphans_to_user(db, user.id)

    if created_admin_password or created_user_password:
        seed_path = Path(getattr(settings, 'auth_dev_seed_file', str(REPO_ROOT / 'data' / 'dev_seed_credentials.txt')))
        if not seed_path.exists():
            _write_seed_file(seed_path, admin_email=admin_email, admin_password=created_admin_password or '<existing-user-password-not-changed>', user_email=user_email, user_password=created_user_password or '<existing-user-password-not-changed>')
            result['seed_file'] = str(seed_path)
        else:
            alt = seed_path.with_name(seed_path.stem + '.latest' + seed_path.suffix)
            _write_seed_file(alt, admin_email=admin_email, admin_password=created_admin_password or '<unchanged>', user_email=user_email, user_password=created_user_password or '<unchanged>')
            result['seed_file'] = str(alt)

    db.commit()
    logger.info('Local dev auth seed check completed (credentials not logged)')
    result['seeded'] = 'true'
    return result
