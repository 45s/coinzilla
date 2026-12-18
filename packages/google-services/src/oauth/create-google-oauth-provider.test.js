import assert from "node:assert/strict"
import test from "node:test"
import { createGoogleOAuthProvider, GoogleOAuthError } from "../index.js"

const scopes = ["openid", "email", "profile", "https://www.googleapis.com/auth/spreadsheets"]

function createProvider(fetchImpl) {
  return createGoogleOAuthProvider({
    clientId: "client-id",
    clientSecret: "client-secret",
    redirectUri: "http://localhost:4300/oauth/callback",
    scopes,
    fetchImpl,
  })
}

test("creates an offline authorization URL using caller-owned scopes, state and PKCE", () => {
  const provider = createProvider(async () => {
    throw new Error("Authorization URL creation must not perform network I/O.")
  })
  const url = new URL(provider.createAuthorizationUrl({
    state: "opaque-state-0123456789012345",
    codeChallenge: "A".repeat(43),
    clientId: "attacker-client",
    redirectUri: "https://attacker.example/callback",
  }))
  assert.equal(url.origin, "https://accounts.google.com", "Authorization must use Google's official OAuth endpoint.")
  assert.equal(url.searchParams.get("client_id"), "client-id", "The configured client ID must be sent.")
  assert.equal(url.searchParams.get("redirect_uri"), "http://localhost:4300/oauth/callback", "The exact redirect URI must be retained.")
  assert.equal(url.searchParams.get("access_type"), "offline", "The authorization flow must request offline access.")
  assert.equal(url.searchParams.get("state"), "opaque-state-0123456789012345", "The caller's one-time state must be returned unchanged.")
  assert.equal(url.searchParams.get("code_challenge_method"), "S256", "PKCE must use the S256 challenge method.")
  assert.deepEqual(url.searchParams.get("scope").split(" "), scopes, "The package must request only caller-selected scopes.")
  assert.throws(() => provider.createAuthorizationUrl({ state: "",
codeChallenge: "A".repeat(43) }), /state/, "An empty OAuth state must be rejected.")
  assert.throws(() => provider.createAuthorizationUrl({ state: "short",
codeChallenge: "A".repeat(43) }), /16–256/, "Short OAuth state must be rejected.")
  assert.throws(() => provider.createAuthorizationUrl({ state: "valid-state-0123456789012345",
codeChallenge: "" }), /challenge/, "An empty PKCE challenge must be rejected.")
})

test("exchanges authorization codes with PKCE and normalizes token responses", async () => {
  let request
  const provider = createProvider(async (incomingRequest) => {
    request = incomingRequest
    return new Response(JSON.stringify({
      access_token: "access-token",
      refresh_token: "refresh-token",
      expires_in: 3600,
      scope: scopes.join(" "),
      token_type: "Bearer",
    }), { status: 200 })
  })
  const tokens = await provider.exchangeAuthorizationCode({
    code: "authorization-code",
    codeVerifier: "a".repeat(43),
    clientSecret: "attacker-secret",
    fetchImpl: async () => { throw new Error("The caller must not replace the configured transport.") },
  })
  const body = new URLSearchParams(await request.clone().text())
  assert.equal(request.url, "https://oauth2.googleapis.com/token", "Authorization codes must be exchanged at Google's token endpoint.")
  assert.equal(body.get("code_verifier"), "a".repeat(43), "The original PKCE verifier must accompany the code.")
  assert.equal(body.get("client_secret"), "client-secret", "The client secret must remain in the server-side request.")
  assert.equal(tokens.accessToken, "access-token", "The provider must normalize the access token.")
  assert.equal(tokens.refreshToken, "refresh-token", "The provider must return the refresh token to its trusted caller.")
  assert.equal(tokens.expiresIn, 3600, "The provider must preserve the token lifetime.")
  await assert.rejects(() => provider.exchangeAuthorizationCode({ code: "",
codeVerifier: "a".repeat(43) }), /Authorization code/, "An empty authorization code must be rejected.")
  await assert.rejects(() => provider.exchangeAuthorizationCode({ code: "code",
codeVerifier: "" }), /PKCE verifier/, "An empty PKCE verifier must be rejected.")
  await assert.rejects(provider.exchangeAuthorizationCode({ code: "code",
codeVerifier: "short" }), /43–128/, "Short PKCE verifiers must be rejected.")
  await assert.rejects(() => provider.exchangeAuthorizationCode({ code: "x".repeat(4_097),
codeVerifier: "a".repeat(43) }), /4096/, "Oversized authorization codes must be rejected.")
})

test("uses the requested scopes when an authorization response omits an unchanged scope value", async () => {
  const provider = createProvider(async () => new Response(JSON.stringify({
    access_token: "access-token",
    refresh_token: "refresh-token",
    expires_in: 3600,
  }), { status: 200 }))
  const tokens = await provider.exchangeAuthorizationCode({ code: "code",
codeVerifier: "a".repeat(43) })
  assert.deepEqual(tokens.scope, scopes, "OAuth 2.0 permits omitting scope when the granted scope is identical to the requested scope.")
})

test("refreshes access tokens when Google omits a replacement refresh token", async () => {
  const provider = createProvider(async (request) => {
    const body = new URLSearchParams(await request.clone().text())
    assert.equal(body.get("grant_type"), "refresh_token", "Refresh requests must use the refresh-token grant.")
    assert.equal(body.get("refresh_token"), "stored-refresh-token", "Refresh requests must use the caller's stored token.")
    return new Response(JSON.stringify({ access_token: "refreshed-token" }), { status: 200 })
  })
  const tokens = await provider.refreshAccessToken({ refreshToken: "stored-refresh-token" })
  assert.equal(tokens.accessToken, "refreshed-token", "The refreshed access token must be returned.")
  assert.equal(tokens.refreshToken, null, "An omitted replacement refresh token must be represented as null.")
  assert.equal(tokens.expiresIn, null, "An omitted token lifetime must be represented as null.")
  assert.deepEqual(tokens.scope, scopes, "An omitted refresh scope must retain the original requested scope set.")
  assert.equal(tokens.tokenType, null, "An omitted token type must be represented as null.")
  await assert.rejects(() => provider.refreshAccessToken({ refreshToken: "" }), /Refresh token/, "An empty refresh token must be rejected.")
})

test("loads OpenID identity and revokes credentials without placing tokens in URLs", async () => {
  const calls = []
  const provider = createProvider(async (request) => {
    calls.push(request)
    if (request.url.endsWith("/userinfo")) {
      return new Response(JSON.stringify({ sub: "google-subject",
email: "user@example.com",
email_verified: true }), { status: 200 })
    }
    return new Response(null, { status: 200 })
  })
  const identity = await provider.fetchIdentity({ accessToken: "access-token" })
  assert.equal(identity.subject, "google-subject", "Identity must be keyed by Google's stable subject.")
  assert.equal(identity.email, "user@example.com", "Available account email must be preserved.")
  assert.equal(identity.emailVerified, true, "Google's email verification result must be preserved.")
  assert.equal(await provider.revokeToken({ token: "refresh-token" }), true, "Successful revocation must return true.")
  assert.equal(new URL(calls[1].url).search, "", "Revocation credentials must never be placed in a URL.")
  assert.equal(new URLSearchParams(await calls[1].clone().text()).get("token"), "refresh-token", "Revocation must send the token in the request body.")
  await assert.rejects(provider.fetchIdentity({ accessToken: "" }), /access token/, "An empty access token must be rejected.")
  await assert.rejects(provider.revokeToken({ token: "" }), /Google token/, "An empty revocation token must be rejected.")
})

test("rejects invalid configuration and scope lists", () => {
  const base = { clientId: "client-id",
clientSecret: "client-secret",
redirectUri: "https://example.com/callback",
scopes }
  assert.throws(() => createGoogleOAuthProvider({ ...base,
clientId: "" }), /client ID/, "A missing client ID must be rejected.")
  assert.throws(() => createGoogleOAuthProvider({ ...base,
clientSecret: "" }), /client secret/, "A missing client secret must be rejected.")
  assert.throws(() => createGoogleOAuthProvider({ ...base,
redirectUri: "" }), /redirect URI/, "A missing redirect URI must be rejected.")
  assert.throws(() => createGoogleOAuthProvider({ ...base,
scopes: [] }), /scopes/, "An empty scope list must be rejected.")
  assert.throws(() => createGoogleOAuthProvider({ ...base,
scopes: ["scope", "scope"] }), /scopes/, "Duplicate scopes must be rejected.")
  assert.throws(() => createGoogleOAuthProvider({ ...base,
scopes: [" "] }), /scopes/, "Blank scopes must be rejected.")
  assert.throws(() => createGoogleOAuthProvider({ ...base,
scopes: ["scope with spaces"] }), /scopes/, "Scopes containing whitespace must be rejected.")
  assert.throws(() => createGoogleOAuthProvider({ ...base,
fetchImpl: {} }), /fetchImpl/, "A non-function fetch adapter must be rejected.")
})

test("redacts provider failures and classifies token exchange transport and response failures", async () => {
  const failed = createProvider(async () => new Response(JSON.stringify({
    error: "invalid_grant",
    error_description: "sensitive provider detail",
  }), { status: 400 }))
  await assert.rejects(failed.refreshAccessToken({ refreshToken: "secret" }), (error) => (
    error instanceof GoogleOAuthError
      && error.code === "invalid_grant"
      && !error.message.includes("sensitive provider detail")
  ), "Provider error descriptions must not leak into application-facing errors.")
  const genericFailure = createProvider(async () => new Response(JSON.stringify({ message: "private" }), { status: 400 }))
  await assert.rejects(genericFailure.refreshAccessToken({ refreshToken: "secret" }), (error) => (
    error instanceof GoogleOAuthError && error.code === "google_request_failed"
  ), "Unstructured provider errors must map to a stable generic code.")
  const offline = createProvider(async () => { throw new Error("private network detail") })
  await assert.rejects(offline.refreshAccessToken({ refreshToken: "secret" }), (error) => (
    error instanceof GoogleOAuthError && error.code === "google_network_unavailable" && !error.message.includes("private")
  ), "Network errors must be redacted.")
  const invalidJson = createProvider(async () => new Response("not-json", { status: 200 }))
  await assert.rejects(invalidJson.refreshAccessToken({ refreshToken: "secret" }), (error) => (
    error instanceof GoogleOAuthError && error.code === "invalid_google_response"
  ), "Malformed token JSON must be rejected.")
  const missingToken = createProvider(async () => new Response(JSON.stringify({ expires_in: 10 }), { status: 200 }))
  await assert.rejects(missingToken.refreshAccessToken({ refreshToken: "secret" }), (error) => (
    error instanceof GoogleOAuthError && error.code === "missing_access_token"
  ), "A successful response without an access token must be rejected.")
})

test("validates non-array scopes and malformed successful token payloads", async () => {
  const base = { clientId: "client-id",
clientSecret: "client-secret",
redirectUri: "https://example.com/callback" }
  assert.throws(() => createGoogleOAuthProvider({ ...base,
scopes: "scope" }), /scopes/, "A non-array scope value must be rejected.")
  const nullPayload = createProvider(async () => new Response("null", { status: 200 }))
  await assert.rejects(nullPayload.refreshAccessToken({ refreshToken: "token" }), (error) => (
    error instanceof GoogleOAuthError && error.code === "invalid_google_response"
  ), "A null token payload must be rejected.")
  const arrayPayload = createProvider(async () => new Response("[]", { status: 200 }))
  await assert.rejects(arrayPayload.refreshAccessToken({ refreshToken: "token" }), (error) => (
    error instanceof GoogleOAuthError && error.code === "invalid_google_response"
  ), "An array token payload must be rejected.")
  const minimalIdentity = createProvider(async () => new Response(JSON.stringify({ sub: "subject-only" }), { status: 200 }))
  const identity = await minimalIdentity.fetchIdentity({ accessToken: "token" })
  assert.equal(identity.email, null, "An omitted email must normalize to null.")
  assert.equal(identity.displayName, null, "An omitted display name must normalize to null.")
  assert.equal(identity.emailVerified, false, "An omitted verification flag must normalize to false.")
})

test("classifies identity and revocation failures without leaking provider details", async () => {
  const offline = createProvider(async () => { throw new Error("private network detail") })
  await assert.rejects(offline.fetchIdentity({ accessToken: "token" }), (error) => (
    error instanceof GoogleOAuthError && error.code === "google_identity_unavailable"
  ), "Identity transport failures must be mapped to a redacted error.")
  const invalidJson = createProvider(async () => new Response("not-json", { status: 200 }))
  await assert.rejects(invalidJson.fetchIdentity({ accessToken: "token" }), (error) => (
    error instanceof GoogleOAuthError && error.code === "invalid_google_identity_response"
  ), "Malformed identity JSON must be rejected.")
  const denied = createProvider(async () => new Response(JSON.stringify({ error: "access_denied" }), { status: 403 }))
  await assert.rejects(denied.fetchIdentity({ accessToken: "token" }), (error) => (
    error instanceof GoogleOAuthError && error.code === "access_denied"
  ), "Google identity authorization failures must remain typed.")
  const missingSubject = createProvider(async () => new Response(JSON.stringify({ email: "user@example.com" }), { status: 200 }))
  await assert.rejects(missingSubject.fetchIdentity({ accessToken: "token" }), (error) => (
    error instanceof GoogleOAuthError && error.code === "google_identity_missing_subject"
  ), "Identity responses without a stable subject must be rejected.")
  const revokeOffline = createProvider(async () => { throw new Error("private network detail") })
  await assert.rejects(revokeOffline.revokeToken({ token: "token" }), (error) => (
    error instanceof GoogleOAuthError && error.code === "google_revocation_unavailable"
  ), "Revocation transport failures must be mapped to a redacted error.")
  const revokeDenied = createProvider(async () => new Response(null, { status: 503 }))
  await assert.rejects(revokeDenied.revokeToken({ token: "token" }), (error) => (
    error instanceof GoogleOAuthError && error.code === "google_revocation_failed" && error.status === 503
  ), "A rejected revocation response must not be reported as success.")
})
