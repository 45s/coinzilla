import assert from "node:assert/strict"
import test from "node:test"
import { createGoogleOAuthProvider, GoogleOAuthError } from "./create-google-oauth-provider.js"

function createProvider(fetchImpl) {
  return createGoogleOAuthProvider({
    clientId: "client-id",
    clientSecret: "client-secret",
    redirectUri: "http://localhost:4300/api/v1/oauth/callback",
    fetchImpl,
  })
}

test("creates an offline authorization URL with exact YouTube scope, state and PKCE", () => {
  const provider = createProvider(async () => {
    throw new Error("Network must not be called while creating an authorization URL.")
  })
  const url = new URL(provider.createAuthorizationUrl({
    state: "opaque-state-value",
    codeChallenge: "base64url-s256-challenge",
  }))
  assert.equal(url.origin, "https://accounts.google.com")
  assert.equal(url.pathname, "/o/oauth2/v2/auth")
  assert.equal(url.searchParams.get("client_id"), "client-id")
  assert.equal(url.searchParams.get("redirect_uri"), "http://localhost:4300/api/v1/oauth/callback")
  assert.equal(url.searchParams.get("access_type"), "offline")
  assert.equal(url.searchParams.get("response_type"), "code")
  assert.equal(url.searchParams.get("state"), "opaque-state-value")
  assert.equal(url.searchParams.get("code_challenge"), "base64url-s256-challenge")
  assert.equal(url.searchParams.get("code_challenge_method"), "S256")
  assert.ok(url.searchParams.get("scope").split(" ").includes("https://www.googleapis.com/auth/youtube.force-ssl"))
})

test("exchanges an authorization code using PKCE and keeps access tokens in memory", async () => {
  let request
  const provider = createProvider(async (url, options) => {
    request = { url, options }
    return new Response(JSON.stringify({
      access_token: "short-lived-access-token",
      refresh_token: "long-lived-refresh-token",
      expires_in: 3600,
      scope: "openid https://www.googleapis.com/auth/youtube.force-ssl",
      token_type: "Bearer",
    }), { status: 200 })
  })
  const tokens = await provider.exchangeAuthorizationCode({
    code: "authorization-code",
    codeVerifier: "pkce-verifier",
  })
  assert.equal(request.url, "https://oauth2.googleapis.com/token")
  assert.equal(request.options.method, "POST")
  const body = new URLSearchParams(request.options.body)
  assert.equal(body.get("code"), "authorization-code")
  assert.equal(body.get("code_verifier"), "pkce-verifier")
  assert.equal(body.get("client_secret"), "client-secret")
  assert.equal(body.get("grant_type"), "authorization_code")
  assert.deepEqual(tokens, {
    accessToken: "short-lived-access-token",
    refreshToken: "long-lived-refresh-token",
    expiresIn: 3600,
    scope: ["openid", "https://www.googleapis.com/auth/youtube.force-ssl"],
    tokenType: "Bearer",
  })
})

test("refreshes access tokens and tolerates Google omitting a replacement refresh token", async () => {
  const provider = createProvider(async (_url, options) => {
    const body = new URLSearchParams(options.body)
    assert.equal(body.get("grant_type"), "refresh_token")
    assert.equal(body.get("refresh_token"), "stored-refresh-token")
    return new Response(JSON.stringify({
      access_token: "new-access-token",
      expires_in: 3600,
      token_type: "Bearer",
    }), { status: 200 })
  })
  const tokens = await provider.refreshAccessToken({ refreshToken: "stored-refresh-token" })
  assert.equal(tokens.accessToken, "new-access-token")
  assert.equal(tokens.refreshToken, null)
})

test("retrieves the verified Google account identity without exposing the access token", async () => {
  let authorization
  const provider = createProvider(async (_url, options) => {
    authorization = options.headers.authorization
    return new Response(JSON.stringify({
      sub: "google-subject",
      email: "channel@example.com",
      name: "Channel Owner",
      email_verified: true,
    }), { status: 200 })
  })
  assert.deepEqual(await provider.fetchIdentity({ accessToken: "ephemeral-access-token" }), {
    subject: "google-subject",
    email: "channel@example.com",
    displayName: "Channel Owner",
    emailVerified: true,
  })
  assert.equal(authorization, "Bearer ephemeral-access-token")
})

test("revokes credentials through the official endpoint without putting tokens in URLs", async () => {
  let request
  const provider = createProvider(async (url, options) => {
    request = { url, options }
    return new Response(null, { status: 200 })
  })
  assert.equal(await provider.revokeToken({ token: "secret-refresh-token" }), true)
  assert.equal(request.url, "https://oauth2.googleapis.com/revoke")
  assert.equal(new URL(request.url).search, "")
  assert.equal(new URLSearchParams(request.options.body).get("token"), "secret-refresh-token")
})

test("maps provider and network failures to redacted OAuth errors", async () => {
  const provider = createProvider(async () => new Response(JSON.stringify({
    error: "invalid_grant",
    error_description: "must not be returned to the caller",
  }), { status: 400 }))
  await assert.rejects(
    provider.refreshAccessToken({ refreshToken: "refresh-token" }),
    (error) => error instanceof GoogleOAuthError
      && error.code === "invalid_grant"
      && !error.message.includes("must not be returned"),
  )

  const offline = createProvider(async () => {
    throw new Error("network details and request secrets")
  })
  await assert.rejects(
    offline.fetchIdentity({ accessToken: "access-token" }),
    (error) => error instanceof GoogleOAuthError
      && error.code === "google_identity_unavailable"
      && !error.message.includes("network details"),
  )
})

test("rejects missing OAuth inputs and malformed identity responses", async () => {
  assert.throws(() => createGoogleOAuthProvider({
    clientId: "",
    clientSecret: "secret",
    redirectUri: "http://localhost/callback",
  }), /client ID/)
  const provider = createProvider(async () => new Response(JSON.stringify({ email: "missing-subject@example.com" }), { status: 200 }))
  await assert.rejects(
    provider.fetchIdentity({ accessToken: "access-token" }),
    (error) => error instanceof GoogleOAuthError && error.code === "google_identity_missing_subject",
  )
})
