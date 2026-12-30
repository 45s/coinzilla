import assert from "node:assert/strict"
import test from "node:test"
import { createSqliteDatabase } from "@coinzilla/db"
import { initializeYoutubeManagerPersistence } from "./initialize-youtube-manager-persistence.js"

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
      "comment_submissions", "youtube_manager_identity", "youtube_manager_pairing_state",
      "youtube_manager_sessions", "youtube_manager_video_url", "youtube_manager_schema_migrations",
    ]) {
      assert.ok(tables.includes(table), `The dedicated YouTube database must contain ${table}.`)
    }
    for (const tradingTable of ["orders", "fills", "fill_commissions", "schema_migrations"]) {
      assert.equal(tables.includes(tradingTable), false,
        `The YouTube database must not create or depend on trading-history table ${tradingTable}.`)
    }
    const migrations = database.prepare(
      "SELECT version, name FROM youtube_manager_schema_migrations ORDER BY version",
    ).all().map((row) => ({ ...row }))
    assert.deepEqual(migrations, [{
      version: 1,
      name: "harvester-youtube-manager",
    }])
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
    assert.deepEqual(firstBrowser.get(), { videoUrl: "", revision: 0 },
      "A fresh YouTube database must expose an empty shared URL at revision zero.")
    const saved = firstBrowser.set({ videoUrl: "https://youtu.be/abcdefghijk", expectedRevision: 0 })
    assert.deepEqual(secondBrowser.get(), saved,
      "A different browser session must observe the same persisted URL.")
    assert.throws(
      () => secondBrowser.set({ videoUrl: "https://youtu.be/stale000001", expectedRevision: 0 }),
      (error) => error.code === "VIDEO_URL_REVISION_CONFLICT",
      "A stale browser revision must not overwrite a newer shared URL.",
    )
    const replaced = secondBrowser.set({ videoUrl: "https://youtu.be/zyxwvutsrqp", expectedRevision: 1 })
    assert.equal(firstBrowser.get().videoUrl, replaced.videoUrl,
      "Every browser must observe the latest replacement.")
    const cleared = firstBrowser.set({ videoUrl: "", expectedRevision: 2 })
    assert.deepEqual(secondBrowser.get(), cleared,
      "Clearing in one browser must persist an empty value for every browser.")
  } finally {
    await database.close()
  }
})
