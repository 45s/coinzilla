# YouTube Manager database

**Owner:** `apps/youtube-manager`
**Database infrastructure:** `@coinzilla/db`
**Engine:** Node.js built-in SQLite via `createSqliteDatabase`

This document describes the actual application migration in `src/infrastructure/persistence/youtube-manager-migrations.js`. The app owns the relational schema; `@coinzilla/db` owns SQLite connection lifecycle, transactions, WAL, foreign-key enforcement, checksummed migration history and backup/restore primitives.

## Entity relationship

```mermaid
erDiagram
    YOUTUBE_MANAGER_IDENTITY ||--o{ YOUTUBE_MANAGER_SESSIONS : authenticates
    YOUTUBE_ACCOUNTS ||--o{ COMMENT_DRAFTS : owns
    COMMENT_DRAFTS ||--o{ COMMENT_SUBMISSIONS : attempts
    YOUTUBE_MANAGER_IDENTITY {
        int singleton PK
        text owner_id UK
        text created_at
    }
    YOUTUBE_MANAGER_SESSIONS {
        text session_hash PK
        text owner_id FK
        text csrf_hash
        text created_at
        text expires_at
        text revoked_at
    }
    YOUTUBE_MANAGER_PAIRING_STATE {
        int singleton PK
        text pairing_code_hash
        text consumed_at
        text updated_at
    }
    YOUTUBE_ACCOUNTS {
        text id PK
        text owner_id
        text google_subject
        text status
        text scopes_json
        text refresh_token_ciphertext
        text refresh_token_nonce
        text refresh_token_tag
        text encryption_key_version
    }
    OAUTH_TRANSACTIONS {
        text state_hash PK
        text owner_id
        text pkce_verifier_ciphertext
        text pkce_verifier_nonce
        text pkce_verifier_tag
        text encryption_key_version
        text expires_at
        text consumed_at
    }
    COMMENT_DRAFTS {
        text id PK
        text owner_id
        text account_id FK
        text video_id
        text body
        text status
    }
    COMMENT_SUBMISSIONS {
        text id PK
        text owner_id
        text draft_id FK
        text account_id FK
        text submission_key UK
        int attempt_number
        text status
        text youtube_comment_id
        text error_code
    }
```

The local pairing migration creates one stable `owner_id` for this single-user installation. It does not claim to authenticate a remote Coinzilla account or support multiple human users. Account identity is unique per owner, not globally. Composite foreign keys include `owner_id`, so a draft or submission cannot reference another owner's account even if an identifier is guessed.

The pairing state stores only a hash of the deployment-managed one-time pairing code and a consumption timestamp. Rotating the configured code resets the one-time gate. Session identifiers and CSRF tokens are generated with 256 bits of randomness; only their SHA-256 hashes are persisted. Sessions are owner-scoped, expire after 12 hours and can be revoked. The raw session ID exists only in an HttpOnly cookie; the CSRF token is delivered separately and protected by a Secure SameSite cookie plus double-submit header validation on logout.

## Credential and OAuth state safety

- Refresh tokens have no plaintext column. A complete envelope requires ciphertext, nonce, authentication tag and encryption-key version; SQLite rejects partial envelopes. An account cannot be marked connected without the encrypted refresh-token envelope, and revoked/disconnected accounts cannot retain it.
- PKCE verifier material is represented only by an encrypted envelope. OAuth state is represented by a hash, not the raw state value.
- This schema does not itself perform encryption. OAuth remains disabled until authenticated encryption, key provisioning/rotation, redaction and recovery are implemented and tested.
- Do not persist access tokens unless a separately reviewed, short-lived cache contract requires it. Never return credentials from API routes.
- OAuth transaction rows have explicit expiry and consumption timestamps; callback code must enforce one-time use and expiry transactionally.

## Comment outcome model

A draft is explicitly assigned to one owner and one connected account. A submission records an attempt number and unique idempotency key. Status values distinguish `pending`, `succeeded`, `failed` and `unknown`; an ambiguous network outcome must remain `unknown` until reconciled and must not be reported as success. The schema does not implement submission or retries.

## Startup and migration lifecycle

```mermaid
sequenceDiagram
    participant Process as YouTube Manager process
    participant Config as Validated configuration
    participant SQLite as @coinzilla/db / SQLite
    participant Migrations as App-owned migrations
    participant HTTP as HTTP server
    Process->>Config: resolve host, port, filename, timeout
    Process->>SQLite: connect(filename, timeout)
    SQLite->>SQLite: enable WAL and foreign keys
    Process->>Migrations: migrate(versioned definitions)
    Migrations->>SQLite: create/validate schema_migrations
    Migrations->>SQLite: apply pending DDL atomically
    alt connection or migration fails
        SQLite-->>Process: failure
        Process->>SQLite: close partial connection
        Process-->>Process: startup fails (no memory fallback)
    else schema ready
        Migrations-->>Process: applied versions
        Process->>HTTP: listen
        HTTP-->>Process: readiness enabled
    end
    Process->>HTTP: stop accepting requests on shutdown
    HTTP->>SQLite: close after HTTP drain
```

Migrations are immutable after application: `@coinzilla/db` stores a checksum of each synchronous `up` callback. Add a new monotonically increasing version for schema changes; never edit an applied migration. The startup factory closes SQLite if connection or migration initialization fails and preserves both initialization and cleanup failures.

## Operational constraints

- Default file: `./data/youtube-manager.sqlite` relative to the process working directory.
- SQLite uses WAL for file-backed databases and enforces foreign keys on each connection.
- WAL coordinates processes on the same host; do not use network filesystems or expect multi-host concurrent writers.
- Use `createSqliteDatabase.backup()` from the `@coinzilla/db` API for consistent online backups. Do not copy only the main database file while the service is running.
- Retention, backup rotation, filesystem permissions, encryption-at-rest of the database file, off-site copies and restore drills remain application/deployment responsibilities.
- Pairing/session routes expose only authentication state and never database rows or owner identifiers. Account/OAuth/comment data routes remain disabled until the complete application authorization and CSRF boundary is reviewed.
