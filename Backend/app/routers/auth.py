# backend/app/routers/auth.py
from fastapi import APIRouter, Depends, HTTPException, status, Request, Response, Cookie
from sqlalchemy.orm import Session
from datetime import datetime, timedelta
import json
import logging
from typing import Optional

from app.database import get_db, User, UserSession, RefreshToken
from app.schemas import UserLogin, LoginResponse, RefreshResponse, MessageResponse, UserResponse, ChangePassword
from app.utils.security import (
    get_password_hash, verify_password, generate_session_token,
    create_access_token, create_refresh_token, decode_refresh_token, hash_token,
    dummy_verify,
)
from app.utils.cache import TokenCache
from app.utils.password_policy import check_password
from app.utils.throttle import (
    check_login_allowed, register_login_failure, clear_login_failures, client_ip,
)
from app.auth import get_current_user
from app.config import settings
from app.utils.audit_logger import AuditLogger, AuditActions, AuditSeverity

router = APIRouter(prefix="/api/auth", tags=["Authentication"])
logger = logging.getLogger(__name__)


# NOTE: WebSocket token validation lives in app/auth.py
# (get_current_user_ws / get_current_user_ws_sync). Two near-identical
# copies used to live here too, and they silently skipped the
# access-token revocation-blacklist check that app/auth.py performs --
# so a logged-out token would still have opened a socket. Removed so
# there is exactly one implementation to keep correct.


# ==================== REFRESH TOKEN HELPERS ====================

def _set_refresh_cookie(response: Response, refresh_token: str, expires_at: datetime):
    """
    Set the refresh token as an httpOnly cookie. Browser JS can never read
    this value -- it's the main defense against a stolen-via-XSS refresh
    token, since it never touches localStorage/sessionStorage at all.
    Scoped to /api/auth so it isn't even sent on unrelated requests.
    """
    max_age = int((expires_at - datetime.utcnow()).total_seconds())
    response.set_cookie(
        key=settings.REFRESH_COOKIE_NAME,
        value=refresh_token,
        max_age=max_age,
        expires=max_age,
        path=settings.REFRESH_COOKIE_PATH,
        httponly=True,
        secure=settings.REFRESH_COOKIE_SECURE,
        samesite=settings.REFRESH_COOKIE_SAMESITE,
    )


def _clear_refresh_cookie(response: Response):
    response.delete_cookie(key=settings.REFRESH_COOKIE_NAME, path=settings.REFRESH_COOKIE_PATH)


def _issue_refresh_token(
    db: Session, user_id: int, request: Request,
    family_id: Optional[str] = None, rotated_from_hash: Optional[str] = None,
) -> tuple[str, datetime]:
    """
    Mint a new refresh token, whitelist it in the cache, and persist a
    hashed record in the DB. Returns (token, expires_at).
    """
    token, jti, family_id, expires_at = create_refresh_token(user_id, family_id=family_id)
    ttl_seconds = int((expires_at - datetime.utcnow()).total_seconds())

    TokenCache.whitelist_refresh_jti(jti, family_id, ttl_seconds)

    db.add(RefreshToken(
        user_id=user_id,
        jti_hash=hash_token(jti),
        family_id=family_id,
        rotated_from_hash=rotated_from_hash,
        ip_address=client_ip(request),
        user_agent=request.headers.get("user-agent", ""),
        expires_at=expires_at,
    ))
    db.commit()

    return token, expires_at


def _revoke_refresh_family(db: Session, family_id: str, ttl_seconds: int = 60 * 60 * 24 * 30):
    """Kill every token in a refresh-token family -- used both for normal
    logout and as the response to detected refresh-token reuse (theft)."""
    TokenCache.revoke_family(family_id, ttl_seconds)
    db.query(RefreshToken).filter(
        RefreshToken.family_id == family_id,
        RefreshToken.is_revoked == False,
    ).update({"is_revoked": True})
    db.commit()


# ==================== AUTHENTICATION ENDPOINTS ====================

# backend/app/routers/auth.py

@router.post("/login", response_model=LoginResponse)
async def login(
    login_data: UserLogin,
    request: Request,
    response: Response,
    db: Session = Depends(get_db)
):
    """Login user and create session"""
    ip = client_ip(request)

    # Brute-force throttle. Checked BEFORE touching the database or hashing,
    # so a locked-out attacker cannot use this endpoint as a bcrypt oracle
    # to burn CPU (each verify is deliberately ~0.5s at cost factor 12).
    decision = check_login_allowed(login_data.username, ip)
    if not decision.allowed:
        logger.warning(
            f"Login blocked by throttle ({decision.scope}) for "
            f"username={login_data.username!r} ip={ip}"
        )
        AuditLogger.log(
            db=db,
            user_id=0,
            username=login_data.username,
            user_role="UNKNOWN",
            action=AuditActions.LOGIN_BLOCKED,
            details=(
                f"Login blocked: too many failed attempts "
                f"({decision.scope} lockout) for username: {login_data.username} "
                f"from IP: {ip}"
            ),
            severity=AuditSeverity.WARNING,
            request=request,
            ip_address=ip,
        )
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many failed login attempts. Please try again later.",
            headers={"Retry-After": str(decision.retry_after)},
        )

    user = db.query(User).filter(User.username == login_data.username).first()

    # Always perform a password verification, even when the username does
    # not exist. Previously `not user or not verify_password(...)`
    # short-circuited, so a request for an unknown username returned in
    # milliseconds while a known one took the full bcrypt work factor --
    # a reliable timing oracle for enumerating valid usernames. dummy_verify
    # burns the same work against a fixed hash.
    if user:
        password_ok = verify_password(login_data.password, user.hashed_password)
    else:
        dummy_verify(login_data.password)
        password_ok = False

    if not user or not password_ok:
        tripped = register_login_failure(login_data.username, ip)

        # Log failed login attempt with details
        AuditLogger.log(
            db=db,
            user_id=0,
            username=login_data.username,
            user_role="UNKNOWN",
            action=AuditActions.LOGIN_FAILED,
            details=f"Failed login attempt for username: {login_data.username} from IP: {ip} - Incorrect credentials",
            severity=AuditSeverity.WARNING,
            request=request,
            ip_address=ip,
        )

        if not tripped.allowed:
            logger.warning(
                f"Login lockout triggered ({tripped.scope}) for "
                f"username={login_data.username!r} ip={ip}"
            )
            AuditLogger.log(
                db=db,
                user_id=0,
                username=login_data.username,
                user_role="UNKNOWN",
                action=AuditActions.LOGIN_LOCKOUT,
                details=(
                    f"Account/IP locked for {tripped.retry_after}s after repeated "
                    f"failed logins ({tripped.scope}) - username: "
                    f"{login_data.username}, IP: {ip}"
                ),
                severity=AuditSeverity.CRITICAL,
                request=request,
                ip_address=ip,
            )

        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect username or password"
        )

    if not user.is_active:
        # Count this against the throttle too. Otherwise a disabled account
        # is an unlimited oracle: the response distinguishes "right password,
        # disabled" from "wrong password", so an attacker who has found a
        # working credential can confirm it as often as they like.
        register_login_failure(login_data.username, ip)

        # Log failed login due to inactive account
        AuditLogger.log(
            db=db,
            user_id=user.id,
            username=user.username,
            user_role=user.role.value,
            action=AuditActions.LOGIN_FAILED,
            details=f"Login attempt for inactive account: {user.username} from IP: {ip}",
            severity=AuditSeverity.WARNING,
            request=request,
            ip_address=ip,
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account is deactivated"
        )

    # Revoke any existing active sessions
    db.query(UserSession).filter(
        UserSession.user_id == user.id,
        UserSession.is_revoked == False
    ).update({"is_revoked": True})

    # Also revoke any prior refresh-token families for this user, consistent
    # with the single-active-session policy above.
    prior_families = [
        r.family_id for r in db.query(RefreshToken.family_id).filter(
            RefreshToken.user_id == user.id,
            RefreshToken.is_revoked == False,
        ).distinct()
    ]
    for fam in prior_families:
        _revoke_refresh_family(db, fam)

    session_token = generate_session_token()
    expires_at = datetime.utcnow() + timedelta(hours=settings.SESSION_DURATION_HOURS)

    user_session = UserSession(
        user_id=user.id,
        session_token=session_token,
        ip_address=client_ip(request),
        user_agent=request.headers.get("user-agent", ""),
        expires_at=expires_at
    )

    db.add(user_session)
    user.last_login = datetime.utcnow()
    db.commit()

    # Successful authentication clears this username's (and this address's)
    # failure counters so ordinary typos never accumulate into a lockout.
    clear_login_failures(login_data.username, ip)

    # Log successful login
    AuditLogger.log(
        db=db,
        user_id=user.id,
        username=user.username,
        user_role=user.role.value,
        action=AuditActions.LOGIN,
        details=f"User {user.username} logged in successfully from IP: {client_ip(request)}",
        request=request
    )

    access_token, access_jti, access_expires = create_access_token(user.id, session_token)
    refresh_token, refresh_expires = _issue_refresh_token(db, user.id, request)
    _set_refresh_cookie(response, refresh_token, refresh_expires)

    # Create UserResponse without email
    user_response = UserResponse(
        id=user.id,
        username=user.username,
        first_name=user.first_name,
        last_name=user.last_name,
        epf_no=user.epf_no,
        full_name=user.full_name,
        role=user.role,
        is_active=user.is_active,
        created_at=user.created_at,
        last_login=user.last_login
    )

    return LoginResponse(
        access_token=access_token,
        expires_in=settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        user=user_response
    )

@router.post("/refresh", response_model=RefreshResponse)
async def refresh_access_token(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    refresh_token: Optional[str] = Cookie(default=None, alias="refresh_token"),
):
    """
    Exchange a refresh token for a new access token, rotating the refresh
    token in the process (one-time use).

    Reuse detection: if the presented refresh token's jti was already
    consumed by an earlier rotation, that's a strong signal it was stolen
    and both the legitimate client and the attacker are now racing to use
    it -- so the entire token family is revoked, forcing a full re-login
    on every device rather than trusting either party.
    """
    if not refresh_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="No refresh token provided")

    payload = decode_refresh_token(refresh_token)
    if not payload:
        _clear_refresh_cookie(response)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired refresh token")

    user_id = int(payload["sub"])
    jti = payload["jti"]
    family_id = payload["family_id"]
    jti_hash = hash_token(jti)

    # Family already revoked (prior theft response, logout, or new login elsewhere)
    if TokenCache.is_family_revoked(family_id):
        _clear_refresh_cookie(response)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session revoked - please log in again")

    user_for_audit = db.query(User).filter(User.id == user_id).first()

    def _handle_reuse(source: str):
        """Theft response: revoke the whole family and audit it."""
        logger.warning(
            f"Refresh token reuse detected ({source}) for user_id={user_id}, "
            f"family={family_id} - revoking family"
        )
        AuditLogger.log(
            db=db,
            user_id=user_id,
            username=user_for_audit.username if user_for_audit else "unknown",
            user_role=user_for_audit.role.value if user_for_audit else "unknown",
            action=AuditActions.REFRESH_TOKEN_REUSE_DETECTED,
            details=(
                f"Refresh token reuse detected ({source}) from IP: "
                f"{client_ip(request)} - all sessions revoked"
            ),
            severity=AuditSeverity.CRITICAL,
            request=request,
            ip_address=client_ip(request),
        )
        _revoke_refresh_family(db, family_id)
        _clear_refresh_cookie(response)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session revoked - please log in again",
        )

    # REUSE DETECTION (fast path): token already consumed by an earlier
    # rotation, according to the cache tombstone.
    if TokenCache.was_refresh_used(jti):
        _handle_reuse("cache tombstone")

    cached_family = TokenCache.get_refresh_family(jti)

    if cached_family is not None:
        # A whitelisted jti must belong to the family its own JWT claims.
        # A mismatch means the token body was altered, or a jti was
        # replayed across families -- neither is legitimate.
        if cached_family != family_id:
            _handle_reuse("family mismatch")
    else:
        # Cache miss (e.g. process restarted) -- fall back to the DB record.
        db_token = db.query(RefreshToken).filter(RefreshToken.jti_hash == jti_hash).first()

        if db_token and db_token.is_used:
            # This is the SAME reuse signal as the cache tombstone above,
            # and it previously fell through to a plain 401 that left the
            # rest of the family working. Because the tombstone lives only
            # in the token cache, an in-memory cache (USE_REDIS=false) loses
            # it on every restart -- so after a restart a stolen token was
            # rejected but the theft was neither responded to nor recorded.
            # The DB flag is durable, so treat it identically.
            _handle_reuse("database is_used flag")

        if db_token and db_token.family_id != family_id:
            _handle_reuse("family mismatch (database)")

        if not db_token or db_token.is_revoked or db_token.expires_at < datetime.utcnow():
            _clear_refresh_cookie(response)
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired refresh token")

    user = db.query(User).filter(User.id == user_id, User.is_active == True).first()
    if not user:
        _clear_refresh_cookie(response)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found or inactive")

    # Current active session for this user (access tokens carry the DB
    # session_token, which the refresh flow must also thread through)
    user_session = db.query(UserSession).filter(
        UserSession.user_id == user_id,
        UserSession.is_revoked == False,
    ).order_by(UserSession.created_at.desc()).first()
    if not user_session or user_session.expires_at < datetime.utcnow():
        _clear_refresh_cookie(response)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session expired - please log in again")

    # --- Rotate: consume the old refresh token, issue a new one in the same family ---
    TokenCache.consume_refresh_jti(jti)
    # Tombstone the used jti for the same duration a refresh token can live,
    # so reuse is detectable for the full window an attacker could exploit.
    tombstone_ttl = 60 * 60 * 24 * settings.REFRESH_TOKEN_EXPIRE_DAYS
    TokenCache.mark_refresh_used(jti, ttl_seconds=tombstone_ttl)
    db.query(RefreshToken).filter(RefreshToken.jti_hash == jti_hash).update({"is_used": True})
    db.commit()

    new_refresh_token, new_refresh_expires = _issue_refresh_token(
        db, user_id, request, family_id=family_id, rotated_from_hash=jti_hash
    )
    _set_refresh_cookie(response, new_refresh_token, new_refresh_expires)

    # Slide the session window forward on a successful refresh, capped by
    # the refresh token's own expiry.
    #
    # Without this the refresh mechanism could never outlive one session:
    # UserSession.expires_at was fixed at login + SESSION_DURATION_HOURS
    # and the check above hard-fails once it passes, so a refresh token
    # valid for REFRESH_TOKEN_EXPIRE_DAYS days became unusable after
    # SESSION_DURATION_HOURS hours and the user was forced to log in again
    # anyway. Refreshing is a proof of continued activity, so extending the
    # session is the point of the exchange -- and REFRESH_TOKEN_EXPIRE_DAYS
    # remains the hard ceiling on how long a login can be kept alive.
    user_session.expires_at = min(
        datetime.utcnow() + timedelta(hours=settings.SESSION_DURATION_HOURS),
        new_refresh_expires,
    )
    db.commit()

    new_access_token, _, _ = create_access_token(user_id, user_session.session_token)

    return RefreshResponse(
        access_token=new_access_token,
        expires_in=settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
    )


@router.post("/logout", response_model=MessageResponse)
async def logout(
    request: Request,
    response: Response,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    refresh_token: Optional[str] = Cookie(default=None, alias="refresh_token"),
):
    """Logout current user - revoke session, refresh token family, and
    blacklist the current access token so it stops working immediately."""
    try:
        # Blacklist this specific access token's jti immediately
        auth_header = request.headers.get("authorization", "")
        if auth_header.lower().startswith("bearer "):
            from app.utils.security import decode_access_token
            access_payload = decode_access_token(auth_header.split(" ", 1)[1])
            if access_payload and access_payload.get("jti"):
                # exp is a UTC epoch timestamp; use utcfromtimestamp (not
                # fromtimestamp, which assumes local time) to compute the
                # remaining TTL correctly regardless of server timezone.
                remaining = (datetime.utcfromtimestamp(access_payload["exp"]) - datetime.utcnow()).total_seconds()
                TokenCache.blacklist_access_jti(access_payload["jti"], ttl_seconds=max(int(remaining), 1))

        # Log logout activity
        AuditLogger.log(
            db=db,
            user_id=current_user.id,
            username=current_user.username,
            user_role=current_user.role.value,
            action=AuditActions.LOGOUT,
            details=f"User {current_user.username} logged out from IP: {client_ip(request)}",
            request=request
        )

        db.query(UserSession).filter(
            UserSession.user_id == current_user.id,
            UserSession.is_revoked == False
        ).update({"is_revoked": True})
        db.commit()

        # Revoke the refresh token family this device belongs to
        if refresh_token:
            payload = decode_refresh_token(refresh_token)
            if payload:
                _revoke_refresh_family(db, payload["family_id"])
        _clear_refresh_cookie(response)

        return MessageResponse(
            message="Successfully logged out",
            success=True
        )
    except Exception as e:
        print(f"Logout error: {e}")
        _clear_refresh_cookie(response)
        return MessageResponse(
            message="Successfully logged out",
            success=True
        )


@router.post("/change-password", response_model=MessageResponse)
async def change_password(
    password_data: ChangePassword,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Change user password with detailed audit logging"""
    logger.info(f"=" * 50)
    logger.info(f"Password change request for user: {current_user.username}")
    logger.info(f"Request from IP: {client_ip(request)}")

    user = db.query(User).filter(User.id == current_user.id).first()
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")

    # Verify current password
    if not verify_password(password_data.current_password, user.hashed_password):
        # Log failed password change attempt
        AuditLogger.log(
            db=db,
            user_id=user.id,
            username=user.username,
            user_role=user.role.value,
            action="PASSWORD_CHANGE_FAILED",
            entity_type="USER",
            entity_id=user.id,
            details=f"Failed password change attempt for user {user.username} - incorrect current password from IP: {client_ip(request)}",
            request=request
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Current password is incorrect"
        )

    # The Pydantic model already applied the structural policy; this adds
    # the identity-aware checks, which need the User row.
    password_problem = check_password(
        password_data.new_password,
        username=user.username,
        first_name=user.first_name,
        last_name=user.last_name,
    )
    if password_problem:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=password_problem,
        )

    # Keep the old hash in memory only, for the rollback path below. It is
    # deliberately never written to the audit record.
    old_hash = user.hashed_password

    # Hash new password
    new_hashed_password = get_password_hash(password_data.new_password)
    user.hashed_password = new_hashed_password

    try:
        db.flush()
        db.commit()
        db.refresh(user)

        # Prepare audit details
        audit_details = {
            "user_id": user.id,
            "username": user.username,
            "ip_address": client_ip(request),
            "user_agent": request.headers.get("user-agent", "")[:100]
        }

        # Log successful password change with detailed info
        AuditLogger.log(
            db=db,
            user_id=user.id,
            username=user.username,
            user_role=user.role.value,
            action=AuditActions.PASSWORD_CHANGE,
            entity_type="USER",
            entity_id=user.id,
            # No hash material of any kind -- see the note above.
            old_value="[redacted]",
            new_value="[redacted]",
            details=json.dumps(audit_details, indent=2),
            request=request
        )

        logger.info(f"Password changed successfully for user: {user.username}")

    except Exception as e:
        db.rollback()
        # Logged server-side; the client gets no driver/SQL detail back.
        logger.exception(f"Password update failed for user {user.username}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to update password. Please try again."
        )

    # Verify the new password works
    test_verify = verify_password(password_data.new_password, user.hashed_password)
    if not test_verify:
        logger.error("CRITICAL: New password verification failed after update!")
        try:
            user.hashed_password = old_hash
            db.commit()
            logger.info("Rolled back password change")
        except Exception as rollback_error:
            db.rollback()
            logger.critical(
                f"Password rollback FAILED for user {user.username} - "
                f"account may be left with an unusable password hash: {rollback_error}"
            )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Password hash verification failed - please try again"
        )

    # Revoke all sessions AND all refresh-token families to force full
    # re-login everywhere -- a stale refresh token must not be able to
    # silently mint fresh access tokens after a password change.
    try:
        session_count = db.query(UserSession).filter(
            UserSession.user_id == user.id,
            UserSession.is_revoked == False
        ).update({"is_revoked": True})
        db.commit()
        logger.info(f"Revoked {session_count} active sessions for user: {user.username}")

        families = [
            r.family_id for r in db.query(RefreshToken.family_id).filter(
                RefreshToken.user_id == user.id,
                RefreshToken.is_revoked == False,
            ).distinct()
        ]
        for fam in families:
            _revoke_refresh_family(db, fam)
        logger.info(f"Revoked {len(families)} refresh-token families for user: {user.username}")
    except Exception as e:
        logger.error(f"Error revoking sessions: {e}")

    logger.info(f"=" * 50)

    return MessageResponse(
        message="Password changed successfully. Please login again.",
        success=True
    )


@router.get("/me", response_model=UserResponse)
async def get_me(current_user: User = Depends(get_current_user)):
    """Get current user info"""
    return UserResponse(
        id=current_user.id,
        username=current_user.username,
        first_name=current_user.first_name,
        last_name=current_user.last_name,
        epf_no=current_user.epf_no,
        full_name=current_user.full_name,
        role=current_user.role,
        is_active=current_user.is_active,
        created_at=current_user.created_at,
        last_login=current_user.last_login
    )


@router.get("/sessions", response_model=dict)
async def get_user_sessions(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Get current user's active sessions (for debugging)"""
    sessions = db.query(UserSession).filter(
        UserSession.user_id == current_user.id,
        UserSession.is_revoked == False,
        UserSession.expires_at > datetime.utcnow()
    ).all()

    return {
        "active_sessions": len(sessions),
        "sessions": [
            {
                "id": s.id,
                "ip_address": s.ip_address,
                "expires_at": s.expires_at.isoformat(),
                "created_at": s.created_at.isoformat()
            } for s in sessions
        ]
    }