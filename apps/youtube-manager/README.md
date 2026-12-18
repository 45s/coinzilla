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
- JSON 400/404/405 responses (including malformed request-target rejection), no permissive CORS headers, and no-store health responses.

### Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `YOUTUBE_MANAGER_HOST` | `127.0.0.1` | Listener host. Keep loopback for local use. |
| `YOUTUBE_MANAGER_PORT` | `4300` | Listener port, integer 0–65535. Port 0 asks the OS for an ephemeral port. |
| `YOUTUBE_MANAGER_DATABASE_PATH` | `./data/youtube-manager.sqlite` | Persistent SQLite filename, relative to the process working directory unless absolute. |
| `YOUTUBE_MANAGER_DATABASE_TIMEOUT_MS` | `5000` | SQLite busy timeout, integer 0–60000 ms. |

The service fails startup if SQLite cannot be opened or migrations fail. It never silently falls back to an in-memory database. No local environment file is required or read by this application.

## Database schema

See [DATABASE.md](./DATABASE.md) for the application-owned relational schema, ownership constraints, encrypted credential envelope and migration lifecycle.

The schema is a persistence foundation, not an authorization boundary. Account and comment tables carry an explicit `owner_id`, and composite foreign keys prevent cross-owner account/draft/submission associations. No account, OAuth, or comment data endpoints are exposed until authenticated Coinzilla-user identity, session validation, CSRF and origin policy are implemented and reviewed.

The refresh-token columns accept only a complete encrypted envelope (ciphertext, nonce, authentication tag and key version). No plaintext token column exists. This phase does not yet implement token encryption/decryption or write tokens; those must be delivered with deployment-managed key management before OAuth is enabled. Never put Google credentials in browser storage, logs, traces, diagnostics or API responses.

## Current delivery boundaries

Implemented:

- Independent workspace service, startup identity and graceful shutdown.
- Validated HTTP and SQLite configuration.
- Persistent SQLite startup, application-owned migrations and readiness gating.
- Owner-scoped account, OAuth transaction, draft and submission schema with relational constraints.
- Deterministic offline tests for schema, persistence, constraints, invalid database startup and health readiness.

Not yet implemented:

- Coinzilla-user authentication/session and the trusted Dashboard-to-server boundary.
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
