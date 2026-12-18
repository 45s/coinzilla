# YouTube Manager database

**Owner:** `apps/youtube-manager`  
**Database infrastructure:** `@coinzilla/db`  
**Engine:** Node.js built-in SQLite via `createSqliteDatabase`

The app owns the relational schema and migration history. `@coinzilla/db` owns SQLite connection lifecycle, transactions, WAL, foreign-key enforcement, checksummed migrations and the online backup/restore primitives.

## Entity relationship

```mermaid
erDiagram
    YOUTUBE_MANAGER_IDENTITY ||--o{ YOUTUBE_MANAGER_SESSIONS : authenticates
    YOUTUBE_ACCOUNTS ||--o{ COMMENT_DRAFTS : assigned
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
        text email
        text display_name
        text status
        text scopes_json
        text refresh_token_ciphertext
        text refresh_token_nonce
        text refresh_token_tag
        text encryption_key_version
        text created_at
        text updated_at
        text disconnected_at
    }
    OAUTH_TRANSACTIONS {
        text state_hash PK
        text owner_id
        text redirect_uri
        text dashboard_origin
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
        text created_at
        text updated_at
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
        text created_at
        text completed_at
    }
```

The local pairing migration creates one stable `owner_id` for this single-user installation. It does not claim to authenticate a remote Coinzilla account or support multiple human users. Account identity is unique per owner, not globally. Composite foreign keys include `owner_id`, so a draft or submission cannot reference another owner's account even if an identifier is guessed.

The pairing state stores only a hash of the deployment-managed one-time pairing code and a consumption timestamp. Rotating the configured code resets the one-time gate. Session identifiers and CSRF tokens are generated with 256 bits of randomness; only their SHA-256 hashes are persisted. Sessions are owner-scoped, expire after 12 hours and can be revoked. The raw session ID exists only in an HttpOnly cookie scoped to `/api/v1`; the CSRF token is delivered separately in a Secure SameSite cookie readable at `/` and validated through the double-submit header on every mutation.

## Migration history

| Version | Responsibility |
|---|---|
| 1 | Owner-scoped YouTube accounts, OAuth transaction envelope fields, assigned comment drafts and durable comment submissions. |
| 2 | Single-installation identity, hashed pairing state and hashed expiring/revocable Dashboard sessions. |
| 3 | Persist the initiating Dashboard origin on OAuth transactions so callbacks redirect only to the origin that initiated authorization. |

Migrations are immutable after application: `@coinzilla/db` stores a checksum of each synchronous `up` callback. Add a new monotonically increasing version for schema changes; never edit an applied migration.

## Credential and OAuth state safety

- Refresh tokens have no plaintext column. A complete AES-256-GCM envelope requires ciphertext, nonce, authentication tag and encryption-key version; SQLite rejects partial envelopes. An account cannot be marked connected without an encrypted refresh-token envelope, and revoked/disconnected accounts cannot retain it.
- PKCE verifier material is represented only by an authenticated-encryption envelope. OAuth state is represented by a hash, not the raw state value.
- Associated data binds refresh-token envelopes to owner/account identity and PKCE envelopes to owner/state identity.
- The deployment-managed versioned key ring is supplied through `YOUTUBE_MANAGER_CREDENTIAL_KEYS` and `YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION`. New envelopes use the active version. Startup rotates persisted refresh-token and unexpired PKCE envelopes to the active version; startup fails closed if a required historical key is missing.
- OAuth transport uses the shared `@coinzilla/google-services` package. The app owns state/PKCE persistence, scope selection, account lifecycle and credential encryption.
- Access tokens remain in process memory only. Never return credentials from API routes or write them to logs, traces, diagnostics or browser storage.

## Comment outcome model

A draft is explicitly assigned to one owner and one connected account. A submission records an attempt number and unique idempotency key. Status values distinguish `pending`, `succeeded`, `failed` and `unknown`. The application commits `pending` before calling YouTube. Duplicate keys return the existing record without repeating the mutation. Pending/unknown/succeeded attempts lock the draft; only a definite failed outcome permits a new explicit attempt.

A network/server/response ambiguity remains `unknown` and is never reported as success. Startup and restore recovery convert interrupted pending rows to unknown; no automatic replay is performed.

## Startup and migration lifecycle

```mermaid
sequenceDiagram
    participant Process as YouTube Manager process
    participant Config as Validated configuration
    participant SQLite as @coinzilla/db / SQLite
    participant Migrations as App-owned migrations
    participant Recovery as App recovery
    participant Backup as Encrypted backup service
    participant HTTP as HTTP server
    Process->>Config: resolve loopback, DB, OAuth, key and backup settings
    Process->>SQLite: connect(filename, timeout)
    SQLite->>SQLite: enable WAL and foreign keys
    Process->>Migrations: migrate(versioned definitions)
    Migrations->>SQLite: apply pending DDL atomically
    Process->>Recovery: initialize local identity/session
    Recovery->>SQLite: rotate credentials and PKCE envelopes
    Recovery->>SQLite: mark interrupted submissions unknown
    Process->>HTTP: listen on 127.0.0.1
    Process->>Backup: create initial encrypted online backup and schedule retention
    HTTP-->>Process: readiness enabled
    Process->>Backup: stop scheduler and await active backup on shutdown
    Process->>HTTP: stop accepting requests and drain
    HTTP->>SQLite: close after HTTP drain
```

The startup factory closes SQLite if connection or migration initialization fails and preserves both initialization and cleanup failures. The service does not fall back to an in-memory database.

## Backup and restore

- Backups use `database.backup({ destination })` from the shared `@coinzilla/db` online backup API. This uses SQLite's native backup mechanism and includes committed WAL content; never copy only the live main database file.
- The app encrypts the snapshot with AES-256-GCM using the active credential key version and filename-bound associated data. The encrypted envelope is atomically published with mode `0600` in a mode `0700` directory. Plaintext snapshots are created in private temporary directories and removed after use.
- Backup scheduling starts at service startup and repeats at the configured interval. Retention deletes only older files matching the YouTube Manager backup naming convention.
- Restore decrypts and validates the envelope, then calls the shared `restoreSqliteDatabase` API. The shared API validates SQLite integrity and foreign keys and refuses to overwrite an existing target. The restore command opens the schema, marks interrupted submissions unknown and rotates restored credential/PKCE envelopes to the active key version.
- Keep every key version needed by retained backup files until those files expire or are re-encrypted. Restore requires the matching key version. Backups contain comment drafts and history, so keep them on local same-host storage with restricted access.

## Operational constraints

- Default file: `./data/youtube-manager.sqlite` relative to the process working directory.
- SQLite uses WAL for file-backed databases and enforces foreign keys on each connection.
- WAL coordinates processes on the same host; do not use network filesystems or expect multi-host concurrent writers.
- Account, OAuth, draft and submission routes are enabled only behind the paired local session, owner scope, exact origin/Host checks and CSRF protection.
- No batch submission route exists. Every public comment requires a separate explicit confirmation.
