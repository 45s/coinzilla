import assert from "node:assert/strict"
import test from "node:test"
import { createGoogleAccountUseCases, YouTubeManagerOAuthError } from "./create-google-account-use-cases.js"

function createCallLedger() {
  return {
    exchanges: [],
    identities: [],
    upserts: [],
    revoked: [],
    reauthorization: [],
    replacements: [],
    profiles: [],
  }
}

function createOAuthTransactionFake({ stateTransactions }) {
  return {
    async create(input) {
      const state = "state-value-012345678901234567890123"
      stateTransactions.set(state, {
        ownerId: input.ownerId,
        redirectUri: input.redirectUri,
        dashboardOrigin: input.dashboardOrigin,
        codeVerifier: "pkce-verifier",
      })
      return { state,
codeChallenge: "pkce-challenge" }
    },
    async consume({ state }) {
      const transaction = stateTransactions.get(state) ?? null
      stateTransactions.delete(state)
      return transaction
    },
  }
}

function createGoogleOAuthFake({ calls, overrides = {} }) {
  return {
    createAuthorizationUrl: (input) => `https://accounts.google.com/authorize?state=${input.state}`,
    async exchangeAuthorizationCode(input) {
      calls.exchanges.push(input)
      return {
        accessToken: "access-token",
        refreshToken: "refresh-token",
        expiresIn: 3600,
        scope: ["openid", "https://www.googleapis.com/auth/youtube.force-ssl"],
      }
    },
    async fetchIdentity(input) {
      calls.identities.push(input)
      return { subject: "google-subject",
email: "person@example.com",
displayName: "Person" }
    },
    async refreshAccessToken() {
      return { accessToken: "fresh-access-token",
refreshToken: null,
expiresIn: 3600 }
    },
    async revokeToken(input) {
      calls.revoked.push(input)
    },
    ...overrides,
  }
}

function createAccountFake({ calls, overrides = {} }) {
  return {
    async upsertAuthorizedAccount(input) {
      calls.upserts.push(input)
      return "account-id"
    },
    list: ({ ownerId }) => [{ id: "account-id",
ownerId }],
    getRefreshToken: () => "stored-refresh-token",
    replaceRefreshToken: (input) => calls.replacements.push(input),
    markReauthorizationRequired: (input) => calls.reauthorization.push(input),
    updateChannelProfile: (input) => calls.profiles.push(input),
    disconnect: (input) => input.status === "revoked",
    ...overrides,
  }
}

function createFakes(overrides = {}) {
  const stateTransactions = new Map([
    ["state-value-012345678901234567890123", {
      ownerId: "local-owner",
      redirectUri: "http://localhost:4300/api/v1/oauth/callback",
      dashboardOrigin: "http://127.0.0.1:4200",
      codeVerifier: "pkce-verifier",
    }],
  ])
  const calls = createCallLedger()
  const oauthTransactions = overrides.oauthTransactions
    ?? createOAuthTransactionFake({ stateTransactions })
  const googleOAuth = createGoogleOAuthFake({ calls,
overrides: overrides.googleOAuth })
  const accounts = createAccountFake({ calls,
overrides: overrides.accounts })
  return {
    calls,
    useCases: createGoogleAccountUseCases({
      oauthTransactions,
      googleOAuth,
      accounts,
      youtubeApi: {
        async fetchMyChannelProfile(input) {
          calls.profiles.push(input)
          return {
            youtubeChannelId: "channel-1",
            channelTitle: "Channel One",
            avatarUrl: "https://yt3.example/avatar.jpg",
          }
        },
      },
      redirectUri: "http://localhost:4300/api/v1/oauth/callback",
    }),
  }
}


test("starts OAuth for the authenticated local owner with a one-time state and PKCE challenge", async () => {
  const { useCases } = createFakes()
  const result = await useCases.beginAuthorization({ ownerId: "local-owner",
dashboardOrigin: "http://127.0.0.1:4200" })
  assert.match(result.authorizationUrl, /^https:\/\/accounts\.google\.com\/authorize\?state=/)
  await assert.rejects(
    useCases.beginAuthorization({ ownerId: "",
dashboardOrigin: "http://127.0.0.1:4200" }),
    (error) => error instanceof YouTubeManagerOAuthError && error.code === "UNAUTHENTICATED",
  )
})

test("completes the state-bound OAuth callback and persists only the account identity and refresh token port input", async () => {
  const { calls, useCases } = createFakes()
  const state = "state-value-012345678901234567890123"
  const result = await useCases.completeAuthorization({ state,
code: "google-code" })
  assert.deepEqual(result, { accountId: "account-id",
dashboardOrigin: "http://127.0.0.1:4200" })
  assert.deepEqual(calls.exchanges, [{ code: "google-code",
codeVerifier: "pkce-verifier" }])
  assert.deepEqual(calls.identities, [{ accessToken: "access-token" }])
  assert.equal(calls.upserts[0].ownerId, "local-owner")
  assert.equal(calls.upserts[0].refreshToken, "refresh-token")
  assert.deepEqual(calls.upserts[0].channelProfile, {
    youtubeChannelId: "channel-1",
    channelTitle: "Channel One",
    avatarUrl: "https://yt3.example/avatar.jpg",
  }, "OAuth must persist the authenticated YouTube channel profile with the linked Google account.")
  await assert.rejects(
    useCases.completeAuthorization({ state,
code: "replay" }),
    (error) => error.code === "OAUTH_STATE_INVALID",
  )
})

test("consumes state on denial and rejects redirect mismatch or missing authorization code", async () => {
  const denied = createFakes()
  await assert.rejects(
    denied.useCases.completeAuthorization({
      state: "state-value-012345678901234567890123",
      error: "access_denied",
    }),
    (error) => error.code === "OAUTH_ACCESS_DENIED",
  )

  const mismatch = createFakes({
    oauthTransactions: {
      async consume() {
        return {
          ownerId: "owner",
          redirectUri: "http://attacker.example/callback",
          dashboardOrigin: "http://127.0.0.1:4200",
          codeVerifier: "verifier",
        }
      },
    },
  })
  await assert.rejects(
    mismatch.useCases.completeAuthorization({ state: "state-value-012345678901234567890123",
code: "code" }),
    (error) => error.code === "OAUTH_REDIRECT_MISMATCH",
  )
})

test("refreshes access tokens and persists replacement refresh tokens when Google rotates them", async () => {
  const { calls, useCases } = createFakes({
    googleOAuth: {
      async refreshAccessToken() {
        return { accessToken: "fresh-access-token",
refreshToken: "rotated-refresh-token",
expiresIn: 3600 }
      },
    },
  })
  const token = await useCases.getAccessToken({ ownerId: "owner",
accountId: "account-id" })
  assert.deepEqual(token, { accessToken: "fresh-access-token",
expiresIn: 3600 })
  assert.deepEqual(calls.replacements, [{
    ownerId: "owner",
    accountId: "account-id",
    refreshToken: "rotated-refresh-token",
  }])
})

test("does not renew refresh-token age when Google refreshes only the short-lived access token", async () => {
  const { calls, useCases } = createFakes({
    googleOAuth: {
      async refreshAccessToken() {
        return {
          accessToken: "fresh-access-token",
          expiresIn: 3600,
        }
      },
    },
  })
  const token = await useCases.getAccessToken({
    ownerId: "owner",
    accountId: "account-id",
  })
  assert.deepEqual(token, {
    accessToken: "fresh-access-token",
    expiresIn: 3600,
  }, "A normal Google refresh operation must return the fresh one-hour access token.")
  assert.deepEqual(calls.replacements, [],
    "A response without a replacement refresh token must not rewrite the durable refresh credential or its seven-day age.")
})

test("marks invalid_grant accounts for reauthorization but preserves credentials on transient failures", async () => {
  const revoked = createFakes({
    googleOAuth: {
      async refreshAccessToken() {
        throw Object.assign(new Error("sensitive provider detail"), { code: "invalid_grant" })
      },
    },
  })
  await assert.rejects(
    revoked.useCases.getAccessToken({ ownerId: "owner",
accountId: "account-id" }),
    (error) => error instanceof YouTubeManagerOAuthError
      && error.code === "REAUTHORIZATION_REQUIRED"
      && error.cause?.code === "invalid_grant"
      && !error.message.includes("sensitive"),
  )
  assert.deepEqual(revoked.calls.reauthorization, [{ ownerId: "owner",
accountId: "account-id" }])

  const unavailable = createFakes({
    googleOAuth: {
      async refreshAccessToken() {
        throw new Error("network timeout")
      },
    },
  })
  await assert.rejects(
    unavailable.useCases.getAccessToken({ ownerId: "owner",
accountId: "account-id" }),
    (error) => error instanceof YouTubeManagerOAuthError
      && error.code === "GOOGLE_TEMPORARILY_UNAVAILABLE"
      && error.cause?.message === "network timeout",
  )
  assert.deepEqual(unavailable.calls.reauthorization, [])
})

test("revokes Google credentials before marking an account disconnected", async () => {
  const { calls, useCases } = createFakes()
  assert.equal(await useCases.disconnectAccount({ ownerId: "owner",
accountId: "account-id" }), true)
  assert.deepEqual(calls.revoked, [{ token: "stored-refresh-token" }])

  const failed = createFakes({
    googleOAuth: {
      async revokeToken() {
        throw new Error("provider failure")
      },
    },
  })
  await assert.rejects(
    failed.useCases.disconnectAccount({ ownerId: "owner",
accountId: "account-id" }),
    (error) => error instanceof YouTubeManagerOAuthError
      && error.code === "GOOGLE_REVOCATION_FAILED"
      && error.cause?.message === "provider failure",
  )
})

test("does not link a Google account unless the YouTube comment scope was granted", async () => {
  const { calls, useCases } = createFakes({
    googleOAuth: {
      async exchangeAuthorizationCode() {
        return {
          accessToken: "access-token",
          refreshToken: "refresh-token",
          expiresIn: 3600,
          scope: ["openid", "email"],
        }
      },
    },
  })
  await assert.rejects(
    useCases.completeAuthorization({
      state: "state-value-012345678901234567890123",
      code: "google-code",
    }),
    (error) => error.code === "YOUTUBE_SCOPE_NOT_GRANTED",
  )
  assert.deepEqual(calls.upserts, [])
  assert.deepEqual(calls.revoked, [{ token: "refresh-token" }])
})

test("revokes an unpersisted refresh token when Google identity verification fails", async () => {
  const { calls, useCases } = createFakes({
    googleOAuth: {
      async fetchIdentity() {
        throw new Error("private userinfo transport detail")
      },
    },
  })
  await assert.rejects(
    useCases.completeAuthorization({
      state: "state-value-012345678901234567890123",
      code: "google-code",
    }),
    (error) => error instanceof YouTubeManagerOAuthError
      && error.code === "GOOGLE_ACCOUNT_LINK_FAILED"
      && error.cause?.message === "private userinfo transport detail",
  )
  assert.deepEqual(calls.upserts, [])
  assert.deepEqual(calls.revoked, [{ token: "refresh-token" }])
})

test("backfills existing connected accounts with channel metadata using their encrypted refresh token", async () => {
  const { calls, useCases } = createFakes({
    accounts: {
      list: () => [{
        id: "account-id",
        status: "connected",
        youtubeChannelId: null,
        avatarUrl: null,
      }],
    },
  })
  await useCases.listAccounts({ ownerId: "local-owner" })
  assert.ok(
    calls.profiles.some((entry) => entry.ownerId === "local-owner"
      && entry.accountId === "account-id"
      && entry.profile?.youtubeChannelId === "channel-1"),
    "Existing account profile metadata must be persisted through the owner-scoped repository port.",
  )
})
