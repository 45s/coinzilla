# YouTube Manager service

An isolated Node.js application for YouTube account integrations. It is intentionally separate from Harvester and the trading/broker domains.

## Server and persistence

The service starts an independently managed HTTP server and a persistent SQLite database:

- Loopback-only default listener: `127.0.0.1:4300`.
- SQLite via the repository's `@coinzilla/db` infrastructure and Node.js built-in `node:sqlite` (Node.js 24+; no native npm driver dependency).
- Default database file: `./data/youtube-manager.sqlite`, relative to the process working directory.
- Application-owned, checksummed schema migration history.
- SQLite WAL mode and foreign-key enforcement are provided by `@coinzilla/db`.
- `GET /health/live` reports process liveness.
- `GET /health/ready` reports readiness only after SQLite connects and the schema migrations complete; it returns HTTP 503 when the database is unavailable.
- Graceful shutdown stops HTTP intake before closing SQLite.
- JSON error responses, strict loopback Dashboard-origin allowlisting, credentialed CORS only for configured local origins, Fetch Metadata validation and no-store responses.
- One-time local Dashboard pairing, server-side opaque sessions, 12-hour expiry, HttpOnly session cookie, separate CSRF cookie, CSRF-protected logout and persistent session revocation.

### Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `YOUTUBE_MANAGER_HOST` | `127.0.0.1` | Listener host. Keep loopback for local use. |
| `YOUTUBE_MANAGER_PORT` | `4300` | Listener port, integer 0–65535. Port 0 asks the OS for an ephemeral port. |
| `YOUTUBE_MANAGER_DATABASE_PATH` | `./data/youtube-manager.sqlite` | Persistent SQLite filename, relative to the process working directory unless absolute. |
| `YOUTUBE_MANAGER_DATABASE_TIMEOUT_MS` | `5000` | SQLite busy timeout, integer 0–60000 ms. |
| `YOUTUBE_MANAGER_PAIRING_CODE` | unset | Optional deployment-managed one-time local pairing secret (32–512 characters). Pairing remains unavailable until configured. Rotate this value to reopen the one-time pairing gate. |
| `YOUTUBE_MANAGER_DASHBOARD_ORIGINS` | `http://127.0.0.1:4200,http://localhost:4200` | Comma-separated exact HTTP loopback Dashboard origins. Non-loopback origins are rejected by this local-only release. |

The service fails startup if SQLite cannot be opened or migrations fail. It never silently falls back to an in-memory database. No local environment file is required or read by this application. Configure secrets through the deployment environment/secret manager, not a committed file.

## Database schema

See [DATABASE.md](./DATABASE.md) for the application-owned relational schema, ownership constraints, encrypted credential envelope and migration lifecycle.

The schema enforces owner-scoped account and comment associations with composite foreign keys. The local identity/session migration creates one stable installation owner on first successful pairing, persists only hashes of pairing/session/CSRF secrets, and stores expiring/revocable sessions. This is a single-user local trust boundary; it does not invent a remote Coinzilla identity provider. The service still exposes no account, OAuth or comment data endpoints.

The refresh-token columns accept only a complete encrypted envelope (ciphertext, nonce, authentication tag and key version). No plaintext token column exists. This phase does not yet implement token encryption/decryption or write tokens; those must be delivered with deployment-managed key management before OAuth is enabled. Never put Google credentials in browser storage, logs, traces, diagnostics or API responses.

## Local Dashboard pairing

- `POST /api/v1/pairing` accepts exactly one `pairingCode` property from an exact configured loopback Dashboard origin. The code is consumed once; changing the deployment-managed pairing secret reopens pairing.
- The first successful pairing creates a stable local installation owner. Session IDs and CSRF tokens are generated from 256 bits of randomness; only SHA-256 hashes are stored in SQLite.
- The session cookie is `HttpOnly`, `Secure`, `SameSite=Strict`, scoped to `/api/v1`, and expires after 12 hours. A separate `Secure`, `SameSite=Strict` CSRF cookie is readable by the Dashboard and must be echoed in `X-CSRF-Token` for logout.
- `GET /api/v1/session` returns authentication state only. `DELETE /api/v1/session` revokes the server-side session and clears both cookies after origin, Fetch Metadata and double-submit CSRF validation.
- Credentialed CORS is limited to the exact configured loopback Dashboard origins. Host, origin and Fetch Metadata checks fail closed. Networked deployments are intentionally unsupported by this local-only pairing boundary.

## Current delivery boundaries

Implemented:

- Independent workspace service, startup identity and graceful shutdown.
- Validated HTTP and SQLite configuration.
- Persistent SQLite startup, application-owned migrations and readiness gating.
- Single-installation identity, one-time pairing secret, persistent hashed sessions, expiry, revocation, strict local origin/host checks, Fetch Metadata and CSRF-protected logout.
- Owner-scoped account, OAuth transaction, draft and submission schema with relational constraints.
- Deterministic offline tests for schema, persistence, constraints, invalid database startup and health readiness.

Not yet implemented:

- Multi-user/remote Coinzilla identity and networked deployment authentication (not invented by this local-only implementation).
- OAuth authorization/callback/refresh/revoke flows and cryptographic key management.
- Account or comment CRUD/API routes.
- YouTube Data API operations.

These are intentionally withheld: exposing account records before establishing authenticated owner identity would create an unsafe unauthenticated API.

## Run

From the repository root:

```sh
pnpm --filter @coinzilla/youtube-manager dev
```

Production-style start:

```sh
pnpm --filter @coinzilla/youtube-manager start
```

The default database file is created on first start. Ensure the data directory is writable and protected by deployment filesystem permissions. SQLite WAL requires local same-host storage; do not place the live database on NFS/SMB or use it for multi-host concurrent writers. Use the documented `@coinzilla/db` backup API rather than copying a live SQLite main file.

## Verification

```sh
pnpm --filter @coinzilla/youtube-manager test
pnpm --filter @coinzilla/youtube-manager test:coverage
```
