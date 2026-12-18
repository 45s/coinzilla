const AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth"
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token"
const USERINFO_ENDPOINT = "https://openidconnect.googleapis.com/v1/userinfo"
const REVOCATION_ENDPOINT = "https://oauth2.googleapis.com/revoke"
const OAUTH_SCOPES = Object.freeze([
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/youtube.force-ssl",
])
const REQUEST_TIMEOUT_MS = 10_000

export class GoogleOAuthError extends Error {
  constructor({ code, status, message = "Google authorization request failed." }) {
    super(message)
    this.name = "GoogleOAuthError"
    this.code = code
    this.status = status
  }
}

function parseJsonResponse(response, payload) {
  if (!response.ok) {
    const code = typeof payload?.error === "string" ? payload.error : "google_request_failed"
    throw new GoogleOAuthError({
      code,
      status: response.status,
      message: "Google authorization request failed.",
    })
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new GoogleOAuthError({
      code: "invalid_google_response",
      status: response.status,
    })
  }
  return payload
}

function requireString(value, name) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${name} is required.`)
  }
  return value
}

/**
 * Official Google OAuth 2.0 web-server adapter. Tokens remain in process memory
 * and are returned only to the application layer for encrypted persistence.
 *
 * @param {{ clientId: string, clientSecret: string, redirectUri: string, fetchImpl?: typeof fetch }} options
 */
export function createGoogleOAuthProvider({ clientId, clientSecret, redirectUri, fetchImpl = fetch }) {
  requireString(clientId, "Google OAuth client ID")
  requireString(clientSecret, "Google OAuth client secret")
  requireString(redirectUri, "Google OAuth redirect URI")
  if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function.")

  async function requestToken(parameters) {
    let response
    try {
      response = await fetchImpl(TOKEN_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(parameters),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch {
      throw new GoogleOAuthError({ code: "google_network_unavailable", status: 0 })
    }
    let payload
    try {
      payload = await response.json()
    } catch {
      throw new GoogleOAuthError({ code: "invalid_google_response", status: response.status })
    }
    const result = parseJsonResponse(response, payload)
    if (typeof result.access_token !== "string" || result.access_token === "") {
      throw new GoogleOAuthError({ code: "missing_access_token", status: response.status })
    }
    return Object.freeze({
      accessToken: result.access_token,
      refreshToken: typeof result.refresh_token === "string" ? result.refresh_token : null,
      expiresIn: Number.isSafeInteger(result.expires_in) ? result.expires_in : null,
      scope: typeof result.scope === "string" ? result.scope.split(" ") : [],
      tokenType: result.token_type ?? null,
    })
  }

  return Object.freeze({
    createAuthorizationUrl({ state, codeChallenge }) {
      requireString(state, "OAuth state")
      requireString(codeChallenge, "OAuth PKCE challenge")
      const url = new URL(AUTHORIZATION_ENDPOINT)
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: OAUTH_SCOPES.join(" "),
        access_type: "offline",
        include_granted_scopes: "true",
        prompt: "consent",
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      }).toString()
      return url.toString()
    },

    exchangeAuthorizationCode({ code, codeVerifier }) {
      return requestToken({
        code: requireString(code, "Authorization code"),
        code_verifier: requireString(codeVerifier, "PKCE verifier"),
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      })
    },

    refreshAccessToken({ refreshToken }) {
      return requestToken({
        refresh_token: requireString(refreshToken, "Refresh token"),
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "refresh_token",
      })
    },

    async fetchIdentity({ accessToken }) {
      requireString(accessToken, "Google access token")
      let response
      try {
        response = await fetchImpl(USERINFO_ENDPOINT, {
          headers: { authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
      } catch {
        throw new GoogleOAuthError({ code: "google_identity_unavailable", status: 0 })
      }
      let payload
      try {
        payload = await response.json()
      } catch {
        throw new GoogleOAuthError({ code: "invalid_google_identity_response", status: response.status })
      }
      const identity = parseJsonResponse(response, payload)
      if (typeof identity.sub !== "string" || identity.sub === "") {
        throw new GoogleOAuthError({ code: "google_identity_missing_subject", status: response.status })
      }
      return Object.freeze({
        subject: identity.sub,
        email: typeof identity.email === "string" ? identity.email : null,
        displayName: typeof identity.name === "string" ? identity.name : null,
        emailVerified: identity.email_verified === true,
      })
    },

    async revokeToken({ token }) {
      requireString(token, "Google token")
      let response
      try {
        response = await fetchImpl(REVOCATION_ENDPOINT, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
      } catch {
        throw new GoogleOAuthError({ code: "google_revocation_unavailable", status: 0 })
      }
      if (!response.ok) {
        throw new GoogleOAuthError({ code: "google_revocation_failed", status: response.status })
      }
      return true
    },
  })
}
