/**
 * Dedicated YouTube Manager SQLite schema. It is never applied to the
 * trading-history database or MongoDB Ledger persistence.
 */
const YOUTUBE_MANAGER_SCHEMA_SQL = `
    CREATE TABLE youtube_accounts (
      id TEXT PRIMARY KEY NOT NULL,
      owner_id TEXT NOT NULL CHECK (length(trim(owner_id)) > 0),
      google_subject TEXT NOT NULL CHECK (length(trim(google_subject)) > 0),
      email TEXT,
      display_name TEXT,
      status TEXT NOT NULL CHECK (status IN ('connected', 'reauthorization_required', 'revoked', 'disconnected')),
      scopes_json TEXT NOT NULL CHECK (json_valid(scopes_json)),
      refresh_token_ciphertext TEXT,
      refresh_token_nonce TEXT,
      refresh_token_tag TEXT,
      encryption_key_version TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      disconnected_at TEXT,
      UNIQUE (owner_id, google_subject),
      UNIQUE (id, owner_id),
      CHECK (status != 'connected' OR refresh_token_ciphertext IS NOT NULL),
      CHECK (status NOT IN ('revoked', 'disconnected') OR refresh_token_ciphertext IS NULL),
      CHECK (
        (refresh_token_ciphertext IS NULL AND refresh_token_nonce IS NULL AND refresh_token_tag IS NULL AND encryption_key_version IS NULL)
        OR
        (refresh_token_ciphertext IS NOT NULL AND refresh_token_nonce IS NOT NULL AND refresh_token_tag IS NOT NULL AND encryption_key_version IS NOT NULL)
      )
    );
    CREATE INDEX youtube_accounts_owner_status_idx
      ON youtube_accounts(owner_id, status, updated_at DESC);

    CREATE TABLE oauth_transactions (
      state_hash TEXT PRIMARY KEY NOT NULL,
      owner_id TEXT NOT NULL CHECK (length(trim(owner_id)) > 0),
      redirect_uri TEXT NOT NULL,
      pkce_verifier_ciphertext TEXT NOT NULL,
      pkce_verifier_nonce TEXT NOT NULL,
      pkce_verifier_tag TEXT NOT NULL,
      encryption_key_version TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      created_at TEXT NOT NULL,
      dashboard_origin TEXT NOT NULL DEFAULT 'http://127.0.0.1:4200'
    );
    CREATE INDEX oauth_transactions_expiry_idx ON oauth_transactions(expires_at);

    CREATE TABLE comment_drafts (
      id TEXT PRIMARY KEY NOT NULL,
      owner_id TEXT NOT NULL CHECK (length(trim(owner_id)) > 0),
      account_id TEXT NOT NULL,
      video_id TEXT NOT NULL CHECK (length(trim(video_id)) > 0),
      body TEXT NOT NULL CHECK (length(trim(body)) > 0),
      status TEXT NOT NULL CHECK (status IN ('draft', 'ready', 'cancelled')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (id, owner_id),
      UNIQUE (id, owner_id, account_id),
      FOREIGN KEY (account_id, owner_id) REFERENCES youtube_accounts(id, owner_id) ON DELETE RESTRICT
    );
    CREATE INDEX comment_drafts_owner_updated_idx ON comment_drafts(owner_id, updated_at DESC);

    CREATE TABLE comment_submissions (
      id TEXT PRIMARY KEY NOT NULL,
      owner_id TEXT NOT NULL CHECK (length(trim(owner_id)) > 0),
      draft_id TEXT NOT NULL,
      account_id TEXT NOT NULL,
      submission_key TEXT NOT NULL UNIQUE,
      attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
      status TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed', 'unknown')),
      youtube_comment_id TEXT,
      error_code TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT,
      UNIQUE (draft_id, attempt_number),
      FOREIGN KEY (draft_id, owner_id) REFERENCES comment_drafts(id, owner_id) ON DELETE RESTRICT,
      FOREIGN KEY (draft_id, owner_id, account_id) REFERENCES comment_drafts(id, owner_id, account_id) ON DELETE RESTRICT
    );
    CREATE INDEX comment_submissions_owner_created_idx ON comment_submissions(owner_id, created_at DESC);

    CREATE TABLE youtube_manager_identity (
      singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
      owner_id TEXT NOT NULL UNIQUE CHECK (length(trim(owner_id)) > 0),
      created_at TEXT NOT NULL
    );
    CREATE TABLE youtube_manager_pairing_state (
      singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
      pairing_code_hash TEXT NOT NULL,
      consumed_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE youtube_manager_sessions (
      session_hash TEXT PRIMARY KEY NOT NULL,
      owner_id TEXT NOT NULL,
      csrf_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      FOREIGN KEY (owner_id) REFERENCES youtube_manager_identity(owner_id) ON DELETE CASCADE
    );
    CREATE INDEX youtube_manager_sessions_owner_expiry_idx
      ON youtube_manager_sessions(owner_id, expires_at);
  `

function migrateYouTubeManagerTables(transaction) {
  transaction.exec(YOUTUBE_MANAGER_SCHEMA_SQL)
}

function addSubmissionErrorExplanations(transaction) {
  transaction.exec("ALTER TABLE comment_submissions ADD COLUMN error_message TEXT")
}

function removeLocalPairingState(transaction) {
  transaction.exec('DROP TABLE IF EXISTS youtube_manager_pairing_state')
}

function addYouTubeChannelProfile(transaction) {
  transaction.exec("ALTER TABLE youtube_accounts ADD COLUMN youtube_channel_id TEXT")
  transaction.exec("ALTER TABLE youtube_accounts ADD COLUMN channel_title TEXT")
  transaction.exec("ALTER TABLE youtube_accounts ADD COLUMN avatar_url TEXT")
}

function addRefreshTokenUpdatedAt(transaction) {
  transaction.exec("ALTER TABLE youtube_accounts ADD COLUMN refresh_token_updated_at TEXT")
  transaction.exec("UPDATE youtube_accounts SET refresh_token_updated_at = created_at WHERE refresh_token_ciphertext IS NOT NULL")
}

function addSharedVideoUrlSetting(transaction) {
  transaction.exec("CREATE TABLE youtube_manager_video_url (singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1), video_url TEXT NOT NULL CHECK (length(video_url) <= 2048), revision INTEGER NOT NULL CHECK (revision >= 0), updated_at TEXT NOT NULL)")
  transaction.prepare("INSERT INTO youtube_manager_video_url (singleton, video_url, revision, updated_at) VALUES (1, ?, 0, ?)").run("", new Date().toISOString())
}

export const YOUTUBE_MANAGER_RELATIONAL_MIGRATIONS = Object.freeze([
  Object.freeze({
    version: 1,
    name: "harvester-youtube-manager",
    checksumSource: YOUTUBE_MANAGER_SCHEMA_SQL,
    up: migrateYouTubeManagerTables,
  }),
  Object.freeze({
    version: 2,
    name: "youtube-submission-error-explanations",
    checksumSource: "ALTER TABLE comment_submissions ADD COLUMN error_message TEXT",
    up: addSubmissionErrorExplanations,
  }),
  Object.freeze({
    version: 3,
    name: "youtube-account-channel-profile",
    checksumSource: "ALTER TABLE youtube_accounts ADD COLUMN youtube_channel_id TEXT; ALTER TABLE youtube_accounts ADD COLUMN channel_title TEXT; ALTER TABLE youtube_accounts ADD COLUMN avatar_url TEXT",
    up: addYouTubeChannelProfile,
  }),
  Object.freeze({
    version: 4,
    name: 'remove-obsolete-local-pairing-state',
    checksumSource: 'DROP TABLE IF EXISTS youtube_manager_pairing_state',
    up: removeLocalPairingState,
  }),
  Object.freeze({
    version: 5,
    name: "track-refresh-token-credential-age",
    checksumSource: "ALTER TABLE youtube_accounts ADD COLUMN refresh_token_updated_at TEXT; UPDATE youtube_accounts SET refresh_token_updated_at = created_at WHERE refresh_token_ciphertext IS NOT NULL",
    up: addRefreshTokenUpdatedAt,
  }),
  Object.freeze({
    version: 6,
    name: "persist-shared-selected-video-url",
    checksumSource: "CREATE TABLE youtube_manager_video_url (singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1), video_url TEXT NOT NULL CHECK (length(video_url) <= 2048), revision INTEGER NOT NULL CHECK (revision >= 0), updated_at TEXT NOT NULL); INSERT INTO youtube_manager_video_url (singleton, video_url, revision, updated_at) VALUES (1, ?, 0, ?)",
    up: addSharedVideoUrlSetting,
  }),
])
