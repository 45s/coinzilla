import { rm } from "node:fs/promises"
import { resolve } from "node:path"
import { restoreSqliteDatabase } from "@coinzilla/db"
import { resolveServerConfig } from "../config/resolve-server-config.js"
import { createCredentialCipher } from "../infrastructure/crypto/create-credential-cipher.js"
import { createAccountCredentialRepository } from "../infrastructure/persistence/create-account-credential-repository.js"
import { createYoutubeManagerDatabase } from "../infrastructure/persistence/create-youtube-manager-database.js"
import { createOAuthTransactionRepository } from "../infrastructure/persistence/create-oauth-transaction-repository.js"
import { createCommentSubmissionRepository } from "../infrastructure/persistence/create-comment-submission-repository.js"
import { restoreEncryptedDatabaseBackup } from "./create-youtube-manager-backup-service.js"

async function main() {
  const argumentsList = process.argv.slice(2).filter((argument) => argument !== "--")
  const [backupArgument, destinationArgument] = argumentsList
  if (!backupArgument || !destinationArgument || argumentsList.length !== 2) {
    throw new Error("Usage: pnpm --filter @coinzilla/youtube-manager restore -- <encrypted-backup> <new-database-path>")
  }
  const config = resolveServerConfig()
  if (!config.credentialKeyRing) {
    throw new Error("Configure YOUTUBE_MANAGER_CREDENTIAL_KEYS before restoring encrypted database backups.")
  }
  const backupFilename = resolve(backupArgument)
  const destinationFilename = resolve(destinationArgument)
  const cipher = createCredentialCipher(config.credentialKeyRing)

  await restoreEncryptedDatabaseBackup({
    backupFilename,
    destinationFilename,
    cipher,
    restoreSqliteDatabase,
  })

  let database
  try {
    database = await createYoutubeManagerDatabase({
      filename: destinationFilename,
      timeout: config.databaseTimeout,
    })
    const credentials = createAccountCredentialRepository({ database, cipher })
    const oauthTransactions = createOAuthTransactionRepository({ database, cipher })
    createCommentSubmissionRepository({ database }).markInterruptedPendingUnknown()
    await credentials.rotateRefreshTokens()
    await oauthTransactions.rotatePendingVerifiers()
    await oauthTransactions.deleteExpired()
  } catch (error) {
    if (database) {
      await database.close()
      database = null
    }
    await rm(destinationFilename, { force: true })
    throw error
  } finally {
    await database?.close()
  }
  process.stdout.write(`YouTube Manager database restored and verified: ${destinationFilename}\n`)
}

main().catch((error) => {
  process.stderr.write(`YouTube Manager restore failed: ${error?.message ?? "unknown error"}\n`)
  process.exitCode = 1
})
