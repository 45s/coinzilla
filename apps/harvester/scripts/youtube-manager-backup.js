import { existsSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { printCliIdentity } from "../../../scripts/cli-identity.js"
import { createCredentialCipher } from "../src/youtube-manager/infrastructure/crypto/create-credential-cipher.js"
import { resolveServerConfig } from "../src/youtube-manager/config/resolve-server-config.js"
import { createYoutubeManagerDatabase } from "../src/youtube-manager/infrastructure/persistence/create-youtube-manager-database.js"
import { initializeYoutubeManagerPersistence } from "../src/youtube-manager/infrastructure/persistence/initialize-youtube-manager-persistence.js"
import { createYoutubeManagerBackupService } from "../src/youtube-manager/operations/create-youtube-manager-backup-service.js"

async function main() {
  const config = resolveServerConfig({ env: process.env })
  if (!config.credentialKeyRing) {
    throw new Error("YOUTUBE_MANAGER_CREDENTIAL_KEYS is required for encrypted backups.")
  }
  const database = await createYoutubeManagerDatabase({ env: process.env })
  try {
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
    process.stdout.write(`Created encrypted YouTube Manager SQLite backup: ${backup.path}\n`)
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
  const configuredEnvFile = process.env.HARVESTER_ENV_FILE
  const envFiles = configuredEnvFile
    ? [resolve(packageRoot, configuredEnvFile)]
    : [
      resolve(packageRoot, ".env.development"),
      resolve(packageRoot, ".env"),
    ]
  const envFile = envFiles.find((filename) => existsSync(filename))
  if (envFile) {
    process.loadEnvFile(envFile)
  }
  await main()
}

runCli().catch((error) => {
  process.stderr.write(`Unable to create YouTube Manager backup: ${error.message}\n`)
  process.exitCode = 1
})
