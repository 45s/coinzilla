const AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth"
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token"
const USERINFO_ENDPOINT = "https://openidconnect.googleapis.com/v1/userinfo"
const REVOCATION_ENDPOINT = "https://oauth2.googleapis.com/revoke"
const REQUEST_TIMEOUT_MS = 10_000

export class GoogleOAuthError extends Error {
  constructor({ code, status = 0 }) {
    super("The Google OAuth request could not be completed.")
    this.name = "GoogleOAuthError"
    this.code = code
    this.status = status
  }
}

function requireString({ value, name }) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${name} is required.`)
  }
  return value
}

function validateScopes({ scopes }) {
  const invalid = !Array.isArray(scopes) || scopes.length === 0
    || scopes.some((scope) => typeof scope !== "string" || scope.trim() === "" || scope.trim() !== scope || /\s/.test(scope))
    || new Set(scopes).size !== scopes.length
  if (invalid) {
    throw new TypeError("Google OAuth scopes must be a non-empty array of unique strings.")
  }
  return Object.freeze([...scopes])
}

function validateAuthorizationCode({ code }) {
  const authorizationCode = requireString({ value: code,
name: "Authorization code" })
  if (authorizationCode.length > 4_096) {
    throw new TypeError("The authorization code must not exceed 4096 characters.")
  }
  return authorizationCode
}

function validatePkceVerifier({ codeVerifier }) {
  const verifier = requireString({ value: codeVerifier,
name: "PKCE verifier" })
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) {
    throw new TypeError("The PKCE verifier must contain 43–128 unreserved characters.")
  }
  return verifier
}

function validatePkceChallenge({ codeChallenge }) {
  const challenge = requireString({ value: codeChallenge,
name: "OAuth PKCE challenge" })
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
    throw new TypeError("The S256 PKCE challenge must contain 43 base64url characters.")
  }
  return challenge
}

function parseJsonResponse({ response, payload, errorCode }) {
  if (!response.ok) {
    const code = typeof payload?.error === "string" ? payload.error : errorCode
    throw new GoogleOAuthError({ code,
status: response.status })
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new GoogleOAuthError({ code: "invalid_google_response",
status: response.status })
  }
  return payload
}

async function requestToken({ parameters, fallbackScopes = [], fetchImpl }) {
  let response
  try {
    const request = new Request(TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(parameters),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    response = await fetchImpl(request)
  } catch {
    throw new GoogleOAuthError({ code: "google_network_unavailable" })
  }
  let payload
  try {
    payload = await response.json()
  } catch {
    throw new GoogleOAuthError({ code: "invalid_google_response",
status: response.status })
  }
  const result = parseJsonResponse({ response,
payload,
errorCode: "google_request_failed" })
  if (typeof result.access_token !== "string" || result.access_token === "") {
    throw new GoogleOAuthError({ code: "missing_access_token",
status: response.status })
  }
  return Object.freeze({
    accessToken: result.access_token,
    refreshToken: typeof result.refresh_token === "string" ? result.refresh_token : null,
    expiresIn: Number.isSafeInteger(result.expires_in) ? result.expires_in : null,
    scope: typeof result.scope === "string" ? result.scope.split(" ") : [...fallbackScopes],
    tokenType: result.token_type ?? null,
  })
}

async function fetchIdentity({ accessToken, fetchImpl }) {
  requireString({ value: accessToken,
name: "Google access token" })
  let response
  try {
    const request = new Request(USERINFO_ENDPOINT, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    response = await fetchImpl(request)
  } catch {
    throw new GoogleOAuthError({ code: "google_identity_unavailable" })
  }
  let payload
  try {
    payload = await response.json()
  } catch {
    throw new GoogleOAuthError({ code: "invalid_google_identity_response",
status: response.status })
  }
  const identity = parseJsonResponse({
    response,
    payload,
    errorCode: "google_identity_request_failed",
  })
  if (typeof identity.sub !== "string" || identity.sub === "") {
    throw new GoogleOAuthError({ code: "google_identity_missing_subject",
status: response.status })
  }
  return Object.freeze({
    subject: identity.sub,
    email: typeof identity.email === "string" ? identity.email : null,
    displayName: typeof identity.name === "string" ? identity.name : null,
    emailVerified: identity.email_verified === true,
  })
}

async function revokeToken({ token, fetchImpl }) {
  requireString({ value: token,
name: "Google token" })
  let response
  try {
    const request = new Request(REVOCATION_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    response = await fetchImpl(request)
  } catch {
    throw new GoogleOAuthError({ code: "google_revocation_unavailable" })
  }
  if (!response.ok) {
    throw new GoogleOAuthError({ code: "google_revocation_failed",
status: response.status })
  }
  return true
}

/**
 * Create a server-side Google OAuth 2.0 web application provider.
 * Scope selection belongs to the consuming application; tokens remain in the
 * caller's trusted server process and are never persisted by this adapter.
 *
 * @param {{clientId: string, clientSecret: string, redirectUri: string, scopes: string[], fetchImpl?: typeof fetch}} options
 */
function buildAuthorizationUrl({ clientId, redirectUri, requestedScopes, state, codeChallenge }) {
  const validState = requireString({ value: state,
name: "OAuth state" })
  if (validState.length < 16 || validState.length > 256) {
    throw new TypeError("OAuth state must contain 16–256 characters.")
  }
  const validChallenge = validatePkceChallenge({ codeChallenge })
  const url = new URL(AUTHORIZATION_ENDPOINT)
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: requestedScopes.join(" "),
    access_type: "offline",
    include_granted_scopes: "true",
    prompt: "consent",
    state: validState,
    code_challenge: validChallenge,
    code_challenge_method: "S256",
  }).toString()
  return url.toString()
}

function exchangeAuthorizationCode({
  clientId,
  clientSecret,
  redirectUri,
  requestedScopes,
  fetchImpl,
  code,
  codeVerifier,
}) {
  return requestToken({
    parameters: {
      code: validateAuthorizationCode({ code }),
      code_verifier: validatePkceVerifier({ codeVerifier }),
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    },
    fallbackScopes: requestedScopes,
    fetchImpl,
  })
}

function refreshAccessToken({ clientId, clientSecret, requestedScopes, fetchImpl, refreshToken }) {
  return requestToken({
    parameters: {
      refresh_token: requireString({ value: refreshToken,
name: "Refresh token" }),
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
    },
    fallbackScopes: requestedScopes,
    fetchImpl,
  })
}

/**
 * Create a server-side Google OAuth 2.0 web application provider.
 * Scope selection belongs to the consuming application; tokens remain in the
 * caller's trusted server process and are never persisted by this adapter.
 *
 * @param {{clientId: string, clientSecret: string, redirectUri: string, scopes: string[], fetchImpl?: typeof fetch}} options
 */
export function createGoogleOAuthProvider({ clientId, clientSecret, redirectUri, scopes, fetchImpl = fetch }) {
  requireString({ value: clientId,
name: "Google OAuth client ID" })
  requireString({ value: clientSecret,
name: "Google OAuth client secret" })
  requireString({ value: redirectUri,
name: "Google OAuth redirect URI" })
  const requestedScopes = validateScopes({ scopes })
  if (typeof fetchImpl !== "function") {
    throw new TypeError("fetchImpl must be a function.")
  }
  const config = { clientId,
clientSecret,
redirectUri,
requestedScopes,
fetchImpl }
  return Object.freeze({
    createAuthorizationUrl: (input) => buildAuthorizationUrl({ ...input,
...config }),
    exchangeAuthorizationCode: (input) => exchangeAuthorizationCode({ ...input,
...config }),
    refreshAccessToken: (input) => refreshAccessToken({ ...input,
...config }),
    fetchIdentity: (input) => fetchIdentity({ ...input,
fetchImpl }),
    revokeToken: (input) => revokeToken({ ...input,
fetchImpl }),
  })
}
