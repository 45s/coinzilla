import { once } from "node:events"
import { fileURLToPath } from "node:url"
import { captureBuildMetadata } from "@coinzilla/utils"
import packageMetadata from "../package.json" with { type: "json" }
import { resolveServerConfig } from "./config/resolve-server-config.js"
import { createYoutubeManagerDatabase } from "./infrastructure/persistence/create-youtube-manager-database.js"
import { createLocalSessionRepository } from "./infrastructure/persistence/create-local-session-repository.js"
import { createCredentialCipher } from "./infrastructure/crypto/create-credential-cipher.js"
import { createGoogleOAuthProvider } from "@coinzilla/google-services"
import { createGoogleAccountUseCases } from "./application/create-google-account-use-cases.js"
import { createOAuthTransactionRepository } from "./infrastructure/persistence/create-oauth-transaction-repository.js"
import { createYoutubeAccountRepository } from "./infrastructure/persistence/create-youtube-account-repository.js"
import { createAccountCredentialRepository } from "./infrastructure/persistence/create-account-credential-repository.js"
import { createCommentDraftRepository } from "./infrastructure/persistence/create-comment-draft-repository.js"
import { createCommentSubmissionRepository } from "./infrastructure/persistence/create-comment-submission-repository.js"
import { createCommentSubmissionUseCases } from "./application/create-comment-submission-use-cases.js"
import { createYoutubeDataApi } from "./infrastructure/youtube/create-youtube-data-api.js"
import { createYoutubeManagerBackupService } from "./operations/create-youtube-manager-backup-service.js"
import { createYoutubeManagerServer } from "./infrastructure/http/create-youtube-manager-server.js"

const GOOGLE_OAUTH_SCOPES = Object.freeze([
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/youtube.force-ssl",
])
const APPLICATION_ROOT = fileURLToPath(new URL("../", import.meta.url))
const BUILD_METADATA = captureBuildMetadata({
  application: "youtube-manager",
  version: packageMetadata.version,
  cwd: APPLICATION_ROOT,
  env: process.env,
})
const SOURCE = BUILD_METADATA.source

function formatProcessIdentity() {
  return [
    "youtube-manager",
    `version=${BUILD_METADATA.version}`,
    `commit=${SOURCE.commit ?? "unknown"}`,
    `worktree=${SOURCE.workingTree}`,
    `node=${process.version}`,
  ].join(" ")
}

function printProcessIdentity() {
  process.stdout.write(`${formatProcessIdentity()}\n`)
}

function readCookie({ request, name }) {
  const cookieHeader = request.headers.cookie
  if (typeof cookieHeader !== "string") {return null}
  for (const entry of cookieHeader.split(";")) {
    const separator = entry.indexOf("=")
    if (separator < 0 || entry.slice(0, separator).trim() !== name) {continue}
    try {
      return decodeURIComponent(entry.slice(separator + 1).trim())
    } catch {
      return null
    }
  }
  return null
}

async function initializeDatabase({ config }) {
  const database = await createYoutubeManagerDatabase({
    filename: config.databaseFilename,
    timeout: config.databaseTimeout,
  })
  const sessions = createLocalSessionRepository({
    database,
    pairingCode: config.pairingCode,
  })
  try {
    await sessions.initialize()
  } catch (error) {
    await database.close()
    throw error
  }
  return { database,
sessions }
}

function createCredentialRepositories({ config, database }) {
  const cipher = config.credentialKeyRing
    ? createCredentialCipher(config.credentialKeyRing)
    : null
  return {
    cipher,
    accounts: cipher ? createYoutubeAccountRepository({ database,
cipher }) : null,
    credentials: cipher ? createAccountCredentialRepository({ database,
cipher }) : null,
    oauthTransactions: cipher ? createOAuthTransactionRepository({ database,
cipher }) : null,
  }
}

async function initializeCredentialStorage({
  database,
  cipher,
  credentials,
  oauthTransactions,
}) {
  if (cipher && credentials && oauthTransactions) {
    await credentials.rotateRefreshTokens()
    await oauthTransactions.rotatePendingVerifiers()
    await oauthTransactions.deleteExpired()
    return
  }
  database.prepare("DELETE FROM oauth_transactions WHERE expires_at <= ? OR consumed_at IS NOT NULL")
    .run(new Date().toISOString())
  const storedCredentials = database.prepare(
    "SELECT COUNT(*) AS count FROM youtube_accounts WHERE refresh_token_ciphertext IS NOT NULL",
  ).get().count
  const activeOAuthTransactions = database.prepare(
    "SELECT COUNT(*) AS count FROM oauth_transactions WHERE consumed_at IS NULL AND expires_at > ?",
  ).get(new Date().toISOString()).count
  if (storedCredentials > 0 || activeOAuthTransactions > 0) {
    throw new Error("A deployment-managed credential key ring is required to read stored Google credentials.")
  }
}

function createApplicationServices({ config, database, repositories }) {
  const { cipher, accounts, oauthTransactions } = repositories
  const googleAccountUseCases = config.googleOAuth && cipher && accounts && oauthTransactions
    ? createGoogleAccountUseCases({
      oauthTransactions,
      googleOAuth: createGoogleOAuthProvider({
        ...config.googleOAuth,
        scopes: GOOGLE_OAUTH_SCOPES,
      }),
      accounts,
      redirectUri: config.googleOAuth.redirectUri,
    })
    : null
  const drafts = createCommentDraftRepository({ database })
  const submissions = createCommentSubmissionRepository({ database })
  submissions.markInterruptedPendingUnknown()
  const backupService = cipher
    ? createYoutubeManagerBackupService({
      database,
      cipher,
      backupDirectory: config.backupDirectory,
      retentionCount: config.backupRetention,
      intervalMs: config.backupIntervalMs,
      onError: (error) => process.stderr.write(
        `YouTube Manager scheduled backup failed: ${error?.code ?? error?.name ?? "UNKNOWN"}\n`,
      ),
    })
    : null
  const submissionUseCases = googleAccountUseCases
    ? createCommentSubmissionUseCases({
      submissions,
      googleAccounts: googleAccountUseCases,
      youtubeApi: createYoutubeDataApi(),
    })
    : null
  return { googleAccountUseCases,
drafts,
submissions,
backupService,
submissionUseCases }
}

function createServerDependencies({ config, database, sessions, application }) {
  const { googleAccountUseCases, drafts, submissions, submissionUseCases } = application
  return {
    isReady: () => database.state === "connected",
    pairSession: (input) => sessions.pair(input),
    resolveSession: (request) => sessions.resolve(readCookie({ request,
name: "youtube_manager_session" })),
    revokeSession: (request) => sessions.revoke(readCookie({ request,
name: "youtube_manager_session" })),
    beginOAuthAuthorization: googleAccountUseCases
      ? (input) => googleAccountUseCases.beginAuthorization(input)
      : undefined,
    completeOAuthAuthorization: googleAccountUseCases
      ? (input) => googleAccountUseCases.completeAuthorization(input)
      : undefined,
    listAccounts: googleAccountUseCases
      ? (input) => googleAccountUseCases.listAccounts(input)
      : undefined,
    disconnectAccount: googleAccountUseCases
      ? (input) => googleAccountUseCases.disconnectAccount(input)
      : undefined,
    createDraft: (input) => drafts.create(input),
    listDrafts: (input) => drafts.list(input),
    updateDraft: (input) => drafts.update(input),
    markDraftReady: (input) => drafts.markReady(input),
    cancelDraft: (input) => drafts.cancel(input),
    submitComment: submissionUseCases
      ? (input) => submissionUseCases.confirmAndSubmit(input)
      : undefined,
    listSubmissionHistory: (input) => submissions.list(input),
    allowedDashboardOrigins: config.dashboardOrigins,
  }
}

function registerShutdown({ server, database, backupService }) {
  let shuttingDown = false
  const shutdown = (signal) => {
    if (shuttingDown) {return}
    shuttingDown = true
    process.stdout.write(`youtube-manager shutdown signal=${signal}\n`)
    void (async () => {
      try {
        await backupService?.stop()
      } catch {
        process.stderr.write("youtube-manager backup shutdown failed\n")
        process.exitCode = 1
      }
      await new Promise((resolve) => {
        server.close((error) => {
          if (error) {
            process.stderr.write("youtube-manager HTTP shutdown failed\n")
            process.exitCode = 1
          }
          resolve()
        })
      })
      try {
        await database.close()
      } catch {
        process.stderr.write("youtube-manager database shutdown failed\n")
        process.exitCode = 1
      }
    })()
  }
  process.on("SIGINT", () => shutdown("SIGINT"))
  process.on("SIGTERM", () => shutdown("SIGTERM"))
}

async function startServer() {
  printProcessIdentity()
  const config = resolveServerConfig({ env: process.env })
  const { database, sessions } = await initializeDatabase({ config })
  let application
  try {
    const repositories = createCredentialRepositories({ config,
database })
    await initializeCredentialStorage({ database,
...repositories })
    application = createApplicationServices({ config,
database,
repositories })
  } catch (error) {
    await database.close()
    throw error
  }
  let server
  try {
    ({ server } = createYoutubeManagerServer(
      createServerDependencies({ config,
database,
sessions,
application }),
    ))
    server.listen(config.port, config.host)
    await once(server, "listening")
  } catch (error) {
    await database.close()
    throw error
  }
  const address = server.address()
  process.stdout.write(`youtube-manager listening host=${config.host} port=${address.port}\n`)
  registerShutdown({ server,
database,
backupService: application.backupService })
  if (application.backupService) {
    application.backupService.start()
    void application.backupService.backupNow().catch((error) => {
      process.stderr.write(`YouTube Manager initial database backup failed: ${error?.code ?? error?.name ?? "UNKNOWN"}\n`)
    })
  }
}

if (process.argv.includes("--version")) {
  printProcessIdentity()
} else {
  await startServer()
}
