import { lstat } from "node:fs/promises"
import { createSqliteDatabase } from "@coinzilla/db"
import { createCredentialCipher } from "../src/youtube-manager/infrastructure/crypto/create-credential-cipher.js"
import { resolveServerConfig } from "../src/youtube-manager/config/resolve-server-config.js"
import { initializeYoutubeManagerPersistence } from "../src/youtube-manager/infrastructure/persistence/initialize-youtube-manager-persistence.js"
import { createYoutubeManagerBackupService } from "../src/youtube-manager/operations/create-youtube-manager-backup-service.js"
import { resolveHarvesterDatabaseFilename } from "../src/persistence/infrastructure/resolve-harvester-database-filename.js"

async function resolveExistingDatabaseFilename() {
  const filename = resolveHarvesterDatabaseFilename({
    tradingMode: process.env.TRADING_MODE,
    env: process.env,
  })
  const stats = await lstat(filename)
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error("Harvester database must be a regular file, not a symbolic link.")
  }
  return filename
}

async function main() {
  const config = resolveServerConfig({ env: process.env })
  if (!config.credentialKeyRing) {
    throw new Error("YOUTUBE_MANAGER_CREDENTIAL_KEYS is required for encrypted backups.")
  }
  const filename = await resolveExistingDatabaseFilename()
  const database = createSqliteDatabase({ filename })
  try {
    await database.connect()
    await initializeYoutubeManagerPersistence({ database })
    const backupService = createYoutubeManagerBackupService({
      database,
      cipher: createCredentialCipher(config.credentialKeyRing),
      backupDirectory: config.backupDirectory,
      retentionCount: config.backupRetention,
      intervalMs: config.backupIntervalMs,
      onError: (error) => process.stderr.write(`YouTube backup failed: ${error.message}\n`),
    })
    const backup = await backupService.backupNow()
    process.stdout.write(`Created encrypted full Harvester database backup: ${backup.path}\n`)
  } finally {
    await database.close()
  }
}

main().catch((error) => {
  process.stderr.write(`Unable to create YouTube Manager backup: ${error.message}\n`)
  process.exitCode = 1
})
