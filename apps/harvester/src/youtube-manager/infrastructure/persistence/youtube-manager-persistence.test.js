import assert from "node:assert/strict"
import test from "node:test"
import { createSqliteDatabase } from "@coinzilla/db"
import { initializeYoutubeManagerPersistence } from "./initialize-youtube-manager-persistence.js"
import { createLocalSessionRepository } from "./create-local-session-repository.js"
import { YOUTUBE_MANAGER_RELATIONAL_MIGRATIONS } from "./youtube-manager-migrations.js"

const EXPECTED_MIGRATIONS = Object.freeze([
  {
    version: 1,
    name: "harvester-youtube-manager",
  },
  {
    version: 2,
    name: "youtube-submission-error-explanations",
  },
  {
    version: 3,
    name: "youtube-account-channel-profile",
  },
  {
    version: 4,
    name: "remove-obsolete-local-pairing-state",
  },
  {
    version: 5,
    name: "track-refresh-token-credential-age",
  },
  {
    version: 6,
    name: "persist-shared-selected-video-url",
  },
])

async function createYoutubeDatabase() {
  const database = createSqliteDatabase({ filename: ":memory:" })
  await database.connect()
  return database
}

test("creates the YouTube schema in an independent database without trading-history tables", async () => {
  const database = await createYoutubeDatabase()
  try {
    await initializeYoutubeManagerPersistence({ database })
    const tables = database.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    ).all().map(({ name }) => name)
    for (const table of [
      "youtube_accounts", "oauth_transactions", "comment_drafts",
      "comment_submissions", "youtube_manager_identity",
      "youtube_manager_sessions", "youtube_manager_video_url", "youtube_manager_schema_migrations",
    ]) {
      assert.ok(tables.includes(table), `The dedicated YouTube database must contain ${table}.`)
    }
    assert.equal(tables.includes("youtube_manager_pairing_state"), false,
      "The forward migration must remove obsolete pairing state.")
    for (const tradingTable of ["orders", "fills", "fill_commissions", "schema_migrations"]) {
      assert.equal(tables.includes(tradingTable), false,
        `The YouTube database must not create or depend on trading-history table ${tradingTable}.`)
    }
    const migrations = database.prepare(
      "SELECT version, name FROM youtube_manager_schema_migrations ORDER BY version",
    ).all().map((row) => ({ ...row }))
    assert.deepEqual(migrations, EXPECTED_MIGRATIONS)
    const submissionColumns = database.prepare("PRAGMA table_info(comment_submissions)").all()
      .map((column) => column.name)
    const accountColumns = database.prepare("PRAGMA table_info(youtube_accounts)").all().map((column) => column.name)
    for (const column of ["youtube_channel_id", "channel_title", "avatar_url", "refresh_token_updated_at"]) {
      assert.ok(accountColumns.includes(column), `The account schema must include ${column}.`)
    }
    assert.ok(submissionColumns.includes("error_message"),
      "The YouTube-owned schema must persist safe submission explanations.");
  } finally {
    await database.close()
  }
})

function assertInitialSharedVideoUrl({ database }) {
  const setting = database.prepare(
    "SELECT video_url AS videoUrl, revision FROM youtube_manager_video_url WHERE singleton = 1",
  ).get()
  assert.deepEqual({ ...setting }, {
    videoUrl: "",
    revision: 0,
  }, "An existing YouTube database must gain an empty shared URL without altering owner or account data.")
}

test("upgrades an existing version-1 YouTube database without recreating its tables", async () => {
  const database = await createYoutubeDatabase()
  try {
    await database.migrate([YOUTUBE_MANAGER_RELATIONAL_MIGRATIONS[0]], {
      historyTable: "youtube_manager_schema_migrations",
    })
    await database.prepare(
      "INSERT INTO youtube_manager_identity (singleton, owner_id, created_at) VALUES (1, ?, ?)",
    ).run("existing-local-owner", "2026-12-01T00:00:00.000Z")
    await database.prepare(
      "INSERT INTO youtube_accounts (id, owner_id, google_subject, email, display_name, status, scopes_json, refresh_token_ciphertext, refresh_token_nonce, refresh_token_tag, encryption_key_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("existing-account", "existing-local-owner", "existing-google-subject", "existing@example.com", "Existing Channel", "connected", "[]", "ciphertext", "nonce", "tag", "v1", "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z")
    await database.prepare(
      "INSERT INTO youtube_accounts (id, owner_id, google_subject, email, display_name, status, scopes_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("account-without-credential", "existing-local-owner", "google-subject-without-credential", "no-token@example.com", "No Token", "reauthorization_required", "[]", "2026-12-02T00:00:00.000Z", "2026-12-02T00:00:00.000Z")
    const sessions = createLocalSessionRepository({ database })
    const existingSession = await sessions.createSession()

    await initializeYoutubeManagerPersistence({ database })

    const identity = database.prepare(
      "SELECT owner_id AS ownerId FROM youtube_manager_identity WHERE singleton = 1",
    ).get()
    assert.equal(identity.ownerId, "existing-local-owner",
      "The additive migration must preserve existing local YouTube ownership.")
    assert.equal(sessions.resolve(existingSession.sessionId).ownerId, "existing-local-owner",
      "The migration must preserve active browser sessions for the existing owner.")
    const existingAccount = database.prepare(
      "SELECT id, email, avatar_url AS avatarUrl, refresh_token_updated_at AS refreshTokenUpdatedAt FROM youtube_accounts WHERE id = ?",
    ).get("existing-account")
    assert.deepEqual({ ...existingAccount }, {
      id: "existing-account",
      email: "existing@example.com",
      avatarUrl: null,
      refreshTokenUpdatedAt: "2026-12-01T00:00:00.000Z",
    }, "The additive migration must preserve existing accounts and conservatively backfill token age from account creation.")
    const accountWithoutCredential = database.prepare(
      "SELECT refresh_token_updated_at AS refreshTokenUpdatedAt FROM youtube_accounts WHERE id = ?",
    ).get("account-without-credential")
    assert.equal(accountWithoutCredential.refreshTokenUpdatedAt, null,
      "The migration must not assign a refresh-token lifetime to accounts without a stored refresh credential.")
    assertInitialSharedVideoUrl({ database })
    const migrations = database.prepare(
      "SELECT version, name FROM youtube_manager_schema_migrations ORDER BY version",
    ).all().map((row) => ({ ...row }))
    assert.deepEqual(migrations, EXPECTED_MIGRATIONS)
    assert.equal(database.prepare("SELECT name FROM sqlite_master WHERE type = ? AND name = ?").get("table", "youtube_manager_pairing_state"), undefined,
      "The migration must remove the obsolete pairing-state table.")
    const columns = database.prepare("PRAGMA table_info(comment_submissions)").all()
      .map((column) => column.name)
    assert.ok(columns.includes("error_message"))
    const accountColumns = database.prepare("PRAGMA table_info(youtube_accounts)").all().map((column) => column.name)
    for (const column of ["youtube_channel_id", "channel_title", "avatar_url"]) {
      assert.ok(accountColumns.includes(column), `The additive migration must add ${column} without dropping existing accounts.`)
    }
  } finally {
    await database.close()
  }
})

test("rejects a missing or disconnected YouTube database", async () => {
  await assert.rejects(
    initializeYoutubeManagerPersistence({ database: null }),
    /own connected SQLite database/,
  )
  await assert.rejects(
    initializeYoutubeManagerPersistence({
      database: {
        state: "closed",
        migrate() {},
      },
    }),
    /own connected SQLite database/,
  )
})

test("a failed YouTube migration rolls back its own schema without requiring trading tables", async () => {
  const database = await createYoutubeDatabase()
  try {
    database.exec("CREATE TABLE oauth_transactions (existing_marker TEXT)")
    await assert.rejects(
      initializeYoutubeManagerPersistence({ database }),
      /already exists/,
    )
    assert.equal(database.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'youtube_accounts'",
    ).get(), undefined)
    assert.ok(database.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'oauth_transactions'",
    ).get())
  } finally {
    await database.close()
  }
})

test("stores credentials only as a complete authenticated-encryption envelope", async () => {
  const database = await createYoutubeDatabase()
  try {
    await initializeYoutubeManagerPersistence({ database })
    const names = database.prepare("PRAGMA table_info(youtube_accounts)").all().map(({ name }) => name)
    for (const column of ["refresh_token_ciphertext", "refresh_token_nonce", "refresh_token_tag", "encryption_key_version"]) {
      assert.ok(names.includes(column), `The schema must persist ${column}.`)
    }
    assert.equal(names.includes("refresh_token"), false)
    assert.throws(() => database.prepare(
      "INSERT INTO youtube_accounts (id, owner_id, google_subject, status, scopes_json, refresh_token_ciphertext, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("a1", "u1", "g1", "reauthorization_required", "[]", "partial", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"), /CHECK constraint failed/)
  } finally {
    await database.close()
  }
})


test("preserves the shared selected video URL across sessions and rejects stale writes", async () => {
  const database = await createYoutubeDatabase()
  try {
    await initializeYoutubeManagerPersistence({ database })
    const { createVideoUrlRepository } = await import("./create-video-url-repository.js")
    const firstBrowser = createVideoUrlRepository({ database })
    const secondBrowser = createVideoUrlRepository({ database })
    assert.deepEqual(firstBrowser.get(), {
      videoUrl: "",
      revision: 0,
    },
      "A fresh YouTube database must expose an empty shared URL at revision zero.")
    const saved = firstBrowser.set({
      ownerId: "local-owner",
      videoUrl: "https://youtu.be/abcdefghijk",
      expectedRevision: 0,
    })
    assert.deepEqual(secondBrowser.get(), saved,
      "A different browser session must observe the same persisted URL.")
    assert.throws(
      () => secondBrowser.set({
        ownerId: "local-owner",
        videoUrl: "https://youtu.be/stale000001",
        expectedRevision: 0,
      }),
      (error) => error.code === "VIDEO_URL_REVISION_CONFLICT",
      "A stale browser revision must not overwrite a newer shared URL.",
    )
    const replaced = secondBrowser.set({
      ownerId: "local-owner",
      videoUrl: "https://youtu.be/zyxwvutsrqp",
      expectedRevision: 1,
    })
    assert.equal(firstBrowser.get().videoUrl, replaced.videoUrl,
      "Every browser must observe the latest replacement.")
    const cleared = firstBrowser.set({
      ownerId: "local-owner",
      videoUrl: "",
      expectedRevision: 2,
    })
    assert.deepEqual(secondBrowser.get(), cleared,
      "Clearing in one browser must persist an empty value for every browser.")
  } finally {
    await database.close()
  }
})
