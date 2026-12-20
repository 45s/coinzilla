import { existsSync } from "node:fs"
import { chmod, lstat, mkdir, rm } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  createSqliteDatabase,
  restoreSqliteDatabase,
} from "@coinzilla/db"
import { printCliIdentity } from "../../../scripts/cli-identity.js"
import { createCredentialCipher } from "../src/youtube-manager/infrastructure/crypto/create-credential-cipher.js"
import { resolveServerConfig } from "../src/youtube-manager/config/resolve-server-config.js"
import { createAccountCredentialRepository } from "../src/youtube-manager/infrastructure/persistence/create-account-credential-repository.js"
import { createLocalSessionRepository } from "../src/youtube-manager/infrastructure/persistence/create-local-session-repository.js"
import { createCommentSubmissionRepository } from "../src/youtube-manager/infrastructure/persistence/create-comment-submission-repository.js"
import { createOAuthTransactionRepository } from "../src/youtube-manager/infrastructure/persistence/create-oauth-transaction-repository.js"
import { initializeYoutubeManagerPersistence } from "../src/youtube-manager/infrastructure/persistence/initialize-youtube-manager-persistence.js"
import { restoreEncryptedDatabaseBackup } from "../src/youtube-manager/operations/create-youtube-manager-backup-service.js"

async function assertNewDestination({ filename }) {
  try {
    await lstat(filename)
    throw new Error("Restore destination must not already exist.")
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw error
    }
  }
}

async function verifyRestoredDatabase({ filename, cipher, pairingCode }) {
  const database = createSqliteDatabase({ filename })
  try {
    await database.connect()
    await initializeYoutubeManagerPersistence({ database })
    const sessions = createLocalSessionRepository({
      database,
      pairingCode,
    })
    await sessions.initialize()
    database.prepare(
      "UPDATE youtube_manager_sessions SET revoked_at = ? WHERE revoked_at IS NULL",
    ).run(new Date().toISOString())
    if (pairingCode !== null && !await sessions.resetPairing()) {
      throw new Error("The restored YouTube Manager pairing gate could not be reopened.")
    }
    const credentials = createAccountCredentialRepository({
      database,
      cipher,
    })
    const oauthTransactions = createOAuthTransactionRepository({
      database,
      cipher,
    })
    const submissions = createCommentSubmissionRepository({ database })
    await credentials.rotateRefreshTokens()
    await oauthTransactions.rotatePendingVerifiers()
    await oauthTransactions.deleteExpired()
    submissions.markInterruptedPendingUnknown()
  } finally {
    await database.close()
  }
}

async function main() {
  const [backupArgument, destinationArgument] = process.argv.slice(2)
  if (!backupArgument || !destinationArgument) {
    throw new Error("Usage: youtube-manager:restore <encrypted-backup> <new-youtube-manager-database-path>")
  }
  const config = resolveServerConfig({ env: process.env })
  if (!config.credentialKeyRing) {
    throw new Error("YOUTUBE_MANAGER_CREDENTIAL_KEYS is required to restore encrypted backups.")
  }
  const backupFilename = resolve(backupArgument)
  const destinationFilename = resolve(destinationArgument)
  await assertNewDestination({ filename: destinationFilename })
  await mkdir(dirname(destinationFilename), {
    recursive: true,
    mode: 0o700,
  })
  if (process.platform !== "win32") {
    await chmod(dirname(destinationFilename), 0o700)
  }
  const cipher = createCredentialCipher(config.credentialKeyRing)
  try {
    await restoreEncryptedDatabaseBackup({
      backupFilename,
      destinationFilename,
      cipher,
      restoreSqliteDatabase,
    })
    if (process.platform !== "win32") {
      await chmod(destinationFilename, 0o600)
    }
    await verifyRestoredDatabase({
      filename: destinationFilename,
      cipher,
      pairingCode: config.pairingCode,
    })
    process.stdout.write(`Restored and verified YouTube Manager SQLite database: ${destinationFilename}\n`)
  } catch (error) {
    const cleanupErrors = []
    try {
      await rm(destinationFilename, { force: true })
      await rm(`${destinationFilename}-wal`, { force: true })
      await rm(`${destinationFilename}-shm`, { force: true })
    } catch (cleanupError) {
      cleanupErrors.push(cleanupError)
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [error, ...cleanupErrors],
        "YouTube Manager database restore and cleanup both failed",
        { cause: error },
      )
    }
    throw error
  }
}

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const packageRoot = resolve(scriptDirectory, "..")
const repositoryRoot = resolve(packageRoot, "../..")

async function runCli() {
  printCliIdentity({
    packageRoot,
    repositoryRoot,
    scriptName: "youtube-manager:restore",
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
  process.stderr.write(`Unable to restore YouTube Manager backup: ${error.message}\n`)
  process.exitCode = 1
})
