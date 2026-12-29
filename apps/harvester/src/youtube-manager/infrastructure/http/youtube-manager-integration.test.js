import assert from "node:assert/strict"
import { once } from "node:events"
import test from "node:test"
import { createGoogleAccountUseCases } from "../../application/create-google-account-use-cases.js"
import { createCommentSubmissionUseCases } from "../../application/create-comment-submission-use-cases.js"
import { createCredentialCipher } from "../crypto/create-credential-cipher.js"
import { createGoogleOAuthProvider } from "@coinzilla/google-services"
import { createYoutubeDataApi } from "../youtube/create-youtube-data-api.js"
import { createYoutubeManagerServer } from "./create-youtube-manager-server.js"
import { createYoutubeManagerTestDatabase } from "../../../../test-support/youtube-manager-test-database.js"
import { createLocalSessionRepository } from "../persistence/create-local-session-repository.js"
import { createOAuthTransactionRepository } from "../persistence/create-oauth-transaction-repository.js"
import { createYoutubeAccountRepository } from "../persistence/create-youtube-account-repository.js"
import { createCommentDraftRepository } from "../persistence/create-comment-draft-repository.js"
import { createCommentSubmissionRepository } from "../persistence/create-comment-submission-repository.js"

const DASHBOARD_ORIGIN = "http://127.0.0.1:4200"
const PAIRING_CODE = "integration-pairing-secret-0123456789-abcdef"
const YOUTUBE_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl"

function cookiePair({ response }) {
  const cookies = response.headers.getSetCookie()
  const session = cookies.find((cookie) => cookie.startsWith("youtube_manager_session="))
  const csrf = cookies.find((cookie) => cookie.startsWith("youtube_manager_csrf="))
  assert.ok(session, "Pairing must set an opaque server session cookie.")
  assert.ok(csrf, "Pairing must set a separate CSRF cookie.")
  return {
    cookie: [session.split(";")[0], csrf.split(";")[0]].join("; "),
    csrfToken: decodeURIComponent(csrf.split(";")[0].split("=")[1]),
  }
}

function sessionId({ cookie }) {
  const entry = cookie.split(";").map((part) => part.trim())
    .find((part) => part.startsWith("youtube_manager_session="))
  return entry?.slice("youtube_manager_session=".length) ?? null
}

async function createPersistence() {
  const database = await createYoutubeManagerTestDatabase({ filename: ":memory:" })
  const cipher = createCredentialCipher({
    keys: { v1: Buffer.alloc(32, 7) },
    activeKeyVersion: "v1",
  })
  const sessions = createLocalSessionRepository({
    database,
    pairingCode: PAIRING_CODE,
  })
  await sessions.initialize()
  const persistence = {
    database,
    sessions,
    oauthTransactions: createOAuthTransactionRepository({
      database,
      cipher,
    }),
    accounts: createYoutubeAccountRepository({
      database,
      cipher,
    }),
    drafts: createCommentDraftRepository({ database }),
    submissions: createCommentSubmissionRepository({ database }),
  }
  persistence.submissions.markInterruptedPendingUnknown()
  return persistence
}

function createGoogleOAuthMock({ redirectUri, revokedToken }) {
  return createGoogleOAuthProvider({
    clientId: "test-client-id",
    clientSecret: "test-client-secret",
    redirectUri,
    scopes: ["openid", "email", "profile", YOUTUBE_SCOPE],
    fetchImpl: async (request) => {
      if (request.url === "https://oauth2.googleapis.com/token") {
        const form = new URLSearchParams(await request.clone().text())
        if (form.get("grant_type") === "authorization_code") {
          assert.equal(form.get("code_verifier").length, 43, "The callback must exchange the stored PKCE verifier.")
          return new Response(JSON.stringify({
            access_token: "ephemeral-google-access-token",
            refresh_token: "google-refresh-token-secret",
            expires_in: 3600,
            scope: `openid email profile ${YOUTUBE_SCOPE}`,
            token_type: "Bearer",
          }), { status: 200 })
        }
        assert.equal(form.get("grant_type"), "refresh_token", "Submission must refresh the linked account.")
        assert.equal(form.get("refresh_token"), "google-refresh-token-secret", "Refresh must use the encrypted stored token.")
        return new Response(JSON.stringify({
          access_token: "ephemeral-refreshed-access-token",
          expires_in: 3600,
          token_type: "Bearer",
        }), { status: 200 })
      }
      if (request.url === "https://openidconnect.googleapis.com/v1/userinfo") {
        assert.equal(request.headers.get("authorization"), "Bearer ephemeral-google-access-token", "Identity lookup must use the new access token.")
        return new Response(JSON.stringify({
          sub: "google-subject-1",
          email: "channel@example.com",
          name: "Channel Owner",
          email_verified: true,
        }), { status: 200 })
      }
      if (request.url === "https://oauth2.googleapis.com/revoke") {
        const form = new URLSearchParams(await request.clone().text())
        revokedToken.value = form.get("token")
        return new Response(null, { status: 200 })
      }
      throw new Error("Unexpected Google endpoint.")
    },
  })
}

function createYoutubeApiMock({ mutationCount, editCount }) {
  return createYoutubeDataApi({
    fetchImpl: async (request) => {
      if (request.url === "https://youtube.googleapis.com/youtube/v3/channels?part=snippet&mine=true") {
        assert.equal(request.method, "GET", "OAuth profile enrichment must be read-only.")
        assert.equal(request.headers.get("authorization"), "Bearer ephemeral-google-access-token", "Channel lookup must use the newly authorized access token.")
        return new Response(JSON.stringify({
          items: [{
            id: "youtube-channel-1",
            snippet: {
              title: "Channel Owner",
              thumbnails: { medium: { url: "https://yt3.example/channel-owner.jpg" } },
            },
          }],
        }), { status: 200 })
      }
      if (request.url === "https://youtube.googleapis.com/youtube/v3/comments?part=snippet") {
        editCount.value += 1
        assert.equal(request.method, "PUT", "Editing must use the existing-comment update operation.")
        assert.equal(
          request.headers.get("authorization"),
          "Bearer ephemeral-refreshed-access-token",
          "The linked account token must authorize the edit.",
        )
        const body = JSON.parse(await request.clone().text())
        assert.equal(body.id, "youtube-comment-1", "The edit must target the persisted YouTube comment ID.")
        assert.equal(body.snippet.textOriginal, "An edited comment.", "The edit must send the new human-written text.")
        return new Response(JSON.stringify({
          id: body.id,
          snippet: { textOriginal: body.snippet.textOriginal },
        }), { status: 200 })
      }
      mutationCount.value += 1
      assert.equal(
        request.url,
        "https://youtube.googleapis.com/youtube/v3/commentThreads?part=snippet",
        "Submission must use the official top-level comment endpoint.",
      )
      assert.equal(
        request.headers.get("authorization"),
        "Bearer ephemeral-refreshed-access-token",
        "The refreshed access token must authorize the YouTube mutation.",
      )
      const body = JSON.parse(await request.clone().text())
      assert.equal(body.snippet.videoId, "abcdefghijk", "The server must use the video ID from the saved draft.")
      assert.equal(
        body.snippet.topLevelComment.snippet.textOriginal,
        "A manually approved comment.",
        "The server must submit the saved comment body without client overrides.",
      )
      return new Response(JSON.stringify({
        id: "thread-1",
        snippet: { topLevelComment: { id: "youtube-comment-1" } },
      }), { status: 200 })
    },
  })
}

function createHttpServer({ persistence, application }) {
  const { sessions, drafts, submissions } = persistence
  return createYoutubeManagerServer({
    resolveSession: (request) => sessions.resolve(sessionId({ cookie: request.headers.cookie ?? "" })),
    pairSession: (input) => sessions.pair(input),
    revokeSession: (request) => sessions.revoke(sessionId({ cookie: request.headers.cookie ?? "" })),
    beginOAuthAuthorization: (input) => application.googleAccounts.beginAuthorization(input),
    completeOAuthAuthorization: (input) => application.googleAccounts.completeAuthorization(input),
    listAccounts: (input) => application.googleAccounts.listAccounts(input),
    disconnectAccount: (input) => application.googleAccounts.disconnectAccount(input),
    createDraft: (input) => drafts.create(input),
    listDrafts: (input) => drafts.list(input),
    updateDraft: (input) => drafts.update(input),
    markDraftReady: (input) => drafts.markReady(input),
    cancelDraft: (input) => drafts.cancel(input),
    submitComment: (input) => application.submissionUseCases.confirmAndSubmit(input),
    listSubmissionHistory: (input) => submissions.list(input),
    updatePublishedComment: (input) => application.submissionUseCases.updatePublishedComment(input),
    allowedDashboardOrigins: [DASHBOARD_ORIGIN],
  })
}

async function createFixture() {
  const persistence = await createPersistence()
  const application = { googleAccounts: null,
submissionUseCases: null }
  const mutationCount = { value: 0 }
  const editCount = { value: 0 }
  const revokedToken = { value: null }
  const { server } = createHttpServer({ persistence,
application })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const {port} = server.address()
  const redirectUri = `http://127.0.0.1:${port}/api/v1/youtube-manager/oauth/callback`
  const googleOAuth = createGoogleOAuthMock({
    redirectUri,
    revokedToken,
  })
  const youtubeApi = createYoutubeApiMock({
    mutationCount,
    editCount,
  })
  application.googleAccounts = createGoogleAccountUseCases({
    oauthTransactions: persistence.oauthTransactions,
    googleOAuth,
    accounts: persistence.accounts,
    youtubeApi,
    redirectUri,
  })
  application.submissionUseCases = createCommentSubmissionUseCases({
    submissions: persistence.submissions,
    drafts: persistence.drafts,
    googleAccounts: application.googleAccounts,
    youtubeApi,
  })
  return {
    ...persistence,
    server,
    baseUrl: `http://127.0.0.1:${port}/api/v1/youtube-manager`,
    redirectUri,
    mutationCount,
    editCount,
    revokedToken,
  }
}

function mutationHeaders({ cookie, csrfToken }) {
  return {
    origin: DASHBOARD_ORIGIN,
    "sec-fetch-site": "same-site",
    cookie,
    "x-csrf-token": csrfToken,
    "content-type": "application/json",
  }
}

async function pairDashboard({ baseUrl }) {
  const response = await fetch(`${baseUrl}/pairing`, {
    method: "POST",
    headers: {
      origin: DASHBOARD_ORIGIN,
      "sec-fetch-site": "same-site",
      "content-type": "application/json",
    },
    body: JSON.stringify({ pairingCode: PAIRING_CODE }),
  })
  assert.equal(response.status, 200, "The configured one-time pairing code must establish the local session.")
  const paired = cookiePair({ response })
  assert.equal((await response.json()).authenticated, true, "Successful pairing must authenticate the browser.")
  const session = await fetch(`${baseUrl}/session`, {
    headers: { origin: DASHBOARD_ORIGIN,
cookie: paired.cookie },
  })
  assert.equal(session.status, 200, "The paired session must authenticate subsequent requests.")
  return paired
}

async function linkGoogleAccount({ baseUrl, paired, redirectUri }) {
  const authorization = await fetch(`${baseUrl}/oauth/authorize`, {
    method: "POST",
    headers: mutationHeaders(paired),
    body: "{}",
  })
  assert.equal(authorization.status, 200, "An authenticated owner must be able to start Google OAuth.")
  const authorizationUrl = new URL((await authorization.json()).authorizationUrl)
  const state = authorizationUrl.searchParams.get("state")
  assert.ok(state, "The authorization URL must contain one-time state.")
  assert.equal(authorizationUrl.searchParams.get("redirect_uri"), redirectUri, "OAuth must use the exact local callback.")
  const callback = await fetch(
    `${baseUrl}/oauth/callback?state=${encodeURIComponent(state)}&code=google-authorization-code`,
    { redirect: "manual" },
  )
  assert.equal(callback.status, 303, "A valid state-bound callback must redirect to the Dashboard.")
  assert.equal(
    callback.headers.get("location"),
    `${DASHBOARD_ORIGIN}/?youtubeManager=connected`,
    "A successful account link must return to the paired Dashboard.",
  )
  const accountResponse = await fetch(`${baseUrl}/accounts`, {
    headers: { origin: DASHBOARD_ORIGIN,
cookie: paired.cookie },
  })
  assert.equal(accountResponse.status, 200, "The paired owner must be able to list linked accounts.")
  const accountBody = await accountResponse.json()
  assert.equal(accountBody.accounts.length, 1, "The Google subject must be linked exactly once.")
  const [account] = accountBody.accounts
  assert.equal(account.email, "channel@example.com", "The verified Google email must be shown.")
  assert.equal(account.status, "connected", "A persisted refresh token must produce a connected account.")
  assert.equal(account.youtubeChannelId, "youtube-channel-1", "The account API must expose the linked YouTube channel ID.")
  assert.equal(account.channelTitle, "Channel Owner", "The account API must expose the channel title.")
  assert.equal(account.avatarUrl, "https://yt3.example/channel-owner.jpg", "The account API must expose the persisted YouTube channel avatar URL.")
  const serialized = JSON.stringify(accountBody)
  assert.equal(serialized.includes("google-refresh-token-secret"), false, "Refresh tokens must never reach API responses.")
  assert.equal(serialized.includes("ephemeral-google-access-token"), false, "Access tokens must never reach API responses.")
  return account
}

async function createReadyDraft({ baseUrl, paired, account }) {
  const created = await fetch(`${baseUrl}/drafts`, {
    method: "POST",
    headers: mutationHeaders(paired),
    body: JSON.stringify({
      accountId: account.id,
      videoUrl: "https://www.youtube.com/watch?v=abcdefghijk",
      body: "A manually approved comment.",
    }),
  })
  assert.equal(created.status, 201, "The owner must be able to create an assigned draft.")
  const {draft} = await created.json()
  assert.equal(draft.status, "draft", "A new comment must remain an unpublished draft.")
  const prepared = await fetch(`${baseUrl}/drafts/${draft.id}/ready`, {
    method: "POST",
    headers: mutationHeaders(paired),
    body: "{}",
  })
  assert.equal(prepared.status, 200, "A valid draft must be preparable.")
  assert.equal((await prepared.json()).draft.status, "ready", "Preparing a draft must not publish it.")
  return draft
}

async function submitOnceAndReplay({ baseUrl, paired, draft, mutationCount }) {
  const submissionUrl = `${baseUrl}/drafts/${draft.id}/submit`
  const body = JSON.stringify({ confirmed: true,
submissionKey: "integration-confirmation-0001" })
  const first = await fetch(submissionUrl, {
    method: "POST",
    headers: mutationHeaders(paired),
    body,
  })
  assert.equal(first.status, 200, "An explicitly confirmed ready draft must be submitted.")
  assert.equal((await first.json()).submission.status, "succeeded", "The durable result must record success.")
  assert.equal(mutationCount.value, 1, "The first confirmation must make exactly one YouTube mutation.")
  const duplicate = await fetch(submissionUrl, {
    method: "POST",
    headers: mutationHeaders(paired),
    body,
  })
  assert.equal(duplicate.status, 200, "An idempotent replay must return the existing submission.")
  assert.equal((await duplicate.json()).submission.status, "succeeded", "A replay must preserve the original result.")
  assert.equal(mutationCount.value, 1, "Replaying a confirmation must never repeat the YouTube mutation.")
}

async function verifyHistoryAndDisconnect({ fixture, paired, account, draft }) {
  const history = await fetch(`${fixture.baseUrl}/submissions?draftId=${draft.id}`, {
    headers: { origin: DASHBOARD_ORIGIN,
cookie: paired.cookie },
  })
  const historyBody = await history.json()
  assert.equal(history.status, 200, "The owner must be able to read submission history.")
  assert.equal(historyBody.submissions.length, 1, "Only one durable attempt must exist.")
  assert.equal(historyBody.submissions[0].youtubeCommentId, "youtube-comment-1", "History must retain the YouTube comment ID.")
  const disconnect = await fetch(`${fixture.baseUrl}/accounts/${account.id}`, {
    method: "DELETE",
    headers: mutationHeaders(paired),
  })
  assert.equal(disconnect.status, 200, "The owner must be able to revoke and disconnect an account.")
  assert.equal(fixture.revokedToken.value, "google-refresh-token-secret", "Google revocation must receive the stored refresh token.")
  const afterDisconnect = await (await fetch(`${fixture.baseUrl}/accounts`, {
    headers: { origin: DASHBOARD_ORIGIN,
cookie: paired.cookie },
  })).json()
  assert.equal(afterDisconnect.accounts[0].status, "revoked", "A revoked account must not remain connected.")
  const ownerId = fixture.database.prepare(
    "SELECT owner_id FROM youtube_manager_identity WHERE singleton = 1",
  ).get().owner_id
  assert.equal(
    fixture.accounts.getRefreshToken({ ownerId,
accountId: account.id }),
    null,
    "A disconnected account must no longer retain a local refresh token.",
  )
}

async function closeFixture({ fixture }) {
  await new Promise((resolve) => fixture.server.close(resolve))
  await fixture.database.close()
}

test("pairs, links, drafts, submits once, records history and revokes credentials", async () => {
  const fixture = await createFixture()
  try {
    const paired = await pairDashboard({ baseUrl: fixture.baseUrl })
    const account = await linkGoogleAccount({
      baseUrl: fixture.baseUrl,
      paired,
      redirectUri: fixture.redirectUri,
    })
    const draft = await createReadyDraft({ baseUrl: fixture.baseUrl,
paired,
account })
    await submitOnceAndReplay({
      baseUrl: fixture.baseUrl,
      paired,
      draft,
      mutationCount: fixture.mutationCount,
    })
    await verifyHistoryAndDisconnect({ fixture,
paired,
account,
draft })
  } finally {
    await closeFixture({ fixture })
  }
})


test("edits an existing successful comment without inserting a duplicate", async () => {
  const fixture = await createFixture()
  try {
    const paired = await pairDashboard({ baseUrl: fixture.baseUrl })
    const account = await linkGoogleAccount({
      baseUrl: fixture.baseUrl,
      paired,
      redirectUri: fixture.redirectUri,
    })
    const draft = await createReadyDraft({
      baseUrl: fixture.baseUrl,
      paired,
      account,
    })
    await submitOnceAndReplay({
      baseUrl: fixture.baseUrl,
      paired,
      draft,
      mutationCount: fixture.mutationCount,
    })
    const history = await fetch(`${fixture.baseUrl}/submissions?draftId=${draft.id}`, {
      headers: {
        origin: DASHBOARD_ORIGIN,
        cookie: paired.cookie,
      },
    })
    const { submissions } = await history.json()
    const [submission] = submissions
    const updated = await fetch(`${fixture.baseUrl}/comments/${submission.id}`, {
      method: "PATCH",
      headers: mutationHeaders(paired),
      body: JSON.stringify({ body: "An edited comment." }),
    })
    assert.equal(updated.status, 200, "The authenticated owner must be able to edit a previously successful comment.")
    assert.equal(
      (await updated.json()).comment.body,
      "An edited comment.",
      "The local record must reflect the successful remote edit.",
    )
    assert.equal(fixture.editCount.value, 1, "The exact existing YouTube comment must be updated once.")
    assert.equal(fixture.mutationCount.value, 1, "Editing must not create a second top-level comment.")
  } finally {
    await closeFixture({ fixture })
  }
})
