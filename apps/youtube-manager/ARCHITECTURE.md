# YouTube Manager — Architecture

## 1. Isolation boundary

YouTube Manager is a standalone application under `apps/youtube-manager`. It does not import Harvester, Broker, exchange, strategy or trading application modules. The Dashboard is a client only; it never receives Google credentials.

The service binds to `127.0.0.1` and accepts only configured exact Dashboard origins. The current identity model is one paired local installation owner, not a remote Coinzilla identity.

## 2. Dependency direction

```mermaid
flowchart TB
  UI["Dashboard YouTube Manager page"] --> API["Typed YouTube Manager API client"]
  API --> HTTP["Local HTTP server"]
  HTTP --> APP["Application use cases"]
  APP --> DOMAIN["Domain validation and video ID parser"]
  APP --> REPOS["Persistence repositories"]
  APP --> GOOGLE["Google account use cases"]
  APP --> YT["Single-comment YouTube API adapter"]
  REPOS --> DB["@coinzilla/db · SQLite"]
  GOOGLE --> GOOGLESDK["@coinzilla/google-services"]
  GOOGLE --> CRYPTO["AES-256-GCM credential cipher"]
  REPOS --> CRYPTO
  BACKUP["Encrypted backup service"] --> DB
  BACKUP --> CRYPTO
```

The Dashboard communicates only through the HTTP API. Application use cases own business orchestration; repositories own persistence and owner scoping; infrastructure adapters own external protocols and SQLite details.

## 3. Composition root

`src/index.js` is the composition root. It:

1. resolves strict loopback, database, OAuth, key-ring and backup configuration;
2. opens the SQLite database and applies app-owned migrations;
3. initializes local installation identity and pairing state;
4. rotates persisted refresh-token and pending PKCE envelopes to the active key version;
5. marks interrupted pending comment submissions as unknown;
6. composes Google OAuth through `@coinzilla/google-services`, the YouTube Data API adapter, draft/submission repositories and HTTP routes;
7. starts encrypted WAL-aware backup scheduling when the deployment key ring is configured;
8. closes the backup scheduler, HTTP server and database in order.

No module reads a local `.env` file. Deployment configuration is supplied through the process environment or the deployment's secret/configuration manager.

## 4. Local trust boundary

```mermaid
sequenceDiagram
  participant D as Dashboard
  participant S as Local service
  participant DB as SQLite
  D->>S: POST /pairing + one-time pairing code
  S->>S: validate loopback Host, exact Origin and Fetch Metadata
  S->>DB: consume pairing-code hash once; persist session/CSRF hashes
  S-->>D: HttpOnly session cookie + readable CSRF cookie
  D->>S: authenticated GET with session cookie
  S->>DB: resolve unexpired, non-revoked session
  S-->>D: safe local session status
  D->>S: mutation + session cookie + CSRF cookie/header
  S->>S: compare cookie/header and validate CSRF hash
  S->>DB: owner-scoped operation
```

Session and CSRF raw values exist only at issuance/request boundaries. The database stores hashes. The session cookie is HttpOnly and scoped to `/api/v1`; the separate CSRF cookie is readable by the Dashboard at `/` and is echoed in the request header.

## 5. OAuth and account flow

```mermaid
sequenceDiagram
  participant D as Dashboard
  participant S as YouTube Manager
  participant O as Google OAuth
  participant DB as SQLite
  D->>S: POST /oauth/authorize (CSRF protected)
  S->>DB: persist state hash, encrypted PKCE verifier, redirect URI and Dashboard origin
  S-->>D: Google authorization URL
  D->>O: authorization code + PKCE challenge
  O-->>D: redirect to local callback with code/state
  D->>S: GET /oauth/callback
  S->>DB: consume state once; decrypt verifier
  S->>O: exchange code through @coinzilla/google-services
  O-->>S: access token + refresh token + granted scopes
  S->>O: authenticated userinfo lookup
  O-->>S: stable Google subject and safe profile metadata
  S->>DB: encrypt refresh token and upsert owner-scoped account
  S-->>D: redirect to the initiating Dashboard origin
```

The OAuth state is one-time and short-lived. The callback is bound to the configured redirect URI and the exact Dashboard origin that initiated authorization. The application requests only OpenID identity scopes and `youtube.force-ssl` for comment management.

## 6. Draft and submission flow

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> ready: operator prepares
  ready --> draft: operator edits
  draft --> cancelled: operator cancels
  ready --> pending: explicit per-comment confirmation
  pending --> succeeded: complete YouTube response
  pending --> failed: definite rejection
  pending --> unknown: ambiguous outcome or interrupted process
  failed --> pending: new explicit confirmation
  succeeded --> [*]
  unknown --> [*]
  cancelled --> [*]
```

A submission request carries only a draft ID, a unique confirmation key and `confirmed: true`. The server loads the assigned account/video/comment from the draft. The repository commits a pending idempotency record before the external request. Replayed keys return that record without a second API call. Unknown outcomes lock the draft.

## 7. API route groups

| Route | Methods | Trust boundary |
|---|---|---|
| `/api/v1/health` | GET, HEAD | local readiness |
| `/api/v1/pairing` | POST | exact loopback origin + one-time code |
| `/api/v1/session` | GET, DELETE | local session; DELETE also requires CSRF |
| `/api/v1/oauth/authorize` | POST | session + CSRF |
| `/api/v1/oauth/callback` | GET | one-time OAuth state + PKCE |
| `/api/v1/accounts` | GET | authenticated owner scope |
| `/api/v1/accounts/:id` | DELETE | owner scope + CSRF + remote revoke |
| `/api/v1/drafts` | GET, POST | owner scope; POST also CSRF |
| `/api/v1/drafts/:id` | PATCH | owner scope + CSRF |
| `/api/v1/drafts/:id/ready` | POST | owner scope + CSRF |
| `/api/v1/drafts/:id/cancel` | POST | owner scope + CSRF |
| `/api/v1/drafts/:id/submit` | POST | owner scope + CSRF + explicit confirmation |
| `/api/v1/submissions` | GET | authenticated owner-scoped history |

There is no batch comment submission endpoint.

## 8. External adapters

- **Google OAuth:** `@coinzilla/google-services` handles authorization URL creation, authorization-code/PKCE exchange, refresh, userinfo and revocation. The app selects the minimum scopes and owns state, persistence, encryption and account lifecycle.
- **YouTube Data API:** `createYoutubeDataApi` issues one `commentThreads.insert` request for one top-level comment. Definite API rejections become failed outcomes; network/server/response ambiguity becomes unknown.
- **SQLite:** `@coinzilla/db` provides the SQLite connection, transaction and WAL-aware online backup/restore primitives. The app owns schema, migrations, retention, backup encryption and restore validation.

## 9. Data and key lifecycle

- Session/pairing/CSRF secrets are hashed.
- OAuth state is hashed; PKCE verifier is encrypted.
- Google refresh tokens are encrypted with owner/account identity as associated data.
- Backup snapshots are created through the online backup API, encrypted with the active key version and published atomically.
- Startup rotates stored refresh tokens and unexpired PKCE verifiers to the active key version.
- Restore refuses overwrite, validates SQLite integrity/foreign keys and rotates restored credential envelopes.
- Retained backups require their corresponding historical key versions until they are removed.

See [DATABASE.md](./DATABASE.md), [SPEC.md](./SPEC.md) and [README.md](./README.md).
