---
title: Harvester-hosted YouTube Manager integration
status: active
type: specification
owner: harvester
created: 2026-12-19
---

# Harvester-hosted YouTube Manager integration

This is the canonical behavior and architecture contract for the YouTube Manager feature after its migration into Harvester. The implementation is tracked by [PR #2179](https://github.com/45s/coinzilla/pull/2179).

This document consolidates and supersedes the former standalone application's `SPEC.md`, `ARCHITECTURE.md`, `DOMAIN_SCENARIOS.md`, `DATABASE.md`, `TRACEABILITY.md`, `README.md` and `ROADMAP.md`. The old standalone deployment details are no longer current guidance; Git history retains the original source.

## Ownership and deployment

The runtime remains the existing Dashboard + Harvester pair. Dashboard owns the page, framework-independent client use cases and typed HTTP adapter. Harvester owns the YouTube application, OAuth/session lifecycle, owner-scoped repositories, encryption, YouTube Data API adapter and routes. Shared Google OAuth transport remains in `@coinzilla/google-services`.

The feature is mounted at `/api/v1/youtube-manager` on Harvester's existing dual-loopback HTTP listener (default IPv4 endpoint `127.0.0.1:4201`, plus the `localhost`/`::1` alias when IPv6 loopback is available). It owns no process, listener or database connection. There is no standalone `apps/youtube-manager` workspace. The feature must not import or alter trading strategies, brokers, exchange adapters, order lifecycle or trading decisions.

### Local deployment configuration and diagnostics

The Dashboard keeps the API hostname aligned with the page hostname: `localhost` when opened as `http://localhost:4200`, and `127.0.0.1` when opened through the IPv4 address. This is required for the strict same-site session cookies and the YouTube API's Host/Origin checks. Harvester listens on both IPv4 loopback (`127.0.0.1`) and IPv6 loopback (`::1`) at the same port when IPv6 loopback is available; it never binds to wildcard or non-loopback interfaces. The default API port is `4201`. If `HARVESTER_API_PORT` is changed, the Dashboard's `meta[name="harvester-api-port"]` value must be changed to the same port. If Harvester logs `HARVESTER_TRADING_HISTORY_API_IPV6_LOOPBACK_UNAVAILABLE`, use the Dashboard's `127.0.0.1` URL or restore IPv6 loopback support on the local machine.

Configure the following values in Harvester's local `.env.development` (never commit real secrets):

- `YOUTUBE_MANAGER_PAIRING_CODE`: required to pair the local Dashboard; 32–512 characters. It is a one-time deployment-managed secret.
- `YOUTUBE_MANAGER_CREDENTIAL_KEYS` and `YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION`: configure together. The JSON object maps key versions to 32-byte base64url-encoded keys (43 characters each). Generate a key with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`.
- `YOUTUBE_MANAGER_GOOGLE_CLIENT_ID` and `YOUTUBE_MANAGER_GOOGLE_CLIENT_SECRET`: required to connect Google accounts. Google OAuth is enabled only when both values and the credential key ring are configured.
- `YOUTUBE_MANAGER_GOOGLE_REDIRECT_URI`: optional when using the default port; otherwise it must exactly match the local callback URL registered with the Google OAuth client, for example `http://127.0.0.1:4201/api/v1/youtube-manager/oauth/callback`.
- `YOUTUBE_MANAGER_DASHBOARD_ORIGINS`: optional comma-separated exact loopback origins. Defaults cover `http://127.0.0.1:4200` and `http://localhost:4200`.
- `YOUTUBE_MANAGER_BACKUP_DIRECTORY`, `YOUTUBE_MANAGER_BACKUP_RETENTION`, and `YOUTUBE_MANAGER_BACKUP_INTERVAL_HOURS`: optional backup settings; defaults are `./backups`, 7 backups and 24 hours.

The feature uses Harvester's connected relational database. If relational persistence is disabled or failed to initialize, the existing Harvester API can still be reachable while YouTube routes return HTTP 503. This is distinct from a browser network failure: HTTP status 0 means the Dashboard could not reach the listener/port; it is not evidence of missing Google OAuth credentials. A reachable API with no pairing secret cannot complete pairing, and a reachable API with no Google OAuth/key-ring configuration cannot connect Google accounts.

YouTube is optional. Its configuration, key, OAuth, migration or API failures must not prevent Harvester trading or the existing API from starting. When unavailable, its endpoints return an explicit unavailable response; they must never fabricate success. Its schema uses the separate `youtube_manager_schema_migrations` history table in the shared Harvester relational database, so optional upgrades do not alter trading-history migration versions or become a prerequisite for trading persistence.

## Identity and local security boundary

This release supports one local installation owner, not remote Coinzilla identity or multiple human users. A deployment-managed one-time pairing secret establishes that owner. The owner may connect multiple independent Google accounts. Localhost access alone is not authentication.

- Bind through Harvester's existing loopback listener; do not add a network listener or expose the feature publicly.
- Enforce exact configured loopback Dashboard origins and validate Host, Origin and Fetch Metadata on browser mutations. Defaults allow `http://127.0.0.1:4200` and `http://localhost:4200`; custom Dashboard ports must be explicitly configured.
- Require double-submit CSRF for authenticated browser mutations. Initial pairing uses the one-time code plus strict local request-context checks; the OAuth callback uses one-time state and PKCE.
- Use an HttpOnly, Secure, SameSite=Strict session cookie and a separate readable CSRF cookie echoed in the request header.
- Persist only hashes of pairing, session, CSRF and OAuth state secrets. Sessions expire and can be revoked.
- Keep Google access tokens in process memory only. Never expose access/refresh tokens, client secrets or PKCE verifiers in browser code, API responses, logs or diagnostics. OAuth state appears only in the one-time authorization URL required for the browser redirect; do not persist it in browser storage or log it.
- Encrypt refresh tokens and PKCE verifiers with versioned deployment-managed AES-256-GCM keys and identity/state-bound associated data. Missing historical keys fail closed.

## Google account lifecycle

The operator explicitly starts OAuth from the paired Dashboard. Harvester creates short-lived one-time state and PKCE S256 material, binds the transaction to the exact callback URI and initiating Dashboard origin, and uses `@coinzilla/google-services` for authorization-code exchange, refresh, userinfo and revocation.

The requested scopes are `openid`, `email`, `profile` and `youtube.force-ssl`. Harvester verifies the stable Google subject and required comment scope before persisting an owner-scoped account. Refresh credentials are encrypted before storage. Reconnect updates the same owner/Google-subject account; if Google omits a replacement refresh token, an existing valid credential is retained. Disconnect revokes at Google before clearing the local encrypted credential. Only safe account metadata is returned to Dashboard.

## Draft and individual submission contract

A draft has one owner, one explicitly assigned connected account, one parsed YouTube video ID, one human-written comment body and a lifecycle status. The operator can create, edit, prepare and cancel drafts. Preparing does not publish anything. The account must remain connected when submission begins.

Each public comment requires its own separate human confirmation. The submission request carries only the draft ID, `confirmed: true` and a unique idempotency key. Harvester loads the account, video ID and body from the owner-scoped draft; the client cannot override them. There is no batch endpoint, unattended posting, automatic account rotation or automatic account selection.

Harvester durably records `pending` before making the single YouTube mutation. Outcomes are:

- `succeeded`: a complete YouTube response proves the top-level comment ID.
- `failed`: a definite rejection or a failure known to have occurred before the external mutation was sent.
- `unknown`: the request may have reached YouTube, but acceptance cannot be proved.

A duplicate idempotency key returns the existing record without repeating the mutation. Pending, unknown and succeeded attempts lock the draft. Only a definite failed outcome permits a new, separately confirmed attempt. Startup and restore convert interrupted pending records to unknown; unknown outcomes are never automatically retried or reported as success.

## Persistence, backup and restore

Harvester owns the YouTube schema and migrations; `@coinzilla/db` owns generic SQLite connection, transaction, WAL and online backup/restore mechanics. Composite foreign keys preserve owner boundaries across accounts, drafts and submissions. Plaintext credential columns are prohibited.

Encrypted backups are full Harvester database snapshots, including trading history and YouTube data. Use the shared WAL-aware online backup API; never copy a live SQLite main file. The deployment-managed key ring must retain every key version needed by retained backups.

Commands (run with Harvester stopped for restore):

```sh
pnpm --filter @coinzilla/harvester youtube-manager:backup
pnpm --filter @coinzilla/harvester youtube-manager:restore -- <encrypted-backup> <new-harvester-database-path>
```

Both executable commands print package/command identity, full checkout revision, worktree state and Node version before loading the Harvester `.env` or opening the database. Their `--version` paths are side-effect-free.

Restore refuses an existing destination, verifies both Harvester and YouTube migration histories, rotates encrypted credentials, marks interrupted submissions unknown, revokes restored browser sessions and reopens the one-time pairing gate for the configured pairing secret. It creates a complete Harvester database at the new destination; it is not a YouTube-only database restore.

## HTTP route groups

| Route | Methods | Required boundary |
| --- | --- | --- |
| `/api/v1/youtube-manager/health/live`, `/api/v1/youtube-manager/health/ready` | GET, HEAD | local readiness |
| `/api/v1/youtube-manager/pairing` | POST | exact loopback context and one-time code |
| `/api/v1/youtube-manager/session` | GET, DELETE | paired session; DELETE also requires CSRF |
| `/api/v1/youtube-manager/oauth/authorize` | POST | paired session and CSRF |
| `/api/v1/youtube-manager/oauth/callback` | GET | one-time OAuth state and PKCE |
| `/api/v1/youtube-manager/accounts` | GET | authenticated owner scope |
| `/api/v1/youtube-manager/accounts/:id` | DELETE | owner scope, CSRF and remote revoke |
| `/api/v1/youtube-manager/drafts` | GET, POST | owner scope; POST also requires CSRF |
| `/api/v1/youtube-manager/drafts/:id` | PATCH | owner scope and CSRF |
| `/api/v1/youtube-manager/drafts/:id/ready`, `/cancel`, `/submit` | POST | owner scope and CSRF; submit also requires explicit confirmation |
| `/api/v1/youtube-manager/submissions` | GET | authenticated owner-scoped history |

## Verification map

- Harvester composition and optional API lifecycle: `src/infrastructure/http/start-trading-history-api.test.js`, `src/infrastructure/http/youtube-manager-api-mount.test.js`.
- Local pairing, session hashing/revocation and restore re-pairing: `src/youtube-manager/infrastructure/persistence/create-local-session-repository.test.js`.
- OAuth, owner isolation, encryption, draft/submission idempotency and UNKNOWN behavior: colocated tests under `src/youtube-manager/`.
- Shared database migration isolation: `packages/db/src/infrastructure/sqlite/migration-runner.test.js` and `src/youtube-manager/infrastructure/persistence/youtube-manager-persistence.test.js`.
- Dashboard API and availability gating: `apps/dashboard/src/app/features/youtube-manager/api.spec.ts`, `apps/dashboard/src/app/app-navigation.spec.ts` and `apps/dashboard/src/app/app.spec.ts`.

Offline tests use deterministic fakes. They do not use real Google credentials, publish public comments or perform live trading operations. Deployment-owned OAuth consent verification and an operational restore drill remain deployment acceptance tasks; do not claim them passed from repository CI.
