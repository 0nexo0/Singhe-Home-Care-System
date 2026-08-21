# backend/app/utils/cache.py
"""
Token cache used to defend against JWT replay/injection:

- Refresh-token whitelist: jti -> family_id, TTL-matched to the token's own
  expiry. A refresh token is only accepted if its jti is still whitelisted.
- Access-token blacklist: jti -> revoked, so logout / password-change /
  family-revocation take effect immediately instead of waiting for the
  (short-lived) access token to expire naturally.
- Family revocation set: if a refresh token is reused after being rotated
  out, that's a signal of theft -- the whole family is revoked at once so
  every descendant token (and the stolen one) stops working.

Backed by Redis when settings.USE_REDIS is True and a server is reachable.
Falls back to an in-process dict otherwise, so the app still runs correctly
on a single instance without Redis configured -- just without cross-process
sharing. Swap to Redis later by setting USE_REDIS=true; no calling code
needs to change.
"""
import time
import threading
from typing import Optional

from app.config import settings

_redis_client = None
if settings.USE_REDIS:
    try:
        import redis  # type: ignore
        _redis_client = redis.Redis.from_url(settings.REDIS_URL, decode_responses=True)
        _redis_client.ping()
        print("Token cache: connected to Redis at", settings.REDIS_URL)
    except Exception as e:
        print(f"WARNING: USE_REDIS is set but Redis is unreachable ({e}). "
              f"Falling back to in-memory token cache.")
        _redis_client = None


class _InMemoryCache:
    """Simple TTL-aware dict cache. Thread-safe, single-process only."""

    def __init__(self):
        self._store: dict[str, tuple[str, Optional[float]]] = {}
        self._lock = threading.Lock()

    def _purge_expired(self):
        now = time.time()
        expired = [k for k, (_, exp) in self._store.items() if exp is not None and exp < now]
        for k in expired:
            self._store.pop(k, None)

    def set(self, key: str, value: str, ttl_seconds: Optional[int] = None):
        with self._lock:
            expires_at = (time.time() + ttl_seconds) if ttl_seconds else None
            self._store[key] = (value, expires_at)

    def get(self, key: str) -> Optional[str]:
        with self._lock:
            self._purge_expired()
            entry = self._store.get(key)
            if entry is None:
                return None
            return entry[0]

    def delete(self, key: str):
        with self._lock:
            self._store.pop(key, None)

    def exists(self, key: str) -> bool:
        return self.get(key) is not None

    def scan_prefix(self, prefix: str) -> list[str]:
        with self._lock:
            self._purge_expired()
            return [k for k in self._store.keys() if k.startswith(prefix)]

    def incr(self, key: str, ttl_seconds: Optional[int] = None) -> int:
        """Atomically increment a counter, seeding its TTL on first use."""
        with self._lock:
            self._purge_expired()
            entry = self._store.get(key)
            if entry is None:
                value, expires_at = 1, (time.time() + ttl_seconds) if ttl_seconds else None
            else:
                # Keep the ORIGINAL expiry so a burst of attempts cannot keep
                # pushing the window out (or reset it) -- the counter must
                # expire a fixed time after the FIRST failure.
                value = int(entry[0]) + 1
                expires_at = entry[1]
            self._store[key] = (str(value), expires_at)
            return value

    def ttl(self, key: str) -> int:
        """Seconds until `key` expires; 0 if absent or already expired."""
        with self._lock:
            entry = self._store.get(key)
            if entry is None or entry[1] is None:
                return 0
            return max(0, int(entry[1] - time.time()))


_memory_cache = _InMemoryCache()


class TokenCache:
    """Unified interface used by auth code, regardless of backend."""

    # ---- generic key/value with TTL ----
    @staticmethod
    def set(key: str, value: str, ttl_seconds: Optional[int] = None):
        if _redis_client:
            _redis_client.set(key, value, ex=ttl_seconds)
        else:
            _memory_cache.set(key, value, ttl_seconds)

    @staticmethod
    def get(key: str) -> Optional[str]:
        if _redis_client:
            return _redis_client.get(key)
        return _memory_cache.get(key)

    @staticmethod
    def delete(key: str):
        if _redis_client:
            _redis_client.delete(key)
        else:
            _memory_cache.delete(key)

    @staticmethod
    def exists(key: str) -> bool:
        if _redis_client:
            return bool(_redis_client.exists(key))
        return _memory_cache.exists(key)

    @staticmethod
    def keys_with_prefix(prefix: str) -> list:
        if _redis_client:
            return list(_redis_client.scan_iter(match=f"{prefix}*"))
        return _memory_cache.scan_prefix(prefix)

    @staticmethod
    def incr(key: str, ttl_seconds: Optional[int] = None) -> int:
        """
        Atomically increment a counter and return its new value.

        Used by the login throttle, where a read-modify-write would let two
        concurrent failed logins both read the same count and undercount the
        attempts -- exactly the race an attacker parallelising a password
        spray would benefit from. Redis INCR is atomic server-side; the
        in-memory fallback increments under its lock.
        """
        if _redis_client:
            pipe = _redis_client.pipeline()
            pipe.incr(key)
            if ttl_seconds:
                # NX: only set the TTL if the key has none yet, so the window
                # is measured from the first failure, not the latest one.
                pipe.expire(key, ttl_seconds, nx=True)
            return int(pipe.execute()[0])
        return _memory_cache.incr(key, ttl_seconds)

    @staticmethod
    def ttl(key: str) -> int:
        """Seconds remaining before `key` expires (0 if absent/no expiry)."""
        if _redis_client:
            remaining = _redis_client.ttl(key)
            return max(0, int(remaining)) if remaining and remaining > 0 else 0
        return _memory_cache.ttl(key)

    # ---- domain-specific helpers ----

    @staticmethod
    def whitelist_refresh_jti(jti: str, family_id: str, ttl_seconds: int):
        """Mark a refresh token jti as valid/unused, tied to its family."""
        TokenCache.set(f"refresh:active:{jti}", family_id, ttl_seconds)

    @staticmethod
    def get_refresh_family(jti: str) -> Optional[str]:
        return TokenCache.get(f"refresh:active:{jti}")

    @staticmethod
    def consume_refresh_jti(jti: str):
        """Remove a refresh jti from the whitelist once it's been rotated
        (used). If it's presented again after this, it's a replay."""
        TokenCache.delete(f"refresh:active:{jti}")

    @staticmethod
    def mark_refresh_used(jti: str, ttl_seconds: int):
        """Tombstone a consumed jti so we can positively detect reuse
        (vs. an unknown/garbage token) and tell the two cases apart."""
        TokenCache.set(f"refresh:used:{jti}", "1", ttl_seconds)

    @staticmethod
    def was_refresh_used(jti: str) -> bool:
        return TokenCache.exists(f"refresh:used:{jti}")

    @staticmethod
    def revoke_family(family_id: str, ttl_seconds: int):
        """Blacklist an entire refresh-token family (theft response)."""
        TokenCache.set(f"refresh:family_revoked:{family_id}", "1", ttl_seconds)

    @staticmethod
    def is_family_revoked(family_id: str) -> bool:
        return TokenCache.exists(f"refresh:family_revoked:{family_id}")

    @staticmethod
    def blacklist_access_jti(jti: str, ttl_seconds: int):
        """Force-invalidate an access token before its natural expiry
        (logout, password change, theft response)."""
        TokenCache.set(f"access:blacklist:{jti}", "1", ttl_seconds)

    @staticmethod
    def is_access_blacklisted(jti: str) -> bool:
        return TokenCache.exists(f"access:blacklist:{jti}")
