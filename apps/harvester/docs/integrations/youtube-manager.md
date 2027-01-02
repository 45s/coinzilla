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

The runtime remains the existing System UI + Harvester pair. System UI owns the page, framework-independent client use cases and typed HTTP adapter. Harvester owns the YouTube application, OAuth/session lifecycle, owner-scoped repositories, encryption, YouTube Data API adapter and routes. Shared Google OAuth transport remains in `@coinzilla/google-services`.

The feature is mounted at `/api/v1/youtube-manager` on Harvester's existing loopback HTTP listener (default `127.0.0.1:4201`). It owns its SQLite database connection but no process or HTTP listener. There is no standalone `apps/youtube-manager` workspace. The feature must not import or alter trading strategies, brokers, exchange adapters, order lifecycle or trading decisions. Set `HARVESTER_YOUTUBE_MANAGER_ENABLED=false` in Harvester's process environment to skip YouTube Manager database/feature initialization and omit its routes from the shared listener. Unset preserves the current feature behavior; `true` permits the feature but does not override any owning configuration. The setting accepts exactly lowercase `true` or `false` and is validated before runtime resources are acquired. This switch does not disable the shared System UI API listener or its other routes.

### Local deployment configuration and diagnostics

The System UI preserves the page hostname for YouTube API requests so strict same-site session cookies and Host/Origin checks remain valid. Harvester serves the existing API on separate IPv4 (`127.0.0.1`) and IPv6 (`::1`) loopback sockets; neither socket binds to a wildcard or non-loopback interface. This lets a System UI opened on `localhost` reach the API when the browser resolves that hostname to IPv6. The default API port is `4201`. If `HARVESTER_API_PORT` is changed, the System UI's `meta[name="harvester-api-port"]` value must be changed to the same port. This implementation does not assume that a hostname-resolution mismatch is the cause of a browser connection failure; diagnose the actual request status and Harvester route logs.

Configure the following values in Harvester's local `.env.development` (never commit real secrets):

- `YOUTUBE_MANAGER_CREDENTIAL_KEYS` and `YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION`: optional together. Leave both unset or blank to disable Google OAuth credential encryption. When enabling Google OAuth, set both: the JSON object maps key versions to 32-byte base64url-encoded keys (43 characters each), and the active version must name one of those keys. Generate a key with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`. A partially configured pair is rejected.
- `YOUTUBE_MANAGER_GOOGLE_CLIENT_ID` and `YOUTUBE_MANAGER_GOOGLE_CLIENT_SECRET`: required to connect Google accounts. Google OAuth is enabled only when both values and the credential key ring are configured.
- `YOUTUBE_MANAGER_GOOGLE_REDIRECT_URI`: optional when using the default port; otherwise it must exactly match the local callback URL registered with the Google OAuth client, for example `http://127.0.0.1:4201/api/v1/youtube-manager/oauth/callback`.
- `YOUTUBE_MANAGER_DASHBOARD_ORIGINS`: optional comma-separated exact loopback origins. Defaults cover `http://127.0.0.1:4200`, `http://localhost:4200` and `http://[::1]:4200`.

YouTube Manager owns a dedicated SQLite database at `apps/harvester/data/youtube-manager/youtube-manager.db`, independent of `components.localTradingHistory.enabled`, trading-history migrations and MongoDB Ledger persistence. Override the absolute file path with `YOUTUBE_MANAGER_DATABASE_PATH`. Its directory is created with private permissions on POSIX systems and the database file is restricted to the Harvester process owner. The database is opened and migrated by the YouTube feature and closed during API shutdown. This is distinct from a browser network failure: HTTP status 0 means the System UI could not reach the listener/port; it is not evidence of missing Google OAuth credentials. a reachable API with no Google OAuth/key-ring configuration cannot connect Google accounts.

YouTube is optional. Its configuration, key, OAuth, migration or API failures must not prevent Harvester trading or the existing API from starting. When unavailable, its endpoints return an explicit unavailable response; they must never fabricate success. Its schema and `youtube_manager_schema_migrations` history table exist only in its dedicated SQLite file. It has no dependency on, or migration access to, trading-history persistence.

### Initialization and request diagnostics

All YouTube-owned initialization, readiness and request failures are classified inside `src/youtube-manager/`; the Trading History HTTP layer only delegates requests to the feature adapter. Do not add YouTube configuration parsing, database setup, error classification or error-message construction to Trading History bootstrap or routes.

- Startup failures use owner-specific stable codes: `YOUTUBE_MANAGER_CONFIGURATION_INVALID`, `YOUTUBE_MANAGER_DATABASE_OPEN_FAILED`, `YOUTUBE_MANAGER_DATABASE_MIGRATION_FAILED`, `YOUTUBE_MANAGER_SESSION_STORAGE_INITIALIZATION_FAILED`, `YOUTUBE_MANAGER_CREDENTIAL_STORAGE_INITIALIZATION_FAILED`, `YOUTUBE_MANAGER_APPLICATION_INITIALIZATION_FAILED`, and `YOUTUBE_MANAGER_INITIALIZATION_CLEANUP_FAILED`.
- The unavailable API response is HTTP 503 with `error.code`, `error.message`, and a safe, actionable `error.reason`. The System UI displays both the message and reason; HTTP status 0 remains a separate listener/network failure.
- Structured Harvester logs retain the concrete error name, stable code, stage, safe reason and redacted cause-chain summary. The typed error retains the original cause in memory; raw Error objects/stacks are never serialized to logs. Logging failure must never interrupt Harvester startup.
- Never return stack traces, OAuth client secrets, session/CSRF codes, encryption keys, refresh tokens, or absolute database paths to the browser. Redact paths and credential-like assignments from diagnostic reasons.
- Runtime request failures are logged at the YouTube HTTP boundary and must not be silently converted into success or empty data.

The error types and availability mapper live under `src/youtube-manager/application/errors/`; optional initialization composition lives under `src/youtube-manager/bootstrap/`; the HTTP route adapter and response mapping live under `src/youtube-manager/infrastructure/http/`. Keep those responsibilities in this bounded context.

## Identity and local security boundary

This release supports one local installation owner, not remote Coinzilla identity or multiple human users. Harvester creates one persistent local owner identity and automatically issues an independent opaque session to each browser on its first valid System UI session request. No pairing code, enrollment step or shared browser secret is required. The owner may connect multiple independent Google accounts. Access is limited to exact configured loopback System UI origins and validated local request context; do not expose the listener to a LAN or remote host.

- Bind through Harvester's existing IPv4/IPv6 loopback listener; do not add a network listener or expose the feature publicly.
- Enforce exact configured loopback System UI origins and validate Host, Origin and Fetch Metadata before creating a browser session or accepting browser mutations.
- Require double-submit CSRF for every authenticated browser mutation. The OAuth callback uses one-time state and PKCE.
- Use an HttpOnly, Secure, SameSite=Strict session cookie and a separate readable CSRF cookie echoed in the request header.
- Persist only hashes of session, CSRF and OAuth state secrets. Sessions expire and can be revoked. The forward migration removes obsolete pairing state while preserving the existing owner identity and Google account data.
- Keep Google access tokens in process memory only. Never expose access/refresh tokens, client secrets, PKCE verifiers in browser code, API responses, logs or diagnostics. OAuth state appears only in the one-time authorization URL required for the browser redirect; do not persist it in browser storage or log it.
- Encrypt refresh tokens and PKCE verifiers with versioned deployment-managed AES-256-GCM keys and identity/state-bound associated data. Missing historical keys fail closed.

## Google account lifecycle

The operator explicitly starts OAuth from the local System UI. Harvester creates short-lived one-time state and PKCE S256 material, binds the transaction to the exact callback URI and initiating System UI origin, and uses `@coinzilla/google-services` for authorization-code exchange, refresh, userinfo and revocation.

The requested scopes are `openid`, `email`, `profile` and `youtube.force-ssl`. Harvester verifies the stable Google subject and required comment scope before persisting an owner-scoped account. Refresh credentials are encrypted before storage. Reconnect updates the same owner/Google-subject account; if Google omits a replacement refresh token, an existing valid credential is retained. Disconnect revokes at Google before clearing the local encrypted credential. Only safe account metadata is returned to System UI.

## System UI direct-publish interaction and submission contract

The System UI presents one video URL field and renders every connected account simultaneously. Each account card has its own independent comment editor and its own **Publish comment** or **Update existing comment** action; there is no account dropdown, shared comment body, bulk action, account rotation or unattended posting. The operator pastes a video URL once and can publish or update each account independently.

When the video URL changes, System UI resolves its video ID and matches local owner-scoped submission history by exact account + video. The latest successful submission with a known YouTube comment ID pre-fills that account's editor. If there is no matching successful submission, the editor starts empty. Only comments previously published through this YouTube Manager are discoverable from its local history; comments posted manually or by another application are not currently imported.

A Publish click internally creates and prepares one owner-scoped record, then submits it through the existing Harvester API contract. The submission request carries only the internal record ID, `confirmed: true` and a unique idempotency key. Harvester loads the account, video ID and body from the owner-scoped record; the client cannot override them.

An Update click targets the exact stored successful submission ID. Harvester verifies owner scope, successful status, account association and the persisted YouTube comment ID, obtains that account's access token, and calls YouTube `comments.update` for that existing comment. It does not insert a second comment. The local current body is updated only after YouTube confirms the edit. Failed or unknown submissions are never exposed as editable published comments. Retrying an edit targets the same comment ID and cannot create a duplicate comment.

Account disconnect and System UI logout remain explicit button actions without browser confirmation dialogs. Harvester durably records `pending` before a new YouTube insertion. Outcomes are:

- `succeeded`: a complete YouTube response proves the top-level comment ID.
- `failed`: a definite rejection or a failure known to have occurred before the external mutation was sent.
- `unknown`: the request may have reached YouTube, but acceptance cannot be proved.

A duplicate idempotency key returns the existing record without repeating the mutation. Pending, unknown and succeeded attempts lock the draft. Only a definite failed outcome permits another Publish action. Startup converts interrupted pending records to unknown; unknown outcomes are never automatically retried or reported as success.

## Shared selected video URL

The last-selected video URL is an installation-wide setting stored in the YouTube Manager-owned SQLite database, not in browser storage. Every authenticated local browser reads the same value from `GET /api/v1/youtube-manager/video-url`; System UI restores it after session initialization and persists edits through `PUT /api/v1/youtube-manager/video-url`. The mutation requires the existing per-browser session, exact loopback Origin/Host/Fetch Metadata checks and CSRF token. The API returns only `videoUrl` and an integer `revision`.

Writes use optimistic revision checks: the client sends `expectedRevision`, and SQLite atomically increments the revision only when it still matches. A stale browser receives HTTP 409 and must reload the current revision before retrying; a stale value can never overwrite a newer save. Empty string is a valid persisted value, so Clear is shared across all browsers and survives refreshes. Failed reads and writes are surfaced in the page. The setting is independent of Google accounts, comment drafts/submissions, Trading History SQLite and MongoDB Ledger. Migration version 6 creates the singleton setting row in the dedicated YouTube database without rewriting existing account or comment data.

## Persistence

Harvester owns the YouTube schema and migrations. The YouTube feature creates its dedicated SQLite database when it starts, applies migrations automatically, stores OAuth credentials and application records through its repositories, and closes the connection during API shutdown. No manual database scripts or backup configuration are required. The database is independent of trading-history persistence and MongoDB Ledger storage. Its versioned migrations also add a bounded `error_message` field to comment submissions. Failed and unknown attempts retain a safe, human-readable explanation alongside the stable `error_code`; interrupted pending attempts are marked unknown with an explicit no-automatic-retry explanation. Existing version-1 databases are upgraded in place by the YouTube-owned version-2 migration. Migration version 5 adds `refresh_token_updated_at`, backfills existing encrypted credentials conservatively from `created_at`, sets the timestamp only when Google issues a new refresh credential, and clears it when the credential is removed. Migration version 6 creates the singleton `youtube_manager_video_url` setting row with an empty value and revision zero; revision-checked updates share the selected URL across browsers and reject stale writes. Ordinary one-hour access-token refreshes and encryption-key rotation do not change this timestamp. The System UI uses this server-owned timestamp for its visual seven-day Testing refresh-token lifetime bar; no token value is exposed to the browser.

## Failure diagnostics and submission explanations

YouTube Data API rejection errors retain the HTTP status, stable local classification, operation, provider error code, bounded provider message and bounded provider reason values in the typed adapter error context. The safe provider message/reasons are persisted with the definite failed submission and shown in System UI history. A generic HTTP 403 is not proof that the OAuth grant is invalid: reconnect guidance is reserved for explicit authorization/scope failures. Video-specific restrictions, disabled comments, quota/rate limits and malformed requests remain distinct outcomes. Never include bearer tokens, request headers, OAuth credentials or unbounded provider payloads in diagnostics.

YouTube Manager owns its initialization, OAuth, comment submission, persistence and HTTP failure types. Application and adapter errors preserve their native causes and safe operation context. The local API returns a stable error code, concise message and sanitized `reason` that includes the actionable underlying cause where it is safe to expose. The System UI displays the code, message and reason together so the operator can correlate the UI error with the Harvester log. Structured Harvester logs retain redacted error/cause summaries; credentials, tokens, session bootstrap secrets, PKCE material and absolute filesystem paths are never returned to the System UI.

A comment submission is a durable result rather than a transient HTTP error once the attempt has been recorded. Its history row includes `errorCode` and `errorMessage`. The System UI shows the explanation next to the attempt. Unknown outcomes explicitly warn that YouTube may have accepted the comment and that the draft must not be retried automatically.

OAuth callback success and failure both return to the exact allowlisted System UI origin that initiated the state-bound authorization transaction. An unexpected HTTP request failure also retains configured local CORS headers so the browser can read its safe diagnostic instead of converting it into a network error.

## HTTP route groups

| Route | Methods | Required boundary |
| --- | --- | --- |
| `/api/v1/youtube-manager/health/live`, `/api/v1/youtube-manager/health/ready` | GET, HEAD | local readiness |
| `/api/v1/youtube-manager/session` | GET, DELETE | GET creates a per-browser session after exact local-origin validation when none exists; DELETE revokes the current session and requires CSRF |
| `/api/v1/youtube-manager/oauth/authorize` | POST | authenticated session and CSRF |
| `/api/v1/youtube-manager/oauth/callback` | GET | one-time OAuth state and PKCE |
| `/api/v1/youtube-manager/accounts` | GET | authenticated owner scope |
| `/api/v1/youtube-manager/accounts/:id` | DELETE | owner scope, CSRF and remote revoke |
| `/api/v1/youtube-manager/drafts` | GET, POST | owner scope; POST also requires CSRF |
| `/api/v1/youtube-manager/drafts/:id` | PATCH | owner scope and CSRF |
| `/api/v1/youtube-manager/drafts/:id/ready`, `/cancel`, `/submit` | POST | owner scope and CSRF; submit also requires explicit confirmation |
| `/api/v1/youtube-manager/submissions` | GET | authenticated owner-scoped history |
| `/api/v1/youtube-manager/comments/:submissionId` | PATCH | owner-scoped successful comment ID, authenticated session and CSRF; updates the existing YouTube comment |
| `/api/v1/youtube-manager/video-url` | GET, HEAD | authenticated local browser session; reads the installation-wide selected video URL and revision |
| `/api/v1/youtube-manager/video-url` | PUT | authenticated session, exact loopback request context and CSRF; revision-checked shared URL update or clear |

## Verification map

- Harvester composition and optional API lifecycle: `src/infrastructure/http/start-trading-history-api.test.js`, `src/infrastructure/http/youtube-manager-api-mount.test.js`.
- Local session creation, owner persistence, hashing and revocation: `src/youtube-manager/infrastructure/persistence/create-local-session-repository.local-access.test.js`.
- OAuth, owner isolation, encryption, draft/submission idempotency and UNKNOWN behavior: colocated tests under `src/youtube-manager/`.
- Shared database migration isolation: `packages/db/src/infrastructure/sqlite/migration-runner.test.js` and `src/youtube-manager/infrastructure/persistence/youtube-manager-persistence.test.js`.
- System UI API and availability gating: `apps/system-ui/src/app/features/youtube-manager/api.spec.ts`, `apps/system-ui/src/app/app-navigation.spec.ts` and `apps/system-ui/src/app/app.spec.ts`.

Offline tests use deterministic fakes. They do not use real Google credentials, publish public comments or perform live trading operations. Deployment-owned OAuth consent verification remains a deployment acceptance task; do not claim them passed from repository CI.
