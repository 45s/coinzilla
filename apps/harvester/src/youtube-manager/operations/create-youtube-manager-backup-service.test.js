import assert from "node:assert/strict"
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { restoreSqliteDatabase } from "@coinzilla/db"
import { createCredentialCipher } from "../infrastructure/crypto/create-credential-cipher.js"
import { createYoutubeManagerTestDatabase } from "../../../test-support/youtube-manager-test-database.js"
import { createYoutubeManagerBackupService, restoreEncryptedDatabaseBackup } from "./create-youtube-manager-backup-service.js"

function createCipher(activeKeyVersion = "v1") {
  return createCredentialCipher({
    keys: { v1: Buffer.alloc(32, 11),
v2: Buffer.alloc(32, 12) },
    activeKeyVersion,
  })
}

async function withDatabase(run) {
  const directory = await mkdtemp(join(tmpdir(), "youtube-manager-backup-"))
  const database = await createYoutubeManagerTestDatabase({ filename: join(directory, "source.sqlite") })
  try {
    database.exec("CREATE TABLE backup_test (value TEXT NOT NULL)")
    database.prepare("INSERT INTO backup_test (value) VALUES (?)").run("sensitive-draft-content")
    await run({ directory,
database })
  } finally {
    await database.close()
    await rm(directory, { recursive: true,
force: true })
  }
}

async function runEncryptedBackupLifecycle() {
  await withDatabase(async ({ directory, database }) => {
    assert.equal(database.prepare("PRAGMA journal_mode").get().journal_mode, "wal")
    const backupDirectory = join(directory, "backups")
    const cipher = createCipher()
    const service = createYoutubeManagerBackupService({
      database,
      cipher,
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
    await restoreEncryptedDatabaseBackup({
      backupFilename: backup.path,
      destinationFilename: restoredPath,
      cipher,
      restoreSqliteDatabase,
    })
    const restored = await createYoutubeManagerTestDatabase({ filename: restoredPath })
    try {
      assert.equal(
        restored.prepare("SELECT value FROM backup_test").get().value,
        "sensitive-draft-content",
      )
    } finally {
      await restored.close()
    }
    await assert.rejects(
      restoreEncryptedDatabaseBackup({
        backupFilename: backup.path,
        destinationFilename: restoredPath,
        cipher,
        restoreSqliteDatabase,
      }),
      /already exists/,
    )
  })
}

test("creates encrypted WAL-aware backups and restores them through the shared SQLite restore API", runEncryptedBackupLifecycle)

async function runBackupRetentionLifecycle() {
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
}

test("retains only the configured number of encrypted backups and coalesces concurrent requests", runBackupRetentionLifecycle)

async function runBackupKeyValidation() {
  await withDatabase(async ({ directory, database }) => {
    const backupDirectory = join(directory, "backups")
    const service = createYoutubeManagerBackupService({
      database,
      cipher: createCipher("v1"),
      backupDirectory,
      intervalMs: 60_000,
    })
    const backup = await service.backupNow()
    const missingOldKeyCipher = createCredentialCipher({
      keys: { v2: Buffer.alloc(32, 12) },
      activeKeyVersion: "v2",
    })
    await assert.rejects(
      restoreEncryptedDatabaseBackup({
        backupFilename: backup.path,
        destinationFilename: join(directory, "wrong-key.sqlite"),
        cipher: missingOldKeyCipher,
        restoreSqliteDatabase,
      }),
    )

    const malformed = join(backupDirectory, "youtube-manager-malformed.sqlite.enc")
    await writeFile(malformed, JSON.stringify({ format: "wrong",
version: 1 }), { mode: 0o600 })
    await assert.rejects(
      restoreEncryptedDatabaseBackup({
        backupFilename: malformed,
        destinationFilename: join(directory, "malformed.sqlite"),
        cipher: createCipher(),
        restoreSqliteDatabase,
      }),
      /backup format is invalid/,
    )
  })
}

test("requires the retained key version to decrypt a backup and rejects malformed envelopes", runBackupKeyValidation)
