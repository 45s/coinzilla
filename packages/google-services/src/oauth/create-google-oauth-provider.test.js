import assert from "node:assert/strict"
import test from "node:test"
import { createGoogleOAuthProvider, GoogleOAuthError } from "./create-google-oauth-provider.js"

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
    state: "opaque-state",
    codeChallenge: "pkce-challenge",
  }))
  assert.equal(url.origin, "https://accounts.google.com", "Authorization must use Google's official OAuth endpoint.")
  assert.equal(url.searchParams.get("client_id"), "client-id", "The configured client ID must be sent.")
  assert.equal(url.searchParams.get("redirect_uri"), "http://localhost:4300/oauth/callback", "The exact configured redirect URI must be retained.")
  assert.equal(url.searchParams.get("access_type"), "offline", "The authorization flow must request offline access for server-side refresh.")
  assert.equal(url.searchParams.get("state"), "opaque-state", "The caller's one-time state must be returned unchanged.")
  assert.equal(url.searchParams.get("code_challenge_method"), "S256", "PKCE must use the S256 challenge method.")
  assert.deepEqual(url.searchParams.get("scope").split(" "), scopes, "The package must request only caller-selected scopes.")
})

test("exchanges authorization codes with PKCE and normalizes token responses", async () => {
  let request
  const provider = createProvider(async (url, options) => {
    request = { url, options }
    return new Response(JSON.stringify({
      access_token: "access-token",
      refresh_token: "refresh-token",
      expires_in: 3600,
      scope: scopes.join(" "),
      token_type: "Bearer",
    }), { status: 200 })
  })
  const tokens = await provider.exchangeAuthorizationCode({ code: "authorization-code", codeVerifier: "pkce-verifier" })
  const body = new URLSearchParams(request.options.body)
  assert.equal(request.url, "https://oauth2.googleapis.com/token", "Authorization codes must be exchanged at Google's token endpoint.")
  assert.equal(body.get("code_verifier"), "pkce-verifier", "The original PKCE verifier must accompany the authorization code.")
  assert.equal(body.get("client_secret"), "client-secret", "The client secret must remain in the server-side token request.")
  assert.equal(tokens.accessToken, "access-token", "The provider must normalize the access token.")
  assert.equal(tokens.refreshToken, "refresh-token", "The provider must return the refresh token to its trusted server caller.")
  assert.equal(tokens.expiresIn, 3600, "The provider must preserve the token lifetime.")
})

test("refreshes access tokens without requiring Google to return a replacement refresh token", async () => {
  const provider = createProvider(async (_url, options) => {
    const body = new URLSearchParams(options.body)
    assert.equal(body.get("grant_type"), "refresh_token", "Refresh requests must use the OAuth refresh-token grant.")
    assert.equal(body.get("refresh_token"), "stored-refresh-token", "Refresh requests must use the caller's stored token.")
    return new Response(JSON.stringify({ access_token: "refreshed-token", expires_in: 3600 }), { status: 200 })
  })
  const tokens = await provider.refreshAccessToken({ refreshToken: "stored-refresh-token" })
  assert.equal(tokens.accessToken, "refreshed-token", "The refreshed access token must be returned.")
  assert.equal(tokens.refreshToken, null, "An omitted replacement refresh token must be represented as null.")
})

test("loads OpenID identity and revokes credentials without placing tokens in URLs", async () => {
  const calls = []
  const provider = createProvider(async (url, options) => {
    calls.push({ url, options })
    if (url.endsWith("/userinfo")) {
      return new Response(JSON.stringify({ sub: "google-subject", email: "user@example.com", email_verified: true }), { status: 200 })
    }
    return new Response(null, { status: 200 })
  })
  const identity = await provider.fetchIdentity({ accessToken: "access-token" })
  assert.equal(identity.subject, "google-subject", "Identity must be keyed by Google's stable subject.")
  assert.equal(identity.email, "user@example.com", "Available verified account email must be preserved.")
  assert.equal(await provider.revokeToken({ token: "refresh-token" }), true, "Successful revocation must return true.")
  assert.equal(new URL(calls[1].url).search, "", "Revocation credentials must never be placed in a URL.")
  assert.equal(new URLSearchParams(calls[1].options.body).get("token"), "refresh-token", "Revocation must send the token in the request body.")
})

test("redacts provider failures and rejects malformed OAuth configuration and responses", async () => {
  assert.throws(() => createGoogleOAuthProvider({
    clientId: "client-id",
    clientSecret: "client-secret",
    redirectUri: "https://example.com/callback",
    scopes: [],
  }), /scope/, "The provider must reject an empty scope list rather than silently request broad access.")
  const failed = createProvider(async () => new Response(JSON.stringify({
    error: "invalid_grant",
    error_description: "sensitive provider detail",
  }), { status: 400 }))
  await assert.rejects(failed.refreshAccessToken({ refreshToken: "secret" }), (error) => (
    error instanceof GoogleOAuthError
      && error.code === "invalid_grant"
      && !error.message.includes("sensitive provider detail")
  ), "Provider error descriptions must not leak into application-facing errors.")
  const malformed = createProvider(async () => new Response(JSON.stringify({ email: "missing-subject@example.com" }), { status: 200 }))
  await assert.rejects(malformed.fetchIdentity({ accessToken: "access-token" }), (error) => error instanceof GoogleOAuthError && error.code === "google_identity_missing_subject", "Identity responses without a stable subject must be rejected.")
})
