# backend/app/utils/security.py
from datetime import datetime, timedelta
from jose import jwt, JWTError
import hashlib
import secrets
import uuid
from typing import Optional
import logging
import bcrypt

from app.config import settings

logger = logging.getLogger(__name__)

# bcrypt is used directly rather than through passlib's CryptContext.
# passlib 1.7.4 is unmaintained and its bcrypt backend is broken against
# bcrypt >= 4.1 (it reads the removed `bcrypt.__about__.__version__`) --
# on bcrypt 5.x every CryptContext.hash()/verify() call raised and fell
# through to a fallback path, which meant a wasted exception + WARNING log
# on *every single login*. Calling bcrypt directly produces byte-identical
# hashes ($2b$ with the same cost), so existing stored hashes keep working.
BCRYPT_ROUNDS = settings.BCRYPT_ROUNDS

# bcrypt only ever considers the first 72 bytes of a password and raises
# outright on anything longer, so long passwords are truncated to that
# boundary consistently on both the hash and verify sides.
_BCRYPT_MAX_BYTES = 72


def _to_bcrypt_bytes(password: str) -> bytes:
    """Encode a password for bcrypt, truncated to the 72-byte limit."""
    return password.encode("utf-8")[:_BCRYPT_MAX_BYTES]


def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Verify a plain password against a stored bcrypt hash."""
    if not plain_password or not hashed_password:
        return False
    try:
        return bcrypt.checkpw(
            _to_bcrypt_bytes(plain_password),
            hashed_password.encode("utf-8"),
        )
    except (ValueError, TypeError) as e:
        # Malformed/corrupt stored hash -- treat as a failed login rather
        # than a 500, but log it because it means bad data in the DB.
        logger.error(f"Password verification failed (malformed hash?): {e}")
        return False


# A real bcrypt hash of a fixed throwaway string, used to spend the same
# CPU time when a login names a user that does not exist. Computed once at
# import so the per-request cost matches a genuine verify.
_DUMMY_HASH = bcrypt.hashpw(b"dummy-password-for-timing-equalisation",
                            bcrypt.gensalt(rounds=BCRYPT_ROUNDS))


def dummy_verify(password: str) -> bool:
    """
    Burn the same work a real verify would, then always fail.

    Called on the "unknown username" path so that path takes as long as a
    known-username path. Without it, response time alone reveals which
    usernames exist -- the expensive bcrypt comparison only ran when a user
    row was found.
    """
    try:
        bcrypt.checkpw(_to_bcrypt_bytes(password), _DUMMY_HASH)
    except (ValueError, TypeError):
        pass
    return False


def get_password_hash(password: str) -> str:
    """Hash a password using bcrypt."""
    salt = bcrypt.gensalt(rounds=BCRYPT_ROUNDS)
    return bcrypt.hashpw(_to_bcrypt_bytes(password), salt).decode("utf-8")


def generate_session_token() -> str:
    """Generate secure session token"""
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    """One-way hash of an opaque token/jti for safe storage/comparison in
    the DB (so a DB leak doesn't hand out live, reusable refresh tokens)."""
    return hashlib.sha256(token.encode()).hexdigest()


# ==================== ACCESS TOKENS ====================

def create_access_token(user_id: int, session_token: str) -> tuple[str, str, datetime]:
    """
    Create a short-lived JWT access token.

    Returns (token, jti, expires_at). The jti is returned separately so
    callers can blacklist this specific token on logout/revocation without
    re-decoding it.
    """
    jti = str(uuid.uuid4())
    now = datetime.utcnow()
    expire = now + timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    payload = {
        "sub": str(user_id),
        "session_token": session_token,
        "type": "access",
        "jti": jti,
        "iss": settings.JWT_ISSUER,
        "aud": settings.JWT_AUDIENCE,
        "exp": expire,
        "iat": now,
    }
    token = jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.ALGORITHM)
    return token, jti, expire


def decode_access_token(token: str) -> Optional[dict]:
    """
    Decode + verify a JWT access token.

    - Restricts to the exact expected algorithm (blocks alg-confusion /
      'alg: none' style forgery -- python-jose only accepts algorithms in
      this list, ignoring whatever `alg` the token header itself claims).
    - Verifies issuer/audience so a token minted for a different purpose
      can't be replayed here.
    - Verifies `type == "access"` so a refresh token can't be handed to an
      endpoint expecting an access token (a classic token-confusion/
      injection vector when both token types share one decode path).
    """
    try:
        payload = jwt.decode(
            token,
            settings.SECRET_KEY,
            algorithms=[settings.ALGORITHM],
            audience=settings.JWT_AUDIENCE,
            issuer=settings.JWT_ISSUER,
        )
        if payload.get("type") != "access":
            logger.warning("Rejected token: wrong type for access-token endpoint")
            return None
        return payload
    except JWTError as e:
        logger.info(f"Access token decode/verify failed: {e}")
        return None


# ==================== REFRESH TOKENS ====================

def create_refresh_token(user_id: int, family_id: Optional[str] = None) -> tuple[str, str, str, datetime]:
    """
    Create a long-lived JWT refresh token, signed with the SEPARATE
    REFRESH_SECRET_KEY.

    `family_id` groups every refresh token descended from one login. Pass
    the existing family_id when rotating; omit it on initial login to start
    a new family. Returns (token, jti, family_id, expires_at).
    """
    jti = str(uuid.uuid4())
    family_id = family_id or str(uuid.uuid4())
    now = datetime.utcnow()
    expire = now + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS)
    payload = {
        "sub": str(user_id),
        "type": "refresh",
        "jti": jti,
        "family_id": family_id,
        "iss": settings.JWT_ISSUER,
        "aud": settings.JWT_AUDIENCE,
        "exp": expire,
        "iat": now,
    }
    token = jwt.encode(payload, settings.REFRESH_SECRET_KEY, algorithm=settings.ALGORITHM)
    return token, jti, family_id, expire


def decode_refresh_token(token: str) -> Optional[dict]:
    """
    Decode + verify a JWT refresh token. Same hardening as the access
    token decoder, but with the independent REFRESH_SECRET_KEY and
    `type == "refresh"` check -- an access token cannot be used here even
    if somehow signed correctly, because it was signed with a different key.
    """
    try:
        payload = jwt.decode(
            token,
            settings.REFRESH_SECRET_KEY,
            algorithms=[settings.ALGORITHM],
            audience=settings.JWT_AUDIENCE,
            issuer=settings.JWT_ISSUER,
        )
        if payload.get("type") != "refresh":
            logger.warning("Rejected token: wrong type for refresh-token endpoint")
            return None
        return payload
    except JWTError as e:
        logger.info(f"Refresh token decode/verify failed: {e}")
        return None


def token_expiry_to_datetime(exp) -> Optional[datetime]:
    """
    Convert a JWT `exp` claim (a UTC epoch timestamp) into a naive UTC
    datetime comparable with datetime.utcnow().

    datetime.fromtimestamp() interprets the epoch in the server's LOCAL
    timezone, so on any host not set to UTC it produced a shifted value --
    e.g. at UTC+05:30 an already-expired token still looked valid for
    another 5.5 hours. utcfromtimestamp() is the correct pairing.
    """
    if exp is None:
        return None
    try:
        return datetime.utcfromtimestamp(float(exp))
    except (TypeError, ValueError, OSError, OverflowError):
        return None
