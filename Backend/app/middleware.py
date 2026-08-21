# backend/app/middleware.py
"""
Response-level security middleware.

The API previously returned no security headers at all, and echoed
unhandled exception text to clients.
"""
import logging
import uuid

from fastapi import Request, status
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

from app.config import settings

logger = logging.getLogger(__name__)

# Paths whose responses carry credentials or personal data and must never
# be written to a shared/browser cache.
_NO_STORE_PREFIXES = ("/api/auth", "/api/users", "/api/audit-logs", "/api/visits")


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """
    Adds the standard hardening headers to every response.

    This is a JSON API, not an HTML app, so the CSP is the restrictive
    "this document should never be rendered or load anything" policy rather
    than a page policy -- it matters because a browser asked to render an
    API response directly (or an error page) should not be able to execute
    anything. The frontend is served separately and needs its own CSP at
    the web-server layer.
    """

    async def dispatch(self, request: Request, call_next):
        response = await call_next(request)

        # Stop content-type sniffing turning a JSON body into script.
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        # No API response has any business being framed.
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        )
        # Do not leak the API path (which can contain record ids) to third
        # parties via the Referer header.
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault(
            "Permissions-Policy",
            "geolocation=(), microphone=(), camera=(), payment=(), usb=(), interest-cohort=()",
        )
        response.headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
        response.headers.setdefault("Cross-Origin-Resource-Policy", "same-site")

        if settings.ENABLE_HSTS:
            response.headers.setdefault(
                "Strict-Transport-Security",
                f"max-age={settings.HSTS_MAX_AGE}; includeSubDomains",
            )

        # Access tokens, user records, audit logs and patient data must not
        # sit in an intermediary cache or the browser's back/forward cache.
        if request.url.path.startswith(_NO_STORE_PREFIXES):
            response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
            response.headers["Pragma"] = "no-cache"

        # Never advertise the server/framework version.
        if "server" in response.headers:
            del response.headers["server"]

        return response


async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """
    Return an opaque 500 and keep the detail server-side.

    An unhandled exception used to surface through FastAPI's default
    handler; several endpoints also did `detail=f"...: {str(e)}"`
    explicitly. Exception text from SQLAlchemy or requests routinely
    contains the failing SQL, the database DSN, or internal hostnames, all
    of which is a free map of the system for anyone probing it.

    The correlation id lets an operator find the real traceback in the
    server log from the id the user reports.
    """
    correlation_id = uuid.uuid4().hex[:12]
    logger.exception(
        f"Unhandled exception [{correlation_id}] on "
        f"{request.method} {request.url.path}: {exc}"
    )
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={
            "detail": "An internal error occurred. "
                      "Quote this reference if you contact support.",
            "reference": correlation_id,
        },
    )
