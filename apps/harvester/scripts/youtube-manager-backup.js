import { lstat } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createSqliteDatabase } from "@coinzilla/db"
import { printCliIdentity } from "../../../scripts/cli-identity.js"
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

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const packageRoot = resolve(scriptDirectory, "..")
const repositoryRoot = resolve(packageRoot, "../..")

async function runCli() {
  printCliIdentity({
    packageRoot,
    repositoryRoot,
    scriptName: "youtube-manager:backup",
  })
  const args = process.argv.slice(2)
  if (args.includes("--version")) {
    if (args.length !== 1) {
      throw new Error("--version must be the only argument.")
    }
    return
  }
  process.loadEnvFile(resolve(packageRoot, ".env"))
  await main()
}

runCli().catch((error) => {
  process.stderr.write(`Unable to create YouTube Manager backup: ${error.message}\n`)
  process.exitCode = 1
})
