# backend/app/main.py
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from app.config import settings
from app.middleware import SecurityHeadersMiddleware, unhandled_exception_handler
from app.routers import auth, users, audit_logs, metabase, visits, analytics
from app.services.scheduler import start_scheduler, stop_scheduler
import logging

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """
    Application startup/shutdown.

    Replaces the @app.on_event("startup"/"shutdown") pair, which FastAPI
    has deprecated (and which emits a DeprecationWarning on every boot on
    the installed 0.136).
    """
    logger.info("🚀 Application starting up...")
    try:
        start_scheduler()
        logger.info("✅ Metabase auto-sync scheduler started")
    except Exception as e:
        logger.error(f"❌ Failed to start scheduler: {e}")

    yield

    logger.info("🛑 Application shutting down...")
    try:
        stop_scheduler()
        logger.info("✅ Metabase auto-sync scheduler stopped")
    except Exception as e:
        logger.error(f"❌ Error stopping scheduler: {e}")


app = FastAPI(
    title="Home Visit Management System API",
    description="Role-based user management for home visit system",
    version="1.0.0",
    lifespan=lifespan,
)

# CORS middleware.
# Origins are deduplicated: BACKEND_CORS_ORIGINS is a comma-split env var,
# so an entry that also appears in the hardcoded production list used to be
# sent twice in the allow-list. Values are stripped because "a, b" split on
# "," yields a leading space that never matches a real Origin header.
_configured_origins = [o.strip() for o in settings.BACKEND_CORS_ORIGINS if o.strip()]
_production_origins = [
    "http://hvs.claudeverse.com",
    "https://hvs.claudeverse.com",
    "https://hvsapi.claudeverse.com",
    "http://hvsapi.claudeverse.com",
]
ALLOWED_ORIGINS = list(dict.fromkeys(_configured_origins + _production_origins))

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    # Enumerated rather than "*". With allow_credentials=True the browser
    # already refuses a literal "*" origin, but "*" methods/headers still
    # made every preflight succeed for verbs this API never implements
    # (TRACE, PATCH, ...) and for arbitrary custom headers.
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Requested-With"],
    # expose_headers was "*", which handed browser JS on any allowed origin
    # every response header. Only the throttle hint needs to be readable.
    expose_headers=["Retry-After"],
    max_age=600,
)

# Adds nosniff / DENY framing / CSP / HSTS / no-store on credentialed
# responses. Registered after CORS so its headers land on CORS responses too.
app.add_middleware(SecurityHeadersMiddleware)

# Reject requests whose Host header is not one we serve. Without this, an
# attacker-supplied Host can poison absolute URLs the app builds, and it is
# the other half of the fix for the Starlette request.url advisory.
if settings.ALLOWED_HOSTS != ["*"]:
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=settings.ALLOWED_HOSTS)

# Keep internal exception detail (SQL, DSNs, hostnames) out of responses.
app.add_exception_handler(Exception, unhandled_exception_handler)

# Routers
app.include_router(auth.router)
app.include_router(users.router)
app.include_router(audit_logs.router)
app.include_router(metabase.router)
app.include_router(visits.router)
app.include_router(analytics.router)


@app.get("/")
async def root():
    return {"message": "Home Visit Management System API", "status": "running"}


@app.get("/health")
async def health_check():
    return {"status": "healthy"}
