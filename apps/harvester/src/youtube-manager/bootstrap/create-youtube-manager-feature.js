import { createGoogleOAuthProvider } from "@coinzilla/google-services"
import { YoutubeManagerInitializationError } from "../application/errors/youtube-manager-initialization-error.js"
import { resolveServerConfig } from "../infrastructure/config/resolve-server-config.js"
import { createCredentialCipher } from "../infrastructure/crypto/create-credential-cipher.js"
import { createYoutubeManagerRequestHandler } from "../infrastructure/http/create-youtube-manager-server.js"
import { createAccountCredentialRepository } from "../infrastructure/persistence/create-account-credential-repository.js"
import { createCommentDraftRepository } from "../infrastructure/persistence/create-comment-draft-repository.js"
import { createCommentSubmissionRepository } from "../infrastructure/persistence/create-comment-submission-repository.js"
import { createVideoUrlRepository } from "../infrastructure/persistence/create-video-url-repository.js"
import { createLocalSessionRepository } from "../infrastructure/persistence/create-local-session-repository.js"
import { createOAuthTransactionRepository } from "../infrastructure/persistence/create-oauth-transaction-repository.js"
import { createYoutubeAccountRepository } from "../infrastructure/persistence/create-youtube-account-repository.js"
import { createYoutubeManagerDatabase } from "../infrastructure/persistence/create-youtube-manager-database.js"
import {
  initializeYoutubeManagerPersistence,
} from "../infrastructure/persistence/initialize-youtube-manager-persistence.js"
import { createYoutubeDataApi } from "../infrastructure/youtube/create-youtube-data-api.js"
import { createCommentSubmissionUseCases } from "../application/create-comment-submission-use-cases.js"
import { createGoogleAccountUseCases } from "../application/create-google-account-use-cases.js"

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

function createApplicationServices({ config, database, repositories }) {
  const { cipher, accounts, oauthTransactions } = repositories
  const youtubeApi = createYoutubeDataApi()
  const googleAccountUseCases = config.googleOAuth && cipher && accounts && oauthTransactions
    ? createGoogleAccountUseCases({
      oauthTransactions,
      googleOAuth: createGoogleOAuthProvider({
        ...config.googleOAuth,
        scopes: GOOGLE_OAUTH_SCOPES,
      }),
      accounts,
      youtubeApi,
      redirectUri: config.googleOAuth.redirectUri,
    })
    : null
  const drafts = createCommentDraftRepository({ database })
  const sharedVideoUrl = createVideoUrlRepository({ database })
  const submissions = createCommentSubmissionRepository({ database })
  submissions.markInterruptedPendingUnknown()
  const submissionUseCases = googleAccountUseCases
    ? createCommentSubmissionUseCases({
      submissions,
      drafts,
      googleAccounts: googleAccountUseCases,
      youtubeApi,
    })
    : null
  return {
    googleAccountUseCases,
    sharedVideoUrl,
    drafts,
    submissions,
    submissionUseCases,
  }
}

function createServerDependencies({ config, database, sessions, application, logger }) {
  const { googleAccountUseCases, sharedVideoUrl, drafts, submissions, submissionUseCases } = application
  return {
    isReady: () => database.state === "connected",
    createSession: () => sessions.createSession(),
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
    updatePublishedComment: submissionUseCases
      ? (input) => submissionUseCases.updatePublishedComment(input)
      : undefined,
    listSubmissionHistory: (input) => submissions.list(input),
    getSharedVideoUrl: () => sharedVideoUrl.get(),
    setSharedVideoUrl: (input) => sharedVideoUrl.set(input),
    allowedDashboardOrigins: config.dashboardOrigins,
    logger,
  }
}

async function closeYoutubeManagerResources({ database } = {}) {
  if (database && database.state !== "closed") {
    await database.close()
  }
}

async function initializeYoutubeManagerApplication({ config, database, logger } = {}) {
  let sessions
  try {
    sessions = createLocalSessionRepository({
      database,
    })
    await sessions.initialize()
  } catch (cause) {
    throw new YoutubeManagerInitializationError({
      stage: "session-storage",
      cause,
    })
  }

  let repositories
  try {
    repositories = createCredentialRepositories({
      config,
      database,
    })
    await initializeCredentialStorage({
      database,
      ...repositories,
    })
  } catch (cause) {
    throw new YoutubeManagerInitializationError({
      stage: "credential-storage",
      cause,
    })
  }

  try {
    const application = createApplicationServices({
      config,
      database,
      repositories,
    })
    const requestHandler = createYoutubeManagerRequestHandler(
      createServerDependencies({
        config,
        database,
        sessions,
        application,
        logger,
      }),
    )
    return {
      requestHandler,
    }
  } catch (cause) {
    throw new YoutubeManagerInitializationError({
      stage: "application",
      cause,
    })
  }
}

/**
 * Initialize the optional YouTube application against its own SQLite database.
 * The database is independent of trading-history and Ledger persistence.
 *
 * @param {{ env?: object }} input
 * @returns {Promise<{ requestHandler: Function, close: () => Promise<void> }>}
 */
export async function createYoutubeManagerFeature({ env = process.env, logger } = {}) {
  let stage = "configuration"
  let database
  try {
    const config = resolveServerConfig({ env })
    stage = "database-open"
    database = await createYoutubeManagerDatabase({ env })
    stage = "database-migration"
    await initializeYoutubeManagerPersistence({ database })
    stage = "application"
    const { requestHandler } = await initializeYoutubeManagerApplication({
      config,
      database,
      logger,
    })
    return Object.freeze({
      requestHandler,
      close: () => closeYoutubeManagerResources({ database }),
    })
  } catch (cause) {
    const initializationError = cause instanceof YoutubeManagerInitializationError
      ? cause
      : new YoutubeManagerInitializationError({
        stage,
        cause,
      })
    if (database) {
      try {
        await closeYoutubeManagerResources({ database })
      } catch (closeCause) {
        const cleanupCause = new AggregateError(
          [initializationError, closeCause],
          "YouTube Manager initialization and SQLite cleanup both failed",
          { cause: initializationError },
        )
        throw new YoutubeManagerInitializationError({
          stage: "cleanup",
          cause: cleanupCause,
        })
      }
    }
    throw initializationError
  }
}
