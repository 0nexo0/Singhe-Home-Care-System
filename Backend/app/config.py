# backend/app/config.py
from typing import Optional, List
import os
import sys
from dotenv import load_dotenv

# This codebase prints and logs emoji ("🚀 Application starting up...") all
# over the place. On Windows, stdout defaults to the legacy ANSI code page
# (cp1252) whenever it is not an interactive UTF-8 console -- e.g. when
# output is redirected to a file or captured by a process manager -- and
# printing an emoji there raises UnicodeEncodeError. That killed
# `python websocket_server.py` outright on the very first banner line,
# before the server ever bound its port. Reconfiguring the streams to
# UTF-8 here (config is imported by every entry point) makes those writes
# safe; errors="replace" keeps an exotic character from ever being fatal.
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError, OSError):
        # Not a reconfigurable text stream (already wrapped, or detached).
        pass

# Load environment variables
load_dotenv()

class Settings:
    # Database
    DATABASE_URL: str = os.getenv("DATABASE_URL")
    
    # Security
    SECRET_KEY: str = os.getenv("SECRET_KEY")
    ALGORITHM: str = "HS256"
    BCRYPT_ROUNDS: int = 12

    # Minimum password length. Raised from the previous hard-coded 8:
    # with a digit and a symbol required, an 8-character minimum is
    # satisfied by "Passw0rd!" -- length is the property that actually
    # resists offline cracking. Configurable so the floor can be adjusted
    # without editing code, but do not set it below 8.
    PASSWORD_MIN_LENGTH: int = max(8, int(os.getenv("PASSWORD_MIN_LENGTH", "12")))

    # Separate signing secret for refresh tokens. Deliberately different from
    # SECRET_KEY (used for access tokens) so a leak of one key doesn't let an
    # attacker forge the other token type. Falls back to SECRET_KEY + a fixed
    # suffix only if not explicitly set, so existing .env files don't break
    # on upgrade -- but you should set REFRESH_SECRET_KEY explicitly in prod.
    REFRESH_SECRET_KEY: str = os.getenv("REFRESH_SECRET_KEY") or None

    # Token lifetimes
    ACCESS_TOKEN_EXPIRE_MINUTES: int = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", "15"))
    REFRESH_TOKEN_EXPIRE_DAYS: int = int(os.getenv("REFRESH_TOKEN_EXPIRE_DAYS", "7"))

    # Claims bound into every token and re-checked on decode, so a token
    # minted for a different purpose/app can't be replayed here.
    JWT_ISSUER: str = os.getenv("JWT_ISSUER", "singhe-home-care")
    JWT_AUDIENCE: str = os.getenv("JWT_AUDIENCE", "singhe-home-care-api")

    # Refresh token cookie
    REFRESH_COOKIE_NAME: str = "refresh_token"
    REFRESH_COOKIE_SECURE: bool = os.getenv("REFRESH_COOKIE_SECURE", "True").lower() == "true"
    REFRESH_COOKIE_SAMESITE: str = os.getenv("REFRESH_COOKIE_SAMESITE", "strict")
    REFRESH_COOKIE_PATH: str = "/api/auth"

    # Shared secret the backend uses to authenticate its own calls to the
    # internal websocket_server.py broadcast endpoints (service-to-service,
    # never sent to browsers). Must be set in .env in every environment.
    INTERNAL_SERVICE_SECRET: str = os.getenv("INTERNAL_SERVICE_SECRET", "")
    
    # Session
    SESSION_DURATION_HOURS: int = int(os.getenv("SESSION_DURATION_HOURS", "2"))
    SESSION_CHECK_INTERVAL: int = 300

    # ---- Login brute-force throttle (see app/utils/throttle.py) ----
    LOGIN_THROTTLE_ENABLED: bool = os.getenv("LOGIN_THROTTLE_ENABLED", "True").lower() == "true"
    # Failures tolerated within LOGIN_FAIL_WINDOW_SECONDS before a lockout.
    LOGIN_MAX_ATTEMPTS_PER_USER: int = int(os.getenv("LOGIN_MAX_ATTEMPTS_PER_USER", "5"))
    # Higher, because a whole office can share one NAT address.
    LOGIN_MAX_ATTEMPTS_PER_IP: int = int(os.getenv("LOGIN_MAX_ATTEMPTS_PER_IP", "20"))
    LOGIN_FAIL_WINDOW_SECONDS: int = int(os.getenv("LOGIN_FAIL_WINDOW_SECONDS", "900"))    # 15 min
    LOGIN_LOCKOUT_SECONDS: int = int(os.getenv("LOGIN_LOCKOUT_SECONDS", "900"))            # 15 min

    # Number of reverse proxies in front of this app. 0 means X-Forwarded-For
    # is IGNORED -- the header is attacker-controlled, so trusting it without
    # a known proxy depth lets anyone forge their source address and evade
    # the per-IP throttle. Set this to the real hop count in production.
    TRUSTED_PROXY_COUNT: int = int(os.getenv("TRUSTED_PROXY_COUNT", "0"))

    # Send HSTS. Only enable where the site is actually served over HTTPS --
    # sending it from a plain-HTTP origin pins browsers to a scheme that
    # does not work.
    ENABLE_HSTS: bool = os.getenv("ENABLE_HSTS", "True").lower() == "true"
    HSTS_MAX_AGE: int = int(os.getenv("HSTS_MAX_AGE", str(60 * 60 * 24 * 365)))

    # Explicit opt-in required for anything that weakens authentication.
    # Defaults to False so a stray env var cannot silently disable checks.
    ALLOW_INSECURE_DEV_AUTH: bool = os.getenv("ALLOW_INSECURE_DEV_AUTH", "False").lower() == "true"
    
    # Redis
    REDIS_URL: str = os.getenv("REDIS_URL", "redis://localhost:6379/0")
    USE_REDIS: bool = os.getenv("USE_REDIS", "False").lower() == "true"
    
    # CORS
    BACKEND_CORS_ORIGINS: List[str] = os.getenv("BACKEND_CORS_ORIGINS", "http://localhost:3000,http://localhost:5173,http://localhost:5174").split(",")

    # Host header allow-list (TrustedHostMiddleware). Defaults to ["*"],
    # which disables the check, so existing deployments keep working -- set
    # ALLOWED_HOSTS in .env to turn on Host-header validation.
    ALLOWED_HOSTS: List[str] = [
        h.strip() for h in os.getenv("ALLOWED_HOSTS", "*").split(",") if h.strip()
    ]

settings = Settings()

# Fail fast rather than silently starting with a None SECRET_KEY (which would
# make JWTs trivially forgeable/unverifiable) or no DATABASE_URL.
if not settings.SECRET_KEY:
    raise RuntimeError("SECRET_KEY is not set - refusing to start. Set it in .env")
if not settings.DATABASE_URL:
    raise RuntimeError("DATABASE_URL is not set - refusing to start. Set it in .env")

# A short or placeholder SECRET_KEY is barely better than no key at all --
# HS256 tokens signed with a guessable secret can be forged offline, which
# would let anyone mint an admin token. Enforce a floor, and reject the
# well-known placeholder values that get copied out of tutorials.
_WEAK_SECRETS = {
    "secret", "secretkey", "secret_key", "changeme", "change_me", "please_change",
    "your-secret-key", "your_secret_key", "supersecret", "super_secret",
    "test", "testing", "dev", "development", "password", "admin",
}
_MIN_SECRET_LENGTH = 32


def _reject_weak_secret(name: str, value: str) -> None:
    if len(value) < _MIN_SECRET_LENGTH:
        raise RuntimeError(
            f"{name} is only {len(value)} characters - refusing to start. "
            f"Use at least {_MIN_SECRET_LENGTH} random characters "
            f"(python -c \"import secrets; print(secrets.token_hex(32))\")."
        )
    if value.strip().lower() in _WEAK_SECRETS:
        raise RuntimeError(
            f"{name} is a well-known placeholder value - refusing to start. "
            f"Generate a real random secret."
        )


_reject_weak_secret("SECRET_KEY", settings.SECRET_KEY)

# REFRESH_SECRET_KEY must differ from SECRET_KEY (that's the whole point of
# having two of them -- an access-token secret leak shouldn't let someone
# forge refresh tokens too). Derive a safe fallback if not explicitly set,
# but warn loudly so it gets fixed in .env.
if not settings.REFRESH_SECRET_KEY:
    import hashlib
    settings.REFRESH_SECRET_KEY = hashlib.sha256(
        (settings.SECRET_KEY + "::refresh").encode()
    ).hexdigest()
    print(
        "WARNING: REFRESH_SECRET_KEY not set in .env -- derived automatically "
        "from SECRET_KEY. Set an independent REFRESH_SECRET_KEY in production."
    )
elif settings.REFRESH_SECRET_KEY == settings.SECRET_KEY:
    raise RuntimeError(
        "REFRESH_SECRET_KEY must not be the same as SECRET_KEY - "
        "generate a separate random secret for it."
    )
else:
    _reject_weak_secret("REFRESH_SECRET_KEY", settings.REFRESH_SECRET_KEY)

# The internal service secret authenticates backend -> websocket_server
# broadcast calls. Empty means those endpoints accept anyone who can reach
# the port, so warn loudly rather than let it pass unnoticed.
if not settings.INTERNAL_SERVICE_SECRET:
    print(
        "WARNING: INTERNAL_SERVICE_SECRET is not set. The websocket server's "
        "/broadcast endpoints will reject every call, and real-time updates "
        "will not be delivered. Set the same value in both services' .env."
    )
elif len(settings.INTERNAL_SERVICE_SECRET) < _MIN_SECRET_LENGTH:
    print(
        f"WARNING: INTERNAL_SERVICE_SECRET is only "
        f"{len(settings.INTERNAL_SERVICE_SECRET)} characters; use at least "
        f"{_MIN_SECRET_LENGTH} random characters."
    )

# An access token that lives for hours cannot be meaningfully revoked when
# the token cache is process-local (USE_REDIS=false), because a restart
# empties the blacklist. Flag the combination rather than silently running
# with a 24-hour bearer token.
if settings.ACCESS_TOKEN_EXPIRE_MINUTES > 60:
    print(
        f"WARNING: ACCESS_TOKEN_EXPIRE_MINUTES={settings.ACCESS_TOKEN_EXPIRE_MINUTES} "
        f"({settings.ACCESS_TOKEN_EXPIRE_MINUTES / 60:.1f} hours). This design "
        f"expects a SHORT access token (15-30 min) refreshed via the rotating "
        f"refresh-token cookie; a long-lived one stays valid in an attacker's "
        f"hands for that whole window."
    )