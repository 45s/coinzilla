import assert from "node:assert/strict"
import test from "node:test"
import { createSqliteDatabase } from "@coinzilla/db"
import { HARVESTER_RELATIONAL_MIGRATIONS } from "../../../persistence/infrastructure/relational-migrations.js"
import { initializeYoutubeManagerPersistence } from "./initialize-youtube-manager-persistence.js"

async function createHarvesterDatabase() {
  const database = createSqliteDatabase({ filename: ":memory:" })
  await database.connect()
  await database.migrate(HARVESTER_RELATIONAL_MIGRATIONS)
  return database
}

test("applies the YouTube schema as an optional migration to Harvester's existing database", async () => {
  const database = await createHarvesterDatabase()
  try {
    await initializeYoutubeManagerPersistence({ database })
    const tables = database.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    ).all().map(({ name }) => name)
    for (const table of [
      "orders", "youtube_accounts", "oauth_transactions", "comment_drafts",
      "comment_submissions", "youtube_manager_identity", "youtube_manager_pairing_state",
      "youtube_manager_sessions",
    ]) {
      assert.ok(tables.includes(table), `The shared Harvester database must contain ${table}.`)
    }
    const tradingMigrations = database.prepare(
      "SELECT version FROM schema_migrations ORDER BY version",
    ).all().map(({ version }) => version)
    assert.deepEqual(tradingMigrations, [1, 2, 3, 4, 5, 6])
    const youtubeMigrations = database.prepare(
      "SELECT version, name FROM youtube_manager_schema_migrations ORDER BY version",
    ).all().map((row) => ({ ...row }))
    assert.deepEqual(youtubeMigrations, [{
      version: 1,
      name: "harvester-youtube-manager",
    }])
  } finally {
    await database.close()
  }
})

test("rejects a missing Harvester database instead of creating an independent database", async () => {
  await assert.rejects(
    initializeYoutubeManagerPersistence({ database: null }),
    /connected relational database/,
  )
})

test("a failed optional YouTube migration rolls back without damaging trading tables", async () => {
  const database = await createHarvesterDatabase()
  try {
    database.exec("CREATE TABLE oauth_transactions (existing_marker TEXT)")
    await assert.rejects(
      initializeYoutubeManagerPersistence({ database }),
      /already exists/,
    )
    assert.ok(database.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'orders'",
    ).get())
    assert.equal(database.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'youtube_accounts'",
    ).get(), undefined)
    assert.deepEqual(
      database.prepare("SELECT version FROM schema_migrations ORDER BY version").all().map(({ version }) => version),
      [1, 2, 3, 4, 5, 6],
    )
  } finally {
    await database.close()
  }
})

test("stores credentials only as a complete authenticated-encryption envelope", async () => {
  const database = await createHarvesterDatabase()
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
