# Home Visit Management System

A full-stack application for managing home visit workflows, role-based access, real-time visit updates, analytics, audit logging, and Metabase data synchronization.

## Overview

This repository is divided into two main parts:

- `Backend/` — FastAPI service responsible for authentication, user management, visit management, analytics, audit logs, Metabase integration, and WebSocket communication.
- `Frontend/` — React + Vite client application for agents and administrators to interact with the system.

The system supports:

- Admin and agent roles
- User registration and management
- Role-protected APIs
- Home visit locking, updating, and completion tracking
- Real-time updates over WebSocket
- Analytics and performance metrics
- Audit logging of security and operational events
- Metabase synchronization of visit records

## Repository structure

```
Home-Visit-System/
├── Backend/
│   ├── app/
│   │   ├── auth.py
│   │   ├── config.py
│   │   ├── database.py
│   │   ├── main.py
│   │   ├── schemas.py
│   │   ├── websocket_manager.py
│   │   ├── websocket_standalone.py
│   │   ├── models/
│   │   ├── routers/
│   │   ├── services/
│   │   └── utils/
│   ├── requirements.txt
│   └── websocket_server.py
├── Frontend/
│   ├── public/
│   ├── src/
│   ├── package.json
│   └── vite.config.js
├── deploy-frontend.sh
├── ecosystem.config.js
└── .gitignore
```

## Key features

### Backend

- FastAPI API service with CORS support
- Secure authentication using JWT and session tokens
- Audit trail for login, user management, and visit actions
- Visit synchronization from Metabase
- Real-time WebSocket events for visit lock/unlock/update and analytics
- Admin-only endpoints for users and audit logs

### Frontend

- React application with authentication context
- Client-side API service using Axios
- Real-time WebSocket connection support
- User interface scaffolding for login, dashboards, users, visits, analytics, and audit logs

## Setup

### Backend

1. Create a Python virtual environment:

```bash
cd Backend
python -m venv venv
source venv/bin/activate
```

2. Install dependencies:

```bash
pip install -r requirements.txt
```

3. Create a `.env` file in `Backend/` with required environment variables.

4. Run the backend API:

```bash
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

### Frontend

1. Install dependencies:

```bash
cd Frontend
npm install
```

2. Start the Vite development server:

```bash
npm run dev
```

3. Open the local URL shown by Vite in your browser.

## Environment variables

The backend uses environment variables loaded from `Backend/.env`.

Common variables include:

- `DATABASE_URL` — SQLAlchemy-compatible database connection string
- `SECRET_KEY` — JWT and security signing secret
- `ALGORITHM` — JWT algorithm (default: `HS256`)
- `SESSION_DURATION_HOURS` — session lifetime in hours
- `REDIS_URL` — Redis connection string if enabled
- `USE_REDIS` — `True` or `False`
- `BACKEND_CORS_ORIGINS` — comma-separated allowed origins
- `METABASE_BASE_URL` — Metabase server URL
- `METABASE_USERNAME` — Metabase login username
- `METABASE_PASSWORD` — Metabase login password
- `METABASE_CARD_ID` — Metabase card ID for visit data
- `METABASE_WEBHOOK_SECRET` — shared secret Metabase must send in `X-Webhook-Signature`. **Required**: `/api/metabase/webhook` returns 503 until it is set.
- `WEBSOCKET_SERVER_URL` — URL for WebSocket broadcasting
- `INTERNAL_SERVICE_SECRET` — shared secret for backend → websocket-server broadcast calls (must match in both services)
- `ALLOWED_HOSTS` — comma-separated Host header allow-list; unset means no Host validation
- `TRUSTED_PROXY_COUNT` — number of reverse proxies in front of the API. Leave at `0` unless you have one, or `X-Forwarded-For` can be spoofed to evade the login throttle
- `PASSWORD_MIN_LENGTH` — minimum password length (default 12)
- `LOGIN_MAX_ATTEMPTS_PER_USER` / `LOGIN_MAX_ATTEMPTS_PER_IP` / `LOGIN_LOCKOUT_SECONDS` — login brute-force throttle
- `ENABLE_HSTS` — send Strict-Transport-Security (only where the site is served over HTTPS)
- `DEFAULT_ADMIN_PASSWORD` — optional; sets the bootstrap admin password instead of generating one

The frontend currently uses a base API URL configured in `Frontend/src/services/api.js`.

## API summary

### Authentication

- `POST /api/auth/login` — log in and receive JWT access token
- `POST /api/auth/logout` — log out the current user
- `POST /api/auth/change-password` — update user password
- `GET /api/auth/me` — get current user details

### User management (Admin only)

- `GET /api/users/` — list users
- `GET /api/users/{user_id}` — get user by ID
- `POST /api/users/register` — create a new user
- `PUT /api/users/{user_id}` — update user
- `PUT /api/users/{user_id}/reset-password` — reset user password
- `PUT /api/users/{user_id}/toggle-status` — enable/disable user

### Visit management

- `GET /api/visits/` — list visits
- `GET /api/visits/available` — list available visits
- `POST /api/visits/lock` — lock a visit for an agent
- `POST /api/visits/unlock` — unlock a visit
- `POST /api/visits/update` — update visit status and remarks

### Analytics

- `GET /api/analytics/agents` — agent performance metrics
- `GET /api/analytics/dashboard` — analytics summary and charts

### Audit logs

- `GET /api/audit-logs/` — retrieve audit logs with filtering

### WebSocket

- `GET /ws-simple` — simple test WebSocket endpoint
- `GET /ws?token={jwt}` — authenticated WebSocket connection

## Important notes

- A default admin account (`admin`) is created automatically when the database is initialized if no users exist.
- Its password is **randomly generated and printed once** to the server console on that first run — copy it then, it is stored nowhere and can only be reset, never recovered. Set `DEFAULT_ADMIN_PASSWORD` in `.env` beforehand if you want to choose it yourself.
- Change it after first login regardless.
- The root `.gitignore` ignores Python artifacts, virtual environments, frontend `node_modules`, logs, and environment files.

## Deployment

- Use `deploy-frontend.sh` and `ecosystem.config.js` as part of your deployment workflow.
- Ensure secrets and production credentials are never committed to Git.

## Contribution

1. Fork the repository.
2. Create a feature branch.
3. Commit your changes.
4. Open a pull request with a clear description.

---

If you need a more detailed developer guide or database schema documentation, I can extend this README further.