import assert from "node:assert/strict"
import { once } from "node:events"
import test from "node:test"
import { createGoogleAccountUseCases } from "../../application/create-google-account-use-cases.js"
import { createCommentSubmissionUseCases } from "../../application/create-comment-submission-use-cases.js"
import { createCredentialCipher } from "../crypto/create-credential-cipher.js"
import { createGoogleOAuthProvider } from "@coinzilla/google-services"
import { createYoutubeDataApi } from "../youtube/create-youtube-data-api.js"
import { createYoutubeManagerServer } from "./create-youtube-manager-server.js"
import { createYoutubeManagerDatabase } from "../persistence/create-youtube-manager-database.js"
import { createLocalSessionRepository } from "../persistence/create-local-session-repository.js"
import { createOAuthTransactionRepository } from "../persistence/create-oauth-transaction-repository.js"
import { createYoutubeAccountRepository } from "../persistence/create-youtube-account-repository.js"
import { createCommentDraftRepository } from "../persistence/create-comment-draft-repository.js"
import { createCommentSubmissionRepository } from "../persistence/create-comment-submission-repository.js"

const dashboardOrigin = "http://127.0.0.1:4200"
const pairingCode = "integration-pairing-secret-0123456789-abcdef"

function cookiePair(response) {
  const cookies = response.headers.getSetCookie()
  const session = cookies.find((cookie) => cookie.startsWith("youtube_manager_session="))
  const csrf = cookies.find((cookie) => cookie.startsWith("youtube_manager_csrf="))
  assert.ok(session)
  assert.ok(csrf)
  return {
    cookie: [session.split(";")[0], csrf.split(";")[0]].join("; "),
    csrfToken: decodeURIComponent(csrf.split(";")[0].split("=")[1]),
  }
}

function sessionId(cookie) {
  const entry = cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith("youtube_manager_session="))
  return entry?.slice("youtube_manager_session=".length) ?? null
}

test("pairs, links a Google account, drafts and submits one comment, records history and revokes credentials", async () => {
  const database = await createYoutubeManagerDatabase({ filename: ":memory:" })
  const cipher = createCredentialCipher({
    keys: { v1: Buffer.alloc(32, 7) },
    activeKeyVersion: "v1",
  })
  const sessions = createLocalSessionRepository({ database, pairingCode })
  await sessions.initialize()
  const oauthTransactions = createOAuthTransactionRepository({ database, cipher })
  const accounts = createYoutubeAccountRepository({ database, cipher })
  const drafts = createCommentDraftRepository({ database })
  const submissions = createCommentSubmissionRepository({ database })
  submissions.markInterruptedPendingUnknown()

  let youtubeMutationCount = 0
  let revokedToken = null
  let googleAccounts
  let submissionUseCases
  const { server } = createYoutubeManagerServer({
    resolveSession: (request) => sessions.resolve(sessionId(request.headers.cookie ?? "")),
    pairSession: (input) => sessions.pair(input),
    revokeSession: (request) => sessions.revoke(sessionId(request.headers.cookie ?? "")),
    beginOAuthAuthorization: (input) => googleAccounts.beginAuthorization(input),
    completeOAuthAuthorization: (input) => googleAccounts.completeAuthorization(input),
    listAccounts: (input) => googleAccounts.listAccounts(input),
    disconnectAccount: (input) => googleAccounts.disconnectAccount(input),
    createDraft: (input) => drafts.create(input),
    listDrafts: (input) => drafts.list(input),
    updateDraft: (input) => drafts.update(input),
    markDraftReady: (input) => drafts.markReady(input),
    cancelDraft: (input) => drafts.cancel(input),
    submitComment: (input) => submissionUseCases.confirmAndSubmit(input),
    listSubmissionHistory: (input) => submissions.list(input),
    allowedDashboardOrigins: [dashboardOrigin],
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const port = server.address().port
  const redirectUri = `http://127.0.0.1:${port}/api/v1/oauth/callback`

  const googleOAuth = createGoogleOAuthProvider({
    clientId: "test-client-id",
    clientSecret: "test-client-secret",
    redirectUri,
    scopes: ["openid", "email", "profile", "https://www.googleapis.com/auth/youtube.force-ssl"],
    fetchImpl: async (url, options = {}) => {
      if (url === "https://oauth2.googleapis.com/token") {
        const form = new URLSearchParams(options.body)
        if (form.get("grant_type") === "authorization_code") {
          assert.equal(form.get("code_verifier").length, 43)
          return new Response(JSON.stringify({
            access_token: "ephemeral-google-access-token",
            refresh_token: "google-refresh-token-secret",
            expires_in: 3600,
            scope: "openid email profile https://www.googleapis.com/auth/youtube.force-ssl",
            token_type: "Bearer",
          }), { status: 200 })
        }
        assert.equal(form.get("grant_type"), "refresh_token")
        assert.equal(form.get("refresh_token"), "google-refresh-token-secret")
        return new Response(JSON.stringify({
          access_token: "ephemeral-refreshed-access-token",
          expires_in: 3600,
          token_type: "Bearer",
        }), { status: 200 })
      }
      if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
        assert.equal(options.headers.authorization, "Bearer ephemeral-google-access-token")
        return new Response(JSON.stringify({
          sub: "google-subject-1",
          email: "channel@example.com",
          name: "Channel Owner",
          email_verified: true,
        }), { status: 200 })
      }
      if (url === "https://oauth2.googleapis.com/revoke") {
        revokedToken = new URLSearchParams(options.body).get("token")
        return new Response(null, { status: 200 })
      }
      throw new Error("Unexpected Google endpoint.")
    },
  })
  googleAccounts = createGoogleAccountUseCases({
    oauthTransactions,
    googleOAuth,
    accounts,
    redirectUri,
  })
  const youtubeApi = createYoutubeDataApi({
    fetchImpl: async (url, options) => {
      youtubeMutationCount += 1
      assert.equal(url.toString(), "https://youtube.googleapis.com/youtube/v3/commentThreads?part=snippet")
      assert.equal(options.headers.authorization, "Bearer ephemeral-refreshed-access-token")
      const body = JSON.parse(options.body)
      assert.equal(body.snippet.videoId, "abcdefghijk")
      assert.equal(body.snippet.topLevelComment.snippet.textOriginal, "A manually approved comment.")
      return new Response(JSON.stringify({
        id: "thread-1",
        snippet: { topLevelComment: { id: "youtube-comment-1" } },
      }), { status: 200 })
    },
  })
  submissionUseCases = createCommentSubmissionUseCases({
    submissions,
    googleAccounts,
    youtubeApi,
  })

  const baseUrl = `http://127.0.0.1:${port}/api/v1`
  const mutationHeaders = (cookie, csrfToken) => ({
    origin: dashboardOrigin,
    "sec-fetch-site": "same-site",
    cookie,
    "x-csrf-token": csrfToken,
    "content-type": "application/json",
  })

  try {
    const pairing = await fetch(`${baseUrl}/pairing`, {
      method: "POST",
      headers: {
        origin: dashboardOrigin,
        "sec-fetch-site": "same-site",
        "content-type": "application/json",
      },
      body: JSON.stringify({ pairingCode }),
    })
    assert.equal(pairing.status, 200)
    const paired = cookiePair(pairing)
    assert.equal((await pairing.json()).authenticated, true)
    assert.equal((await fetch(`${baseUrl}/session`, {
      headers: { origin: dashboardOrigin, cookie: paired.cookie },
    })).status, 200)

    const authorization = await fetch(`${baseUrl}/oauth/authorize`, {
      method: "POST",
      headers: mutationHeaders(paired.cookie, paired.csrfToken),
      body: "{}",
    })
    assert.equal(authorization.status, 200)
    const authorizationUrl = new URL((await authorization.json()).authorizationUrl)
    const state = authorizationUrl.searchParams.get("state")
    assert.ok(state)
    assert.equal(authorizationUrl.searchParams.get("redirect_uri"), redirectUri)

    const callback = await fetch(
      `${baseUrl}/oauth/callback?state=${encodeURIComponent(state)}&code=google-authorization-code`,
      { redirect: "manual" },
    )
    assert.equal(callback.status, 303)
    assert.equal(callback.headers.get("location"), `${dashboardOrigin}/?youtubeManager=connected`)

    const accountResponse = await fetch(`${baseUrl}/accounts`, {
      headers: { origin: dashboardOrigin, cookie: paired.cookie },
    })
    assert.equal(accountResponse.status, 200)
    const accountBody = await accountResponse.json()
    assert.equal(accountBody.accounts.length, 1)
    const account = accountBody.accounts[0]
    assert.equal(account.email, "channel@example.com")
    assert.equal(account.status, "connected")
    assert.equal(JSON.stringify(accountBody).includes("google-refresh-token-secret"), false)
    assert.equal(JSON.stringify(accountBody).includes("ephemeral-google-access-token"), false)

    const created = await fetch(`${baseUrl}/drafts`, {
      method: "POST",
      headers: mutationHeaders(paired.cookie, paired.csrfToken),
      body: JSON.stringify({
        accountId: account.id,
        videoUrl: "https://www.youtube.com/watch?v=abcdefghijk",
        body: "A manually approved comment.",
      }),
    })
    assert.equal(created.status, 201)
    const draft = (await created.json()).draft
    assert.equal(draft.status, "draft")

    const prepared = await fetch(`${baseUrl}/drafts/${draft.id}/ready`, {
      method: "POST",
      headers: mutationHeaders(paired.cookie, paired.csrfToken),
      body: "{}",
    })
    assert.equal(prepared.status, 200)
    assert.equal((await prepared.json()).draft.status, "ready")

    const submitted = await fetch(`${baseUrl}/drafts/${draft.id}/submit`, {
      method: "POST",
      headers: mutationHeaders(paired.cookie, paired.csrfToken),
      body: JSON.stringify({ confirmed: true, submissionKey: "integration-confirmation-0001" }),
    })
    assert.equal(submitted.status, 200)
    assert.equal((await submitted.json()).submission.status, "succeeded")
    assert.equal(youtubeMutationCount, 1)

    const duplicate = await fetch(`${baseUrl}/drafts/${draft.id}/submit`, {
      method: "POST",
      headers: mutationHeaders(paired.cookie, paired.csrfToken),
      body: JSON.stringify({ confirmed: true, submissionKey: "integration-confirmation-0001" }),
    })
    assert.equal(duplicate.status, 200)
    assert.equal((await duplicate.json()).submission.status, "succeeded")
    assert.equal(youtubeMutationCount, 1, "Replaying the same confirmation must not repeat the YouTube mutation.")

    const history = await fetch(`${baseUrl}/submissions?draftId=${draft.id}`, {
      headers: { origin: dashboardOrigin, cookie: paired.cookie },
    })
    const historyBody = await history.json()
    assert.equal(history.status, 200)
    assert.equal(historyBody.submissions.length, 1)
    assert.equal(historyBody.submissions[0].youtubeCommentId, "youtube-comment-1")

    const disconnect = await fetch(`${baseUrl}/accounts/${account.id}`, {
      method: "DELETE",
      headers: mutationHeaders(paired.cookie, paired.csrfToken),
    })
    assert.equal(disconnect.status, 200)
    assert.equal(revokedToken, "google-refresh-token-secret")
    const afterDisconnect = await (await fetch(`${baseUrl}/accounts`, {
      headers: { origin: dashboardOrigin, cookie: paired.cookie },
    })).json()
    assert.equal(afterDisconnect.accounts[0].status, "revoked")
    const ownerId = database.prepare("SELECT owner_id FROM youtube_manager_identity WHERE singleton = 1").get().owner_id
    assert.equal(accounts.getRefreshToken({ ownerId, accountId: account.id }), null)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await database.close()
  }
})
