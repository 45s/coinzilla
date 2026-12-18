const REQUIRED_YOUTUBE_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl"

export class YouTubeManagerOAuthError extends Error {
  constructor(code, message) {
    super(message)
    this.name = "YouTubeManagerOAuthError"
    this.code = code
  }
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
      if (typeof ownerId !== "string" || ownerId.trim() === "" || typeof dashboardOrigin !== "string" || dashboardOrigin.trim() === "") {
        throw new YouTubeManagerOAuthError("UNAUTHENTICATED", "Authentication is required.")
      }
      const transaction = await oauthTransactions.create({ ownerId, redirectUri, dashboardOrigin })
      return Object.freeze({
        authorizationUrl: googleOAuth.createAuthorizationUrl(transaction),
      })
    },

    async completeAuthorization({ state, code, error }) {
      const transaction = await oauthTransactions.consume({ state })
      if (!transaction) {
        throw new YouTubeManagerOAuthError("OAUTH_STATE_INVALID", "The authorization request is invalid or expired.")
      }
      if (transaction.redirectUri !== redirectUri) {
        throw new YouTubeManagerOAuthError("OAUTH_REDIRECT_MISMATCH", "The authorization request is invalid.")
      }
      if (typeof error === "string" && error !== "") {
        throw new YouTubeManagerOAuthError("OAUTH_ACCESS_DENIED", "Google authorization was not completed.")
      }
      if (typeof code !== "string" || code.trim() === "" || code.length > 4_096) {
        throw new YouTubeManagerOAuthError("OAUTH_CODE_MISSING", "Google did not return an authorization code.")
      }
      const tokens = await googleOAuth.exchangeAuthorizationCode({
        code,
        codeVerifier: transaction.codeVerifier,
      })
      if (!Array.isArray(tokens.scope) || !tokens.scope.includes(REQUIRED_YOUTUBE_SCOPE)) {
        if (tokens.refreshToken) {
          try {
            await googleOAuth.revokeToken({ token: tokens.refreshToken })
          } catch {
            // The credential is never persisted when the required scope is absent.
          }
        }
        throw new YouTubeManagerOAuthError("YOUTUBE_SCOPE_NOT_GRANTED", "The required YouTube comment permission was not granted.")
      }
      try {
        const identity = await googleOAuth.fetchIdentity({ accessToken: tokens.accessToken })
        const accountId = await accounts.upsertAuthorizedAccount({
          ownerId: transaction.ownerId,
          identity,
          scopes: tokens.scope,
          refreshToken: tokens.refreshToken,
        })
        return Object.freeze({ accountId, dashboardOrigin: transaction.dashboardOrigin })
      } catch (error) {
        if (tokens.refreshToken) {
          try {
            await googleOAuth.revokeToken({ token: tokens.refreshToken })
          } catch {
            // Never persist a credential when the identity/account write failed.
          }
        }
        throw error
      }
    },

    listAccounts({ ownerId }) {
      return accounts.list({ ownerId })
    },

    markAccountReauthorizationRequired({ ownerId, accountId }) {
      return accounts.markReauthorizationRequired({ ownerId, accountId })
    },

    async getAccessToken({ ownerId, accountId }) {
      const refreshToken = accounts.getRefreshToken({ ownerId, accountId })
      if (!refreshToken) {
        throw new YouTubeManagerOAuthError("REAUTHORIZATION_REQUIRED", "This Google account must be reauthorized.")
      }
      let tokens
      try {
        tokens = await googleOAuth.refreshAccessToken({ refreshToken })
      } catch (error) {
        if (error?.code === "invalid_grant") {
          accounts.markReauthorizationRequired({ ownerId, accountId })
          throw new YouTubeManagerOAuthError("REAUTHORIZATION_REQUIRED", "This Google account must be reauthorized.")
        }
        throw new YouTubeManagerOAuthError("GOOGLE_TEMPORARILY_UNAVAILABLE", "Google authorization is temporarily unavailable.")
      }
      if (tokens.refreshToken) {
        accounts.replaceRefreshToken({ ownerId, accountId, refreshToken: tokens.refreshToken })
      }
      return Object.freeze({
        accessToken: tokens.accessToken,
        expiresIn: tokens.expiresIn,
      })
    },

    async disconnectAccount({ ownerId, accountId }) {
      const refreshToken = accounts.getRefreshToken({ ownerId, accountId })
      if (refreshToken) {
        try {
          await googleOAuth.revokeToken({ token: refreshToken })
        } catch {
          throw new YouTubeManagerOAuthError("GOOGLE_REVOCATION_FAILED", "Google could not confirm credential revocation.")
        }
      }
      return accounts.disconnect({ ownerId, accountId, status: "revoked" })
    },
  })
}
