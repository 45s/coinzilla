import { createGoogleOAuthProvider } from "@coinzilla/google-services"
import { resolveServerConfig } from "./config/resolve-server-config.js"
import { createCredentialCipher } from "./infrastructure/crypto/create-credential-cipher.js"
import { createYoutubeManagerRequestHandler } from "./infrastructure/http/create-youtube-manager-server.js"
import { createAccountCredentialRepository } from "./infrastructure/persistence/create-account-credential-repository.js"
import { createCommentDraftRepository } from "./infrastructure/persistence/create-comment-draft-repository.js"
import { createCommentSubmissionRepository } from "./infrastructure/persistence/create-comment-submission-repository.js"
import { createLocalSessionRepository } from "./infrastructure/persistence/create-local-session-repository.js"
import { createOAuthTransactionRepository } from "./infrastructure/persistence/create-oauth-transaction-repository.js"
import { createYoutubeAccountRepository } from "./infrastructure/persistence/create-youtube-account-repository.js"
import { createYoutubeManagerDatabase } from "./infrastructure/persistence/create-youtube-manager-database.js"
import {
  initializeYoutubeManagerPersistence,
} from "./infrastructure/persistence/initialize-youtube-manager-persistence.js"
import { createYoutubeDataApi } from "./infrastructure/youtube/create-youtube-data-api.js"
import { createCommentSubmissionUseCases } from "./application/create-comment-submission-use-cases.js"
import { createGoogleAccountUseCases } from "./application/create-google-account-use-cases.js"
import { createYoutubeManagerBackupService } from "./operations/create-youtube-manager-backup-service.js"

const GOOGLE_OAUTH_SCOPES = Object.freeze([
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/youtube.force-ssl",
])

function readCookie({ request, name }) {
  const cookieHeader = request.headers.cookie
  if (typeof cookieHeader !== "string") {
    return null
  }
  for (const entry of cookieHeader.split(";")) {
    const separator = entry.indexOf("=")
    if (separator < 0 || entry.slice(0, separator).trim() !== name) {
      continue
    }
    try {
      return decodeURIComponent(entry.slice(separator + 1).trim())
    } catch {
      return null
    }
  }
  return null
}

function createCredentialRepositories({ config, database }) {
  const cipher = config.credentialKeyRing
    ? createCredentialCipher(config.credentialKeyRing)
    : null
  return {
    cipher,
    accounts: cipher
      ? createYoutubeAccountRepository({
        database,
        cipher,
      })
      : null,
    credentials: cipher
      ? createAccountCredentialRepository({
        database,
        cipher,
      })
      : null,
    oauthTransactions: cipher
      ? createOAuthTransactionRepository({
        database,
        cipher,
      })
      : null,
  }
}

async function initializeCredentialStorage({ database, cipher, credentials, oauthTransactions }) {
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

function createApplicationServices({ config, database, repositories, logger }) {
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
      onError: (error) => logger?.error?.({
        message: "YouTube Manager scheduled backup failed.",
        component: "youtube-manager",
        operation: "scheduled-backup",
        errorCode: error?.code ?? "YOUTUBE_MANAGER_BACKUP_FAILED",
      }),
    })
    : null
  const submissionUseCases = googleAccountUseCases
    ? createCommentSubmissionUseCases({
      submissions,
      googleAccounts: googleAccountUseCases,
      youtubeApi: createYoutubeDataApi(),
    })
    : null
  return {
    googleAccountUseCases,
    drafts,
    submissions,
    backupService,
    submissionUseCases,
  }
}

function createServerDependencies({ config, database, sessions, application }) {
  const { googleAccountUseCases, drafts, submissions, submissionUseCases } = application
  return {
    isReady: () => database.state === "connected",
    pairSession: (input) => sessions.pair(input),
    resolveSession: (request) => sessions.resolve(readCookie({
      request,
      name: "youtube_manager_session",
    })),
    revokeSession: (request) => sessions.revoke(readCookie({
      request,
      name: "youtube_manager_session",
    })),
    beginOAuthAuthorization: googleAccountUseCases
      ? (input) => googleAccountUseCases.beginAuthorization(input)
      : undefined,
    completeOAuthAuthorization: googleAccountUseCases
      ? (input) => googleAccountUseCases.completeAuthorization(input)
      : undefined,
    listAccounts: googleAccountUseCases ? (input) => googleAccountUseCases.listAccounts(input) : undefined,
    disconnectAccount: googleAccountUseCases ? (input) => googleAccountUseCases.disconnectAccount(input) : undefined,
    createDraft: (input) => drafts.create(input),
    listDrafts: (input) => drafts.list(input),
    updateDraft: (input) => drafts.update(input),
    markDraftReady: (input) => drafts.markReady(input),
    cancelDraft: (input) => drafts.cancel(input),
    submitComment: submissionUseCases ? (input) => submissionUseCases.confirmAndSubmit(input) : undefined,
    listSubmissionHistory: (input) => submissions.list(input),
    allowedDashboardOrigins: config.dashboardOrigins,
  }
}

async function closeYoutubeManagerResources({ database, backupService } = {}) {
  const errors = []
  try {
    await backupService?.stop()
  } catch (error) {
    errors.push(error)
  }
  try {
    if (database && database.state !== "closed") {
      await database.close()
    }
  } catch (error) {
    errors.push(error)
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, "YouTube Manager resource shutdown failed")
  }
}

async function initializeYoutubeManagerApplication({ config, database, logger } = {}) {
  await initializeYoutubeManagerPersistence({ database })
  const sessions = createLocalSessionRepository({
    database,
    pairingCode: config.pairingCode,
  })
  await sessions.initialize()
  const repositories = createCredentialRepositories({
    config,
    database,
  })
  await initializeCredentialStorage({
    database,
    ...repositories,
  })
  const application = createApplicationServices({
    config,
    database,
    repositories,
    logger,
  })
  const requestHandler = createYoutubeManagerRequestHandler(
    createServerDependencies({
      config,
      database,
      sessions,
      application,
    }),
  )
  return {
    application,
    requestHandler,
  }
}

function startYoutubeManagerBackup({ backupService, logger } = {}) {
  if (!backupService) {
    return
  }
  backupService.start()
  void backupService.backupNow().catch((error) => {
    logger?.error?.({
      message: "YouTube Manager initial database backup failed.",
      component: "youtube-manager",
      operation: "initial-backup",
      errorCode: error?.code ?? "YOUTUBE_MANAGER_BACKUP_FAILED",
    })
  })
}

/**
 * Initialize the optional YouTube application against its own SQLite database.
 * The database is independent of trading-history and Ledger persistence.
 *
 * @param {{ env?: object, logger?: object }} input
 * @returns {Promise<{ requestHandler: Function, close: () => Promise<void> }>}
 */
export async function createYoutubeManagerFeature({ env = process.env, logger } = {}) {
  const config = resolveServerConfig({ env })
  if (!config.pairingCode) {
    throw new TypeError("YOUTUBE_MANAGER_PAIRING_CODE is required to initialize the local YouTube Manager.")
  }
  const database = await createYoutubeManagerDatabase({ env })
  let application
  try {
    const {
      application: initializedApplication,
      requestHandler,
    } = await initializeYoutubeManagerApplication({
      config,
      database,
      logger,
    })
    application = initializedApplication
    startYoutubeManagerBackup({
      backupService: application.backupService,
      logger,
    })
    return Object.freeze({
      requestHandler,
      close: () => closeYoutubeManagerResources({
        database,
        backupService: application.backupService,
      }),
    })
  } catch (error) {
    try {
      await closeYoutubeManagerResources({
        database,
        backupService: application?.backupService,
      })
    } catch (closeError) {
      throw new AggregateError(
        [error, closeError],
        "YouTube Manager initialization and SQLite cleanup both failed",
        { cause: closeError },
      )
    }
    throw error
  }
}
