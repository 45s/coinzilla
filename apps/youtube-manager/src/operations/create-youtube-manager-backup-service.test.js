import assert from "node:assert/strict"
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { restoreSqliteDatabase } from "@coinzilla/db"
import { createCredentialCipher } from "../infrastructure/crypto/create-credential-cipher.js"
import { createYoutubeManagerDatabase } from "../infrastructure/persistence/create-youtube-manager-database.js"
import { createYoutubeManagerBackupService } from "./create-youtube-manager-backup-service.js"

function createCipher(activeKeyVersion = "v1") {
  return createCredentialCipher({
    keys: { v1: Buffer.alloc(32, 11), v2: Buffer.alloc(32, 12) },
    activeKeyVersion,
  })
}

async function withDatabase(run) {
  const directory = await mkdtemp(join(tmpdir(), "youtube-manager-backup-"))
  const database = await createYoutubeManagerDatabase({ filename: join(directory, "source.sqlite") })
  try {
    database.exec("CREATE TABLE backup_test (value TEXT NOT NULL)")
    database.prepare("INSERT INTO backup_test (value) VALUES (?)").run("sensitive-draft-content")
    await run({ directory, database })
  } finally {
    await database.close()
    await rm(directory, { recursive: true, force: true })
  }
}

test("creates encrypted WAL-aware backups and restores them through the shared SQLite restore API", async () => {
  await withDatabase(async ({ directory, database }) => {
    expect(database.prepare("PRAGMA journal_mode").get().journal_mode).toBe("wal")
    const backupDirectory = join(directory, "backups")
    const service = createYoutubeManagerBackupService({
      database,
      cipher: createCipher(),
      backupDirectory,
      retentionCount: 3,
      intervalMs: 60_000,
    })
    const backup = await service.backupNow()
    const payload = await readFile(backup.path, "utf8")
    assert.equal(payload.includes("sensitive-draft-content"), false)
    assert.equal((await stat(backup.path)).mode & 0o777, 0o600)
    assert.equal((await stat(backupDirectory)).mode & 0o777, 0o700)

    const restoredPath = join(directory, "restored.sqlite")
    await service.restore({
      backupFilename: backup.path,
      destinationFilename: restoredPath,
      restoreSqliteDatabase,
    })
    const restored = await createYoutubeManagerDatabase({ filename: restoredPath })
    try {
      assert.equal(
        restored.prepare("SELECT value FROM backup_test").get().value,
        "sensitive-draft-content",
      )
    } finally {
      await restored.close()
    }
    await assert.rejects(
      service.restore({
        backupFilename: backup.path,
        destinationFilename: restoredPath,
        restoreSqliteDatabase,
      }),
      /already exists/,
    )
  })
})

test("retains only the configured number of encrypted backups and coalesces concurrent requests", async () => {
  await withDatabase(async ({ directory, database }) => {
    const backupDirectory = join(directory, "backups")
    const service = createYoutubeManagerBackupService({
      database,
      cipher: createCipher(),
      backupDirectory,
      retentionCount: 1,
      intervalMs: 60_000,
    })
    const [first, concurrent] = await Promise.all([
      service.backupNow(),
      service.backupNow(),
    ])
    assert.equal(first.path, concurrent.path)
    const second = await service.backupNow()
    assert.notEqual(second.path, first.path)
    const backups = (await readdir(backupDirectory)).filter((name) => name.endsWith(".sqlite.enc"))
    assert.deepEqual(backups, [second.filename])

    assert.equal(service.start(), true)
    assert.equal(service.start(), false)
    await service.stop()
  })
})

test("requires the retained key version to decrypt a backup and rejects malformed envelopes", async () => {
  await withDatabase(async ({ directory, database }) => {
    const backupDirectory = join(directory, "backups")
    const service = createYoutubeManagerBackupService({
      database,
      cipher: createCipher("v1"),
      backupDirectory,
      intervalMs: 60_000,
    })
    const backup = await service.backupNow()
    const missingOldKey = createYoutubeManagerBackupService({
      database,
      cipher: createCredentialCipher({
        keys: { v2: Buffer.alloc(32, 12) },
        activeKeyVersion: "v2",
      }),
      backupDirectory,
      intervalMs: 60_000,
    })
    await assert.rejects(
      missingOldKey.restore({
        backupFilename: backup.path,
        destinationFilename: join(directory, "wrong-key.sqlite"),
        restoreSqliteDatabase,
      }),
    )

    const malformed = join(backupDirectory, "youtube-manager-malformed.sqlite.enc")
    await writeFile(malformed, JSON.stringify({ format: "wrong", version: 1 }), { mode: 0o600 })
    await assert.rejects(
      service.restore({
        backupFilename: malformed,
        destinationFilename: join(directory, "malformed.sqlite"),
        restoreSqliteDatabase,
      }),
      /backup format is invalid/,
    )
  })
})
