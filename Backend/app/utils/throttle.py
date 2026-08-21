# backend/app/utils/throttle.py
"""
Brute-force / credential-stuffing throttle for the login endpoint.

There was previously no limit at all on `/api/auth/login`: an attacker
could try passwords as fast as the server would answer, against any
username, forever. Failed attempts were audit-logged but nothing acted on
them.

Two independent counters are kept, and either one can lock a request out:

* per-username -- stops a password spray against one account, no matter
  how many source addresses it comes from.
* per-IP       -- stops one host cycling through many usernames, which a
  username-only counter would never notice.

Counters live in TokenCache, so they are shared across workers when Redis
is configured and fall back to per-process memory otherwise. Both are
cleared on a successful login for that username.

The lockout is a fixed window rather than a permanent lock: a permanent
lock on a username is itself a denial-of-service vector, since anyone who
knows a username could keep a real user locked out indefinitely.
"""
from dataclasses import dataclass
from typing import Optional

from app.config import settings
from app.utils.cache import TokenCache


@dataclass(frozen=True)
class ThrottleDecision:
    """Result of a throttle check. `retry_after` is in seconds."""
    allowed: bool
    retry_after: int = 0
    scope: str = ""


def _user_key(username: str) -> str:
    # Usernames are matched case-insensitively by MySQL's collation, so
    # normalise here too -- otherwise "Admin" and "admin" would get
    # separate counters while hitting the same account.
    return f"login:fail:user:{(username or '').strip().lower()}"


def _ip_key(ip: str) -> str:
    return f"login:fail:ip:{ip or 'unknown'}"


def _lock_key(scope_key: str) -> str:
    return f"{scope_key}:locked"


def _check(scope_key: str, scope: str) -> Optional[ThrottleDecision]:
    if TokenCache.exists(_lock_key(scope_key)):
        # Report the real remaining time when we can; fall back to the full
        # window if the backend cannot tell us (never report 0, or a client
        # would immediately retry).
        return ThrottleDecision(
            allowed=False,
            retry_after=TokenCache.ttl(_lock_key(scope_key)) or settings.LOGIN_LOCKOUT_SECONDS,
            scope=scope,
        )
    return None


def check_login_allowed(username: str, ip: str) -> ThrottleDecision:
    """Called before verifying credentials. Cheap: two existence checks."""
    if not settings.LOGIN_THROTTLE_ENABLED:
        return ThrottleDecision(allowed=True)

    return (
        _check(_user_key(username), "username")
        or _check(_ip_key(ip), "ip")
        or ThrottleDecision(allowed=True)
    )


def _register(scope_key: str, limit: int) -> bool:
    """Increment one counter; lock the scope if it crossed its limit."""
    attempts = TokenCache.incr(scope_key, ttl_seconds=settings.LOGIN_FAIL_WINDOW_SECONDS)
    if attempts >= limit:
        TokenCache.set(_lock_key(scope_key), "1", settings.LOGIN_LOCKOUT_SECONDS)
        # Reset the counter so the next window starts clean once the lock
        # lapses, instead of re-locking on the very first later attempt.
        TokenCache.delete(scope_key)
        return True
    return False


def register_login_failure(username: str, ip: str) -> ThrottleDecision:
    """
    Record one failed login. Returns a decision describing whether this
    failure just tripped a lockout (so the caller can audit it).
    """
    if not settings.LOGIN_THROTTLE_ENABLED:
        return ThrottleDecision(allowed=True)

    locked_user = _register(_user_key(username), settings.LOGIN_MAX_ATTEMPTS_PER_USER)
    locked_ip = _register(_ip_key(ip), settings.LOGIN_MAX_ATTEMPTS_PER_IP)

    if locked_user or locked_ip:
        return ThrottleDecision(
            allowed=False,
            retry_after=settings.LOGIN_LOCKOUT_SECONDS,
            scope="username" if locked_user else "ip",
        )
    return ThrottleDecision(allowed=True)


def clear_login_failures(username: str, ip: str) -> None:
    """
    Called after a successful login.

    Only the username counter is cleared unconditionally. The IP counter is
    cleared too, which is the pragmatic choice for this deployment (agents
    share an office NAT address, so a few genuine typos across staff should
    not lock the whole office out once someone signs in successfully).
    """
    if not settings.LOGIN_THROTTLE_ENABLED:
        return
    for key in (_user_key(username), _ip_key(ip)):
        TokenCache.delete(key)
        TokenCache.delete(_lock_key(key))


def client_ip(request) -> str:
    """
    Best-effort client address for throttling and audit records.

    X-Forwarded-For is only honoured when TRUSTED_PROXY_COUNT > 0, because
    the header is client-supplied: trusting it unconditionally would let an
    attacker send a fresh spoofed value on every request and side-step the
    per-IP counter entirely. When proxies are declared, we index from the
    RIGHT so only the hop your own proxy appended is used.
    """
    direct = request.client.host if request.client else "unknown"

    hops = settings.TRUSTED_PROXY_COUNT
    if hops <= 0:
        return direct

    forwarded = request.headers.get("x-forwarded-for", "")
    chain = [part.strip() for part in forwarded.split(",") if part.strip()]
    if not chain:
        return direct

    index = len(chain) - hops
    return chain[index] if 0 <= index < len(chain) else chain[0]
