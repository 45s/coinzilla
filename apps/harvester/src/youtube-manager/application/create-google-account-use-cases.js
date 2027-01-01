import { SystemCustomError } from "@coinzilla/utils"

const REQUIRED_YOUTUBE_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl"

export class YouTubeManagerOAuthError extends SystemCustomError {
  constructor({
                code,
                message,
                cause,
                dashboardOrigin,
              }) {
    super(message, {
      code,
      context: {
        component: "youtube-manager",
        operation: "google-oauth",
        ...(dashboardOrigin ? { dashboardOrigin } : {}),
      },
      ...(cause === undefined ? {} : { cause }),
    })
    this.dashboardOrigin = dashboardOrigin ?? null
  }
}

async function revokeUnpersistedRefreshToken({
                                               googleOAuth,
                                               refreshToken,
                                             }) {
  if (!refreshToken) {return null}
  try {
    await googleOAuth.revokeToken({ token: refreshToken })
    return null
  } catch (error) {
    return error
  }
}

async function persistAuthorizedAccount({
                                          tokens,
                                          transaction,
                                          googleOAuth,
                                          accounts,
                                          youtubeApi,
                                        }) {
  if (!Array.isArray(tokens.scope) || !tokens.scope.includes(REQUIRED_YOUTUBE_SCOPE)) {
    const revokeFailure = await revokeUnpersistedRefreshToken({
      googleOAuth,
      refreshToken: tokens.refreshToken,
    })
    throw new YouTubeManagerOAuthError({
      code: "YOUTUBE_SCOPE_NOT_GRANTED",
      message: "The required YouTube comment permission was not granted.",
      ...(revokeFailure ? {
        cause: new AggregateError([revokeFailure], "The unpersisted Google credential could not be revoked.", {
          cause: revokeFailure,
        }),
      } : {}),
    })
  }
  try {
    const identity = await googleOAuth.fetchIdentity({ accessToken: tokens.accessToken })
    let channelProfile = null
    try {
      channelProfile = await youtubeApi.fetchMyChannelProfile({ accessToken: tokens.accessToken })
    } catch {
      // Channel metadata is optional; OAuth linking must survive a temporary profile lookup failure.
    }
    const accountId = await accounts.upsertAuthorizedAccount({
      ownerId: transaction.ownerId,
      identity,
      scopes: tokens.scope,
      refreshToken: tokens.refreshToken,
      ...(channelProfile ? { channelProfile } : {}),
    })
    return Object.freeze({
      accountId,
      identity,
    })
  } catch (failure) {
    const revokeFailure = await revokeUnpersistedRefreshToken({
      googleOAuth,
      refreshToken: tokens.refreshToken,
    })
    if (failure instanceof YouTubeManagerOAuthError && !revokeFailure) {
      throw failure
    }
    throw new YouTubeManagerOAuthError({
      code: "GOOGLE_ACCOUNT_LINK_FAILED",
      message: "Google account identity could not be verified or saved.",
      cause: revokeFailure
        ? new AggregateError([failure, revokeFailure], "Google account linking and credential cleanup both failed.", {
          cause: failure,
        })
        : failure,
    })
  }
}

async function exchangeAuthorizationCode({
                                           code,
                                           transaction,
                                           googleOAuth,
                                         }) {
  try {
    return await googleOAuth.exchangeAuthorizationCode({
      code,
      codeVerifier: transaction.codeVerifier,
    })
  } catch (cause) {
    throw new YouTubeManagerOAuthError({
      code: "GOOGLE_AUTHORIZATION_CODE_EXCHANGE_FAILED",
      message: "Google could not complete the authorization-code exchange.",
      cause,
      dashboardOrigin: transaction.dashboardOrigin,
    })
  }
}

async function linkAuthorizationAccount({
                                          tokens,
                                          transaction,
                                          googleOAuth,
                                          accounts,
                                          youtubeApi,
                                        }) {
  try {
    return await persistAuthorizedAccount({
                                            tokens,
                                            transaction,
                                            googleOAuth,
                                            accounts,
                                            youtubeApi,
                                          })
  } catch (cause) {
    if (cause instanceof YouTubeManagerOAuthError) {
      cause.dashboardOrigin = transaction.dashboardOrigin
      throw cause
    }
    throw new YouTubeManagerOAuthError({
      code: "GOOGLE_ACCOUNT_LINK_FAILED",
      message: "Google account identity could not be verified or saved.",
      cause,
      dashboardOrigin: transaction.dashboardOrigin,
    })
  }
}

async function completeAuthorization({
  state,
  code,
  error,
  oauthTransactions,
  googleOAuth,
  accounts,
  youtubeApi,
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
      dashboardOrigin: transaction.dashboardOrigin,
    })
  }
  if (typeof error === "string" && error !== "") {
    throw new YouTubeManagerOAuthError({
      code: "OAUTH_ACCESS_DENIED",
      message: "Google authorization was not completed.",
      dashboardOrigin: transaction.dashboardOrigin,
    })
  }
  if (typeof code !== "string" || code.trim() === "" || code.length > 4_096) {
    throw new YouTubeManagerOAuthError({
      code: "OAUTH_CODE_MISSING",
      message: "Google did not return an authorization code.",
      dashboardOrigin: transaction.dashboardOrigin,
    })
  }
  const tokens = await exchangeAuthorizationCode({
                                                   code,
                                                   transaction,
                                                   googleOAuth,
                                                 })
  const linkedAccount = await linkAuthorizationAccount({
                                                         tokens,
                                                         transaction,
                                                         googleOAuth,
                                                         accounts,
                                                         youtubeApi,
                                                       })
  return Object.freeze({
    accountId: linkedAccount.accountId,
    dashboardOrigin: transaction.dashboardOrigin,
  })
}
async function refreshGoogleAccessToken({ refreshToken, ownerId, accountId, googleOAuth, accounts }) {
  try {
    return await googleOAuth.refreshAccessToken({ refreshToken })
  } catch (failure) {
    if (failure?.code === "invalid_grant") {
      try {
        accounts.markReauthorizationRequired({
          ownerId,
          accountId,
        })
      } catch (cause) {
        throw new YouTubeManagerOAuthError({
          code: "REAUTHORIZATION_STATE_UPDATE_FAILED",
          message: "The Google account requires reauthorization, but its local account state could not be updated.",
          cause,
        })
      }
      throw new YouTubeManagerOAuthError({
        code: "REAUTHORIZATION_REQUIRED",
        message: "This Google account must be reauthorized.",
        cause: failure,
      })
    }
    throw new YouTubeManagerOAuthError({
      code: "GOOGLE_TEMPORARILY_UNAVAILABLE",
      message: "Google authorization is temporarily unavailable.",
      cause: failure,
    })
  }
}

async function getAccessToken({
  ownerId,
  accountId,
  googleOAuth,
  accounts,
}) {
  const refreshToken = accounts.getRefreshToken({
    ownerId,
    accountId,
  })
  if (!refreshToken) {
    throw new YouTubeManagerOAuthError({
      code: "REAUTHORIZATION_REQUIRED",
      message: "This Google account must be reauthorized.",
    })
  }
  const tokens = await refreshGoogleAccessToken({
    refreshToken,
    ownerId,
    accountId,
    googleOAuth,
    accounts,
  })
  if (tokens.refreshToken) {
    try {
      accounts.replaceRefreshToken({
        ownerId,
        accountId,
        refreshToken: tokens.refreshToken,
      })
    } catch (cause) {
      throw new YouTubeManagerOAuthError({
        code: "REFRESH_CREDENTIAL_PERSISTENCE_FAILED",
        message: "Google rotated its refresh credential, but Harvester could not persist the replacement securely.",
        cause,
      })
    }
  }
  return Object.freeze({
    accessToken: tokens.accessToken,
    expiresIn: tokens.expiresIn,
  })
}

async function disconnectAccount({
                                   ownerId,
                                   accountId,
                                   googleOAuth,
                                   accounts,
                                 }) {
  const refreshToken = accounts.getRefreshToken({
    ownerId,
    accountId,
  })
  if (refreshToken) {
    try {
      await googleOAuth.revokeToken({ token: refreshToken })
    } catch (cause) {
      throw new YouTubeManagerOAuthError({
        code: "GOOGLE_REVOCATION_FAILED",
        message: "Google could not confirm credential revocation.",
        cause,
      })
    }
  }
  return accounts.disconnect({
    ownerId,
    accountId,
    status: "revoked",
  })
}

/**
 * Application orchestration for multi-account Google OAuth. HTTP, storage and
 * Google network details remain behind the supplied ports.
 */
async function listGoogleAccounts({ ownerId, accounts, googleOAuth, youtubeApi }) {
  const current = accounts.list({ ownerId })
  for (const account of current) {
    if (account.youtubeChannelId || account.status !== "connected") {
      continue
    }
    try {
      const token = await getAccessToken({
        ownerId,
        accountId: account.id,
        googleOAuth,
        accounts,
      })
      const profile = await youtubeApi.fetchMyChannelProfile({
        accessToken: token.accessToken,
      })
      if (profile) {
        accounts.updateChannelProfile({
          ownerId,
          accountId: account.id,
          profile,
        })
      }
    } catch {
      // Keep account listing available; missing metadata is retried on the next refresh.
    }
  }
  return accounts.list({ ownerId })
}

function createGoogleAccountUseCaseOperations({
  oauthTransactions,
  googleOAuth,
  accounts,
  youtubeApi,
  redirectUri,
}) {
  return {
    completeAuthorization: (input) => completeAuthorization({
      ...input,
      oauthTransactions,
      googleOAuth,
      accounts,
      youtubeApi,
      redirectUri,
    }),
    listAccounts: ({ ownerId }) => listGoogleAccounts({
      ownerId,
      accounts,
      googleOAuth,
      youtubeApi,
    }),
    markAccountReauthorizationRequired: ({ ownerId, accountId }) =>
      accounts.markReauthorizationRequired({
        ownerId,
        accountId,
      }),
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
  }
}

export function createGoogleAccountUseCases({
  oauthTransactions,
  googleOAuth,
  accounts,
  youtubeApi,
  redirectUri,
}) {
  if (!oauthTransactions || !googleOAuth || !accounts || !youtubeApi || typeof youtubeApi.fetchMyChannelProfile !== "function" || typeof redirectUri !== "string") {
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
      const transaction = await oauthTransactions.create({
        ownerId,
        redirectUri,
        dashboardOrigin,
      })
      return Object.freeze({
        authorizationUrl: googleOAuth.createAuthorizationUrl(transaction),
      })
    },
    ...createGoogleAccountUseCaseOperations({
      oauthTransactions,
      googleOAuth,
      accounts,
      youtubeApi,
      redirectUri,
    }),
  })
}
