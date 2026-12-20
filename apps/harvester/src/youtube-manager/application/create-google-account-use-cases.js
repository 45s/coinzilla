const REQUIRED_YOUTUBE_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl"

export class YouTubeManagerOAuthError extends Error {
  constructor({ code, message }) {
    super(message)
    this.name = "YouTubeManagerOAuthError"
    this.code = code
  }
}

async function revokeUnpersistedRefreshToken({ googleOAuth, refreshToken }) {
  if (!refreshToken) {return}
  try {
    await googleOAuth.revokeToken({ token: refreshToken })
  } catch {
    // Never persist a credential when verification or account persistence failed.
  }
}

async function persistAuthorizedAccount({ tokens, transaction, googleOAuth, accounts }) {
  if (!Array.isArray(tokens.scope) || !tokens.scope.includes(REQUIRED_YOUTUBE_SCOPE)) {
    await revokeUnpersistedRefreshToken({ googleOAuth,
refreshToken: tokens.refreshToken })
    throw new YouTubeManagerOAuthError({
      code: "YOUTUBE_SCOPE_NOT_GRANTED",
      message: "The required YouTube comment permission was not granted.",
    })
  }
  try {
    const identity = await googleOAuth.fetchIdentity({ accessToken: tokens.accessToken })
    const accountId = await accounts.upsertAuthorizedAccount({
      ownerId: transaction.ownerId,
      identity,
      scopes: tokens.scope,
      refreshToken: tokens.refreshToken,
    })
    return Object.freeze({ accountId,
identity })
  } catch (failure) {
    await revokeUnpersistedRefreshToken({ googleOAuth,
refreshToken: tokens.refreshToken })
    throw failure
  }
}

async function completeAuthorization({
  state,
  code,
  error,
  oauthTransactions,
  googleOAuth,
  accounts,
  redirectUri,
}) {
  const transaction = await oauthTransactions.consume({ state })
  if (!transaction) {
    throw new YouTubeManagerOAuthError({
      code: "OAUTH_STATE_INVALID",
      message: "The authorization request is invalid or expired.",
    })
  }
  if (transaction.redirectUri !== redirectUri) {
    throw new YouTubeManagerOAuthError({
      code: "OAUTH_REDIRECT_MISMATCH",
      message: "The authorization request is invalid.",
    })
  }
  if (typeof error === "string" && error !== "") {
    throw new YouTubeManagerOAuthError({
      code: "OAUTH_ACCESS_DENIED",
      message: "Google authorization was not completed.",
    })
  }
  if (typeof code !== "string" || code.trim() === "" || code.length > 4_096) {
    throw new YouTubeManagerOAuthError({
      code: "OAUTH_CODE_MISSING",
      message: "Google did not return an authorization code.",
    })
  }
  const tokens = await googleOAuth.exchangeAuthorizationCode({
    code,
    codeVerifier: transaction.codeVerifier,
  })
  const linkedAccount = await persistAuthorizedAccount({ tokens,
transaction,
googleOAuth,
accounts })
  return Object.freeze({
    accountId: linkedAccount.accountId,
    dashboardOrigin: transaction.dashboardOrigin,
  })
}

async function getAccessToken({ ownerId, accountId, googleOAuth, accounts }) {
  const refreshToken = accounts.getRefreshToken({ ownerId,
accountId })
  if (!refreshToken) {
    throw new YouTubeManagerOAuthError({
      code: "REAUTHORIZATION_REQUIRED",
      message: "This Google account must be reauthorized.",
    })
  }
  let tokens
  try {
    tokens = await googleOAuth.refreshAccessToken({ refreshToken })
  } catch (failure) {
    if (failure?.code === "invalid_grant") {
      accounts.markReauthorizationRequired({ ownerId,
accountId })
      throw new YouTubeManagerOAuthError({
        code: "REAUTHORIZATION_REQUIRED",
        message: "This Google account must be reauthorized.",
      })
    }
    throw new YouTubeManagerOAuthError({
      code: "GOOGLE_TEMPORARILY_UNAVAILABLE",
      message: "Google authorization is temporarily unavailable.",
    })
  }
  if (tokens.refreshToken) {
    accounts.replaceRefreshToken({ ownerId,
accountId,
refreshToken: tokens.refreshToken })
  }
  return Object.freeze({
    accessToken: tokens.accessToken,
    expiresIn: tokens.expiresIn,
  })
}

async function disconnectAccount({ ownerId, accountId, googleOAuth, accounts }) {
  const refreshToken = accounts.getRefreshToken({ ownerId,
accountId })
  if (refreshToken) {
    try {
      await googleOAuth.revokeToken({ token: refreshToken })
    } catch {
      throw new YouTubeManagerOAuthError({
        code: "GOOGLE_REVOCATION_FAILED",
        message: "Google could not confirm credential revocation.",
      })
    }
  }
  return accounts.disconnect({ ownerId,
accountId,
status: "revoked" })
}

/**
 * Application orchestration for multi-account Google OAuth. HTTP, storage and
 * Google network details remain behind the supplied ports.
 */
export function createGoogleAccountUseCases({
  oauthTransactions,
  googleOAuth,
  accounts,
  redirectUri,
}) {
  if (!oauthTransactions || !googleOAuth || !accounts || typeof redirectUri !== "string") {
    throw new TypeError("Google OAuth use-case dependencies are required.")
  }

  return Object.freeze({
    async beginAuthorization({ ownerId, dashboardOrigin }) {
      if (typeof ownerId !== "string" || ownerId.trim() === ""
        || typeof dashboardOrigin !== "string" || dashboardOrigin.trim() === "") {
        throw new YouTubeManagerOAuthError({
          code: "UNAUTHENTICATED",
          message: "Authentication is required.",
        })
      }
      const transaction = await oauthTransactions.create({ ownerId,
redirectUri,
dashboardOrigin })
      return Object.freeze({
        authorizationUrl: googleOAuth.createAuthorizationUrl(transaction),
      })
    },

    completeAuthorization: (input) => completeAuthorization({
      ...input,
      oauthTransactions,
      googleOAuth,
      accounts,
      redirectUri,
    }),

    listAccounts: ({ ownerId }) => accounts.list({ ownerId }),

    markAccountReauthorizationRequired: ({ ownerId, accountId }) => (
      accounts.markReauthorizationRequired({ ownerId,
accountId })
    ),

    getAccessToken: ({ ownerId, accountId }) => getAccessToken({
      ownerId,
      accountId,
      googleOAuth,
      accounts,
    }),

    disconnectAccount: ({ ownerId, accountId }) => disconnectAccount({
      ownerId,
      accountId,
      googleOAuth,
      accounts,
    }),
  })
}
