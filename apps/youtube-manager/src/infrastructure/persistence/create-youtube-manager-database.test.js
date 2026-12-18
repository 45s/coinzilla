import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { createYoutubeManagerDatabase } from "./create-youtube-manager-database.js"
import { YOUTUBE_MANAGER_MIGRATIONS } from "./youtube-manager-migrations.js"

test("creates the versioned YouTube Manager relational schema", async () => {
  const database = await createYoutubeManagerDatabase({ filename: ":memory:" })
  try {
    const tables = database.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    ).all().map(({ name }) => name)
    for (const table of ["schema_migrations", "youtube_accounts", "oauth_transactions", "comment_drafts", "comment_submissions", "youtube_manager_identity", "youtube_manager_pairing_state", "youtube_manager_sessions"]) {
      assert.ok(tables.includes(table), `The initial migration must create the ${table} table.`)
    }
    const migrations = database.prepare(
      "SELECT version, name FROM schema_migrations ORDER BY version",
    ).all().map((row) => ({ ...row }))
    assert.deepEqual(migrations, [
      { version: 1, name: "youtube-manager-initial-schema" },
      { version: 2, name: "youtube-manager-local-session-identity" },
      { version: 3, name: "oauth-dashboard-origin-binding" },
    ],
      "A fresh database must record the initial schema and local identity/session migrations.")
  } finally {
    await database.close()
  }
})

test("stores refresh credentials only as a complete encrypted envelope", async () => {
  const database = await createYoutubeManagerDatabase({ filename: ":memory:" })
  try {
    const columns = database.prepare("PRAGMA table_info(youtube_accounts)").all()
    const names = columns.map(({ name }) => name)
    assert.ok(names.includes("refresh_token_ciphertext"), "Account persistence must provide a ciphertext column for encrypted refresh tokens.")
    assert.ok(names.includes("refresh_token_nonce"), "Authenticated encryption must persist the nonce separately.")
    assert.ok(names.includes("refresh_token_tag"), "Authenticated encryption must persist the authentication tag separately.")
    assert.ok(names.includes("encryption_key_version"), "Encrypted credentials must identify the key version needed for rotation.")
    assert.equal(names.includes("refresh_token"), false, "The schema must never provide a plaintext refresh-token column.")
    assert.throws(() => database.prepare(
      "INSERT INTO youtube_accounts (id, owner_id, google_subject, status, scopes_json, refresh_token_ciphertext, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("a1", "u1", "g1", "reauthorization_required", "[]", "plaintext-is-not-an-envelope", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"),
    /CHECK constraint failed/,
    "A partial encrypted-token envelope must be rejected by SQLite.")
  } finally {
    await database.close()
  }
})

test("enforces owner-scoped Google identity and account ownership foreign keys", async () => {
  const database = await createYoutubeManagerDatabase({ filename: ":memory:" })
  try {
    const insertAccount = database.prepare(
      "INSERT INTO youtube_accounts (id, owner_id, google_subject, status, scopes_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    insertAccount.run("a1", "owner-1", "google-1", "reauthorization_required", "[]", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z")
    assert.throws(() => insertAccount.run(
      "a2", "owner-1", "google-1", "reauthorization_required", "[]", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z",
    ), /UNIQUE constraint failed/,
    "One Coinzilla owner must not link the same Google identity twice.")
    assert.throws(() => database.prepare(
      "INSERT INTO comment_drafts (id, owner_id, account_id, video_id, body, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("d1", "owner-2", "a1", "video-1", "hello", "draft", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"),
    /FOREIGN KEY constraint failed/,
    "A draft must not reference another owner's connected account.")
  } finally {
    await database.close()
  }
})

test("applies migrations idempotently and persists the schema across connections", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises")
  const { join } = await import("node:path")
  const { tmpdir } = await import("node:os")
  const directory = await mkdtemp(join(tmpdir(), "youtube-manager-db-"))
  const filename = join(directory, "manager.sqlite")
  try {
    const first = await createYoutubeManagerDatabase({ filename })
    first.prepare(
      "INSERT INTO youtube_accounts (id, owner_id, google_subject, status, scopes_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run("a1", "owner-1", "google-1", "reauthorization_required", "[]", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z")
    await first.close()
    const second = await createYoutubeManagerDatabase({ filename })
    try {
      const account = {
        ...second.prepare("SELECT owner_id, google_subject FROM youtube_accounts WHERE id = ?").get("a1"),
      }
      assert.deepEqual(account, {
        owner_id: "owner-1",
        google_subject: "google-1",
      },
        "A file-backed SQLite database must retain account metadata after process-style reconnection.")
      assert.equal(second.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get().count, 3,
        "Restarting the service must not duplicate an already-applied schema migration.")
    } finally {
      await second.close()
    }
  } finally {
    await rm(directory, {
      recursive: true,
      force: true,
    })
  }
})

test("fails startup when SQLite cannot open the configured database path", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises")
  const { join } = await import("node:path")
  const { tmpdir } = await import("node:os")
  const directory = await mkdtemp(join(tmpdir(), "youtube-manager-invalid-db-"))
  try {
    await assert.rejects(
      createYoutubeManagerDatabase({ filename: directory }),
      /unable to open database file|cannot open/i,
      "The service must fail startup rather than silently fall back to in-memory storage when its persistent database cannot open.",
    )
  } finally {
    await rm(directory, {
      recursive: true,
      force: true,
    })
  }
})

test("requires a submission to use the account assigned to its draft", async () => {
  const database = await createYoutubeManagerDatabase({ filename: ":memory:" })
  try {
    const insertAccount = database.prepare(
      "INSERT INTO youtube_accounts (id, owner_id, google_subject, status, scopes_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    insertAccount.run("a1", "owner-1", "google-1", "reauthorization_required", "[]", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z")
    insertAccount.run("a2", "owner-1", "google-2", "reauthorization_required", "[]", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z")
    database.prepare(
      "INSERT INTO comment_drafts (id, owner_id, account_id, video_id, body, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("d1", "owner-1", "a1", "video-1", "hello", "ready", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z")
    assert.throws(() => database.prepare(
      "INSERT INTO comment_submissions (id, owner_id, draft_id, account_id, submission_key, attempt_number, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("s1", "owner-1", "d1", "a2", "key-1", 1, "pending", "2026-01-01T00:00:00.000Z"),
    /FOREIGN KEY constraint failed/,
    "A submission must use the same connected Google account that was explicitly assigned to its draft.")
  } finally {
    await database.close()
  }
})

test("does not mark an account connected without an encrypted refresh credential", async () => {
  const database = await createYoutubeManagerDatabase({ filename: ":memory:" })
  try {
    const insertAccount = database.prepare(
      "INSERT INTO youtube_accounts (id, owner_id, google_subject, status, scopes_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    assert.throws(() => insertAccount.run(
      "a1", "owner-1", "google-1", "connected", "[]", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z",
    ), /CHECK constraint failed/,
    "An account without an encrypted refresh credential must not be represented as connected.")
    assert.doesNotThrow(() => insertAccount.run(
      "a2", "owner-1", "google-2", "reauthorization_required", "[]", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z",
    ), "An account awaiting reauthorization may exist without a stored refresh credential.")
  } finally {
    await database.close()
  }
})

test("includes the complete schema definition in the immutable migration checksum", async () => {
  const database = await createYoutubeManagerDatabase({ filename: ":memory:" })
  try {
    const migrationSource = YOUTUBE_MANAGER_MIGRATIONS[0].up.toString()
    assert.match(migrationSource, /CREATE TABLE youtube_accounts/,
      "The migration callback source must contain its schema SQL so the migration checksum protects the actual DDL.")
    const stored = database.prepare(
      "SELECT checksum FROM schema_migrations WHERE version = 1",
    ).get()
    const expected = createHash("sha256").update(migrationSource).digest("hex")
    assert.equal(stored.checksum, expected,
      "The persisted migration checksum must identify the exact callback source applied to the database.")
  } finally {
    await database.close()
  }
})
