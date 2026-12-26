import assert from "node:assert/strict"
import { lstat, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { createYoutubeManagerDatabase } from "./create-youtube-manager-database.js"

test("opens an in-memory YouTube database only in the test environment", async () => {
  const database = await createYoutubeManagerDatabase({ env: { NODE_ENV: "test" } })
  try {
    assert.equal(database.state, "connected",
      "The independent YouTube database must connect without a trading-history database.")
  } finally {
    await database.close()
  }
})

test("persists the YouTube database at its explicit absolute path", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "youtube-manager-db-"))
  const filename = path.join(directory, "youtube-manager.sqlite")
  try {
    const first = await createYoutubeManagerDatabase({
      env: {
        NODE_ENV: "test",
        YOUTUBE_MANAGER_DATABASE_PATH: filename,
      },
    })
    first.exec("CREATE TABLE persistence_probe (value TEXT NOT NULL)")
    first.prepare("INSERT INTO persistence_probe (value) VALUES (?)").run("persisted")
    await first.close()

    const second = await createYoutubeManagerDatabase({
      env: {
        NODE_ENV: "test",
        YOUTUBE_MANAGER_DATABASE_PATH: filename,
      },
    })
    try {
      assert.equal(second.prepare("SELECT value FROM persistence_probe").get().value, "persisted",
        "Closing and reopening YouTube Manager must preserve its own SQLite data.")
    } finally {
      await second.close()
    }
    assert.equal((await lstat(filename)).isFile(), true,
      "The configured YouTube database path must resolve to a regular SQLite file.")
  } finally {
    await rm(directory, {
      recursive: true,
      force: true,
    })
  }
})

test("rejects relative paths and production in-memory storage", async () => {
  await assert.rejects(
    createYoutubeManagerDatabase({
      env: {
        YOUTUBE_MANAGER_DATABASE_PATH: "relative.db",
      },
    }),
    /absolute path/,
  )
  await assert.rejects(
    createYoutubeManagerDatabase({
      env: {
        NODE_ENV: "production",
        YOUTUBE_MANAGER_DATABASE_PATH: ":memory:",
      },
    }),
    /allowed only in tests/,
  )
})
