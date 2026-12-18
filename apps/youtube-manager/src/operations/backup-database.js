import { resolveServerConfig } from "../config/resolve-server-config.js"
import { createCredentialCipher } from "../infrastructure/crypto/create-credential-cipher.js"
import { createYoutubeManagerDatabase } from "../infrastructure/persistence/create-youtube-manager-database.js"
import { createYoutubeManagerBackupService } from "./create-youtube-manager-backup-service.js"

async function main() {
  const config = resolveServerConfig()
  if (!config.credentialKeyRing) {
    throw new Error("Configure YOUTUBE_MANAGER_CREDENTIAL_KEYS before creating encrypted database backups.")
  }
  const database = await createYoutubeManagerDatabase({
    filename: config.databaseFilename,
    timeout: config.databaseTimeout,
  })
  const service = createYoutubeManagerBackupService({
    database,
    cipher: createCredentialCipher(config.credentialKeyRing),
    backupDirectory: config.backupDirectory,
    retentionCount: config.backupRetention,
    intervalMs: config.backupIntervalMs,
  })
  try {
    const backup = await service.backupNow()
    process.stdout.write(`Encrypted YouTube Manager backup created: ${backup.path}\n`)
  } finally {
    await database.close()
  }
}

main().catch((error) => {
  process.stderr.write(`YouTube Manager backup failed: ${error?.message ?? "unknown error"}\n`)
  process.exitCode = 1
})
