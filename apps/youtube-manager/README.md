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
- Graceful shutdown stops the backup scheduler and awaits any active snapshot, drains HTTP requests, then closes SQLite.
- JSON error responses, strict loopback Dashboard-origin allowlisting, credentialed CORS only for configured local origins, Fetch Metadata validation and no-store responses.
- One-time local Dashboard pairing, server-side opaque sessions, 12-hour expiry, HttpOnly session cookie, separate CSRF cookie, CSRF-protected logout and persistent session revocation.

### Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `YOUTUBE_MANAGER_HOST` | `127.0.0.1` | Fixed loopback listener. Non-loopback values are rejected; networked deployments are unsupported. |
| `YOUTUBE_MANAGER_PORT` | `4300` | Listener port, integer 1–65535. Google OAuth requires a fixed port matching the registered callback URI. |
| `YOUTUBE_MANAGER_DATABASE_PATH` | `./data/youtube-manager.sqlite` | Persistent SQLite filename, relative to the process working directory unless absolute. |
| `YOUTUBE_MANAGER_DATABASE_TIMEOUT_MS` | `5000` | SQLite busy timeout, integer 0–60000 ms. |
| `YOUTUBE_MANAGER_PAIRING_CODE` | unset | Optional deployment-managed one-time local pairing secret (32–512 characters). Pairing remains unavailable until configured. Rotate this value to reopen the one-time pairing gate. |
| `YOUTUBE_MANAGER_DASHBOARD_ORIGINS` | `http://127.0.0.1:4200` | Comma-separated exact HTTP loopback Dashboard origins. Non-loopback origins are rejected by this local-only release. |
| `YOUTUBE_MANAGER_CREDENTIAL_KEYS` | unset | JSON object mapping key versions to 32-byte base64url AES-256 keys, supplied by a deployment secret manager. |
| `YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION` | unset | Key version used for new encrypted credentials. Retain previous versions until stored envelopes have been rotated or deleted. |
| `YOUTUBE_MANAGER_GOOGLE_CLIENT_ID` | unset | Google OAuth web application client ID. |
| `YOUTUBE_MANAGER_GOOGLE_CLIENT_SECRET` | unset | Google OAuth web application client secret. |
| `YOUTUBE_MANAGER_GOOGLE_REDIRECT_URI` | `http://127.0.0.1:<port>/api/v1/oauth/callback` | Exact loopback callback URI registered in Google Cloud; OAuth requires a fixed service port and a configured encryption key ring. |
| `YOUTUBE_MANAGER_BACKUP_DIRECTORY` | `./backups` | Local directory for encrypted SQLite backups. |
| `YOUTUBE_MANAGER_BACKUP_RETENTION` | `7` | Number of encrypted backup files to retain (1–90). |
| `YOUTUBE_MANAGER_BACKUP_INTERVAL_HOURS` | `24` | Scheduled backup interval (1–168 hours). |

The service fails startup if SQLite cannot be opened or migrations fail. It never silently falls back to an in-memory database. No local environment file is required or read by this application. Configure secrets through the deployment environment/secret manager, not a committed file.

## Database schema

See [DATABASE.md](./DATABASE.md) for the application-owned relational schema, ownership constraints, encrypted credential envelope and migration lifecycle.

The schema enforces owner-scoped account, draft and submission associations with composite foreign keys. The local identity/session migration creates one stable installation owner on first successful pairing, persists only hashes of pairing/session/CSRF secrets, and stores expiring/revocable sessions. This is a single-user local trust boundary; it does not invent a remote Coinzilla identity provider. Account, OAuth, draft and submission APIs are owner-scoped and remain confined to this isolated service.

Refresh tokens, OAuth PKCE verifiers and database backup files are encrypted with AES-256-GCM authenticated encryption. Each envelope records ciphertext, nonce, authentication tag and key version; owner/account, OAuth-state or backup filename is authenticated as associated data. The application accepts a deployment-managed versioned key ring and rotates stored refresh-token and pending PKCE envelopes to the active key at startup. No plaintext token column exists. Keep old keys available until every database envelope and retained backup using them has been rotated or deleted. Never put Google credentials in browser storage, logs, traces, diagnostics or API responses.

## Local Dashboard pairing

- `POST /api/v1/pairing` accepts exactly one `pairingCode` property from an exact configured loopback Dashboard origin. The code is consumed once; changing the deployment-managed pairing secret reopens pairing.
- The first successful pairing creates a stable local installation owner. Session IDs and CSRF tokens are generated from 256 bits of randomness; only SHA-256 hashes are stored in SQLite.
- The session cookie is `HttpOnly`, `Secure`, `SameSite=Strict`, scoped to `/api/v1`, and expires after 12 hours. A separate `Secure`, `SameSite=Strict` CSRF cookie is readable by the Dashboard at `/` and must be echoed in `X-CSRF-Token` for every mutation.
- `GET /api/v1/session` returns authentication state only. `DELETE /api/v1/session` revokes the server-side session and clears both cookies after origin, Fetch Metadata and double-submit CSRF validation.
- Credentialed CORS is limited to the exact configured loopback Dashboard origins. Host, origin and Fetch Metadata checks fail closed. Networked deployments are intentionally unsupported by this local-only pairing boundary.

## Shared Google integration

Google OAuth HTTP transport is provided by the workspace package [`@coinzilla/google-services`](../../packages/google-services/README.md). YouTube Manager supplies its own minimum scopes and continues to own OAuth state/PKCE persistence, session binding, account ownership, credential encryption/rotation and reauthorization policy. The package does not own user identity or persist tokens. YouTube-specific comment API behavior remains in this application.

## Google OAuth and account API

- `POST /api/v1/oauth/authorize` requires a paired session and CSRF token. It creates a 10-minute one-time OAuth state, encrypts the PKCE verifier, and returns a Google authorization URL using offline access and the minimum supported YouTube comment scope (`youtube.force-ssl`) plus OpenID identity scopes.
- `GET /api/v1/oauth/callback` consumes state exactly once, validates the registered redirect URI, exchanges the authorization code with PKCE, and obtains the Google identity from the OpenID userinfo endpoint. The callback redirects only to the exact Dashboard origin captured when authorization began.
- `GET /api/v1/accounts` returns owner-scoped safe metadata only. `DELETE /api/v1/accounts/:id` requires CSRF validation, revokes the Google refresh credential first, then clears the encrypted envelope and marks the account revoked.
- Access tokens are short-lived and remain in process memory. Refresh tokens are encrypted at rest; Google may omit a replacement refresh token, in which case an existing credential is retained and a new account without one remains in `reauthorization_required`. `invalid_grant` clears the unusable credential and requires reauthorization.
- `GET /api/v1/drafts` and `POST /api/v1/drafts` list and create owner-scoped drafts. `PATCH /api/v1/drafts/:id` edits an unsubmitted draft; `POST /api/v1/drafts/:id/ready` prepares it; `POST /api/v1/drafts/:id/cancel` cancels it. Every mutation requires the paired session and CSRF token.
- `POST /api/v1/drafts/:id/submit` accepts exactly one `confirmed: true` action and a unique idempotency key. It submits only the draft's assigned account/video/body; the caller cannot override the account or comment text at submission time.
- `GET /api/v1/submissions` returns durable attempt history. `pending`, `succeeded` and `unknown` attempts lock the draft against another submission. A definite `failed` attempt may be followed only by a new explicit confirmation. Interrupted pending rows become `unknown` at startup.
- Google OAuth transport is provided by the shared `@coinzilla/google-services` package; this app supplies the minimum scope set and owns OAuth state, PKCE persistence, account lifecycle and credential encryption. Google OAuth is disabled unless both client credentials and a valid deployment-managed encryption key ring are configured.

## Backup and restore operations

- When a credential key ring is configured, the service creates an encrypted backup at startup and on the configured interval. Backups are encrypted with the active key version, written with restrictive local file permissions, and pruned to the configured retention count.
- Backups use the shared `@coinzilla/db` WAL-aware online backup API (`database.backup({ destination })`); never copy the live SQLite main file because committed WAL pages may not be present in it.
- Manual backup: `pnpm --filter @coinzilla/youtube-manager backup`.
- Restore into a **new, unused database path** (do not rename the backup file; its filename is authenticated as associated data): `pnpm --filter @coinzilla/youtube-manager restore -- ./backups/<backup-file>.sqlite.enc ./data/youtube-manager-restored.sqlite`. The shared `restoreSqliteDatabase` API verifies integrity/foreign keys and refuses to overwrite an existing target. The restore command opens the restored schema and rotates database credential envelopes to the active key version before reporting success.
- Backups contain comment drafts, submission history and account metadata. Keep the backup directory on local same-host storage with restricted access. Retain every encryption-key version needed by retained backups; do not delete an old key until its backups have expired or been re-encrypted. Restore requires the matching key version to be present in `YOUTUBE_MANAGER_CREDENTIAL_KEYS`.
- If no credential key ring is configured, encrypted backups and Google OAuth are disabled. The service does not create plaintext backups.

## Current delivery boundaries

Implemented:

- Independent workspace service, startup identity, readiness gating and ordered graceful shutdown.
- Loopback-only pairing/session lifecycle, exact origin/Host/Fetch Metadata validation and CSRF protection on all mutation routes.
- Owner-scoped account, OAuth transaction, draft and submission APIs backed by relational constraints.
- Shared Google OAuth transport through `@coinzilla/google-services`, PKCE/state binding, encrypted refresh credentials, multi-account reconnect and revoke.
- Strict HTTPS YouTube video parsing, individually assigned drafts and a single-comment YouTube Data API v3 adapter.
- Explicit per-comment confirmation, durable idempotency, succeeded/failed/unknown outcomes, no automatic retry and interrupted-pending recovery.
- Angular Dashboard YouTube Manager page with typed API integration, pairing, account lifecycle, draft lifecycle, confirmation and history. Domain rules/use cases remain framework-independent.
- WAL-aware encrypted backup scheduling, retention, manual backup and verified restore commands.
- Validated HTTP and SQLite configuration.
- Persistent SQLite startup, application-owned migrations and readiness gating.
- Single-installation identity, one-time pairing secret, persistent hashed sessions, expiry, revocation, strict local origin/host checks, Fetch Metadata and CSRF-protected logout.
- AES-256-GCM credential envelopes, versioned deployment-managed key configuration, owner-bound refresh-token storage and startup key rotation.
- Google OAuth authorization-code/PKCE, one-time state, offline refresh, identity lookup, multi-account metadata and explicit revoke/disconnect APIs.
- Owner-scoped account, OAuth transaction, draft and submission schema with relational constraints.
- Deterministic offline unit, HTTP and end-to-end integration tests for schema, persistence, constraints, cryptography, OAuth, draft/submission lifecycle, backup/restore and Dashboard workflows.

Not yet implemented:

- Multi-user/remote Coinzilla identity and networked deployment authentication (intentionally outside this local-only release).
- End-to-end deployment verification, Google consent-screen setup, operational restore-drill evidence and final security review.

## Run

From the repository root:

```sh
pnpm --filter @coinzilla/youtube-manager dev
```

Production-style start:

```sh
pnpm --filter @coinzilla/youtube-manager start
```

The default database file is created on first start. Ensure the data and backup directories are writable and protected by deployment filesystem permissions. Configure a versioned credential key ring to enable Google OAuth and encrypted backups. SQLite WAL requires local same-host storage; do not place the live database on NFS/SMB or use it for multi-host concurrent writers. Use the documented `@coinzilla/db` backup API rather than copying a live SQLite main file.

## Verification

```sh
pnpm --filter @coinzilla/youtube-manager test
pnpm --filter @coinzilla/youtube-manager test:coverage
pnpm --filter @coinzilla/dashboard test
pnpm --filter @coinzilla/dashboard test:coverage
pnpm --filter @coinzilla/dashboard build
```
