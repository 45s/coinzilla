import assert from "node:assert/strict"
import { createServer } from "node:http"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { createSqliteDatabase } from "@coinzilla/db"
import { createYoutubeManagerFeature } from "./create-youtube-manager-feature.js"
import { YoutubeManagerInitializationError } from "../application/errors/youtube-manager-initialization-error.js"

const DASHBOARD_ORIGIN = "http://127.0.0.1:4200"
const PAIRING_CODE = "feature-test-pairing-code-with-more-than-32-characters"

function createFeatureEnvironment({ databasePath } = {}) {
  const credentialKey = Buffer.alloc(32, 7).toString("base64url")
  return {
    HARVESTER_API_PORT: "4201",
    NODE_ENV: "test",
    YOUTUBE_MANAGER_DATABASE_PATH: databasePath,
    YOUTUBE_MANAGER_PAIRING_CODE: PAIRING_CODE,
    YOUTUBE_MANAGER_CREDENTIAL_KEYS: JSON.stringify({ v1: credentialKey }),
    YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION: "v1",
    YOUTUBE_MANAGER_GOOGLE_CLIENT_ID: "test-client-id",
    YOUTUBE_MANAGER_GOOGLE_CLIENT_SECRET: "test-client-secret",
    YOUTUBE_MANAGER_GOOGLE_REDIRECT_URI: "http://127.0.0.1:4201/api/v1/youtube-manager/oauth/callback",
  }
}

async function withFeatureServer({ feature, run } = {}) {
  const server = createServer((...requestArguments) => {
    const [request, response] = requestArguments
    feature.requestHandler({
      request,
      response,
      server,
    })
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  try {
    await run({
      baseUrl: `http://127.0.0.1:${server.address().port}/api/v1/youtube-manager`,
    })
  } finally {
    await new Promise((...callbacks) => {
      const [resolve, reject] = callbacks
      server.close((error) => error ? reject(error) : resolve())
    })
  }
}

async function pairFeatureSession({ baseUrl } = {}) {
  const pairingResponse = await fetch(`${baseUrl}/pairing`, {
    method: "POST",
    headers: {
      origin: DASHBOARD_ORIGIN,
      "sec-fetch-site": "same-site",
      "sec-fetch-mode": "cors",
      "content-type": "application/json",
    },
    body: JSON.stringify({ pairingCode: PAIRING_CODE }),
  })
  assert.equal(pairingResponse.status, 200)
  const pairing = await pairingResponse.json()
  assert.equal(typeof pairing.csrfToken, "string")
  const setCookies = pairingResponse.headers.getSetCookie?.()
    ?? [pairingResponse.headers.get("set-cookie") ?? ""]
  const cookie = setCookies.map((value) => value.split(";")[0]).join("; ")
  assert.match(cookie, /youtube_manager_session=/)
  assert.match(cookie, /youtube_manager_csrf=/)
  return {
    cookie,
    csrfToken: pairing.csrfToken,
  }
}

async function assertAuthenticatedFeatureReads({ baseUrl, headers } = {}) {
  const sessionResponse = await fetch(`${baseUrl}/session`, {
    headers,
  })
  assert.equal(sessionResponse.status, 200)
  assert.equal((await sessionResponse.json()).authenticated, true)

  const accountsResponse = await fetch(`${baseUrl}/accounts`, {
    headers,
  })
  assert.equal(accountsResponse.status, 200)
  assert.deepEqual((await accountsResponse.json()).accounts, [])

  const draftsResponse = await fetch(`${baseUrl}/drafts`, {
    headers,
  })
  assert.equal(draftsResponse.status, 200)
  assert.deepEqual((await draftsResponse.json()).drafts, [])

  const submissionsResponse = await fetch(`${baseUrl}/submissions`, {
    headers,
  })
  assert.equal(submissionsResponse.status, 200)
  assert.deepEqual((await submissionsResponse.json()).submissions, [])
}

async function assertOAuthAndSessionRevocation({ baseUrl, headers, csrfToken } = {}) {
  const oauthResponse = await fetch(`${baseUrl}/oauth/authorize`, {
    method: "POST",
    headers: {
      ...headers,
      "x-csrf-token": csrfToken,
    },
  })
  assert.equal(oauthResponse.status, 200)
  const authorization = await oauthResponse.json()
  assert.match(authorization.authorizationUrl, /^https:\/\/accounts\.google\.com\//)

  const logoutResponse = await fetch(`${baseUrl}/session`, {
    method: "DELETE",
    headers: {
      ...headers,
      "x-csrf-token": csrfToken,
    },
  })
  assert.equal(logoutResponse.status, 200)
  const revokedSessionResponse = await fetch(`${baseUrl}/session`, {
    headers,
  })
  assert.equal(revokedSessionResponse.status, 401)
}

test("composes paired OAuth and owner-scoped YouTube services on an independent SQLite database", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-youtube-feature-"))
  const feature = {
    current: null,
  }
  t.after(async () => {
    await feature.current?.close()
    await rm(directory, {
      recursive: true,
      force: true,
    })
  })
  feature.current = await createYoutubeManagerFeature({
    env: createFeatureEnvironment({
      databasePath: path.join(directory, "youtube-manager.sqlite"),
    }),
  })

  await withFeatureServer({
    feature: feature.current,
    run: async ({ baseUrl }) => {
      const { cookie, csrfToken } = await pairFeatureSession({ baseUrl })
      const headers = {
        origin: DASHBOARD_ORIGIN,
        "sec-fetch-site": "same-site",
        "sec-fetch-mode": "cors",
        cookie,
      }
      await assertAuthenticatedFeatureReads({
        baseUrl,
        headers,
      })
      await assertOAuthAndSessionRevocation({
        baseUrl,
        headers,
        csrfToken,
      })
    },
  })
})


test("closes its independent database when YouTube initialization fails", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-youtube-failed-init-"))
  const filename = path.join(directory, "youtube-manager.sqlite")
  const seed = createSqliteDatabase({ filename })
  await seed.connect()
  seed.exec("CREATE TABLE oauth_transactions (existing_marker TEXT)")
  await seed.close()
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))

  await assert.rejects(
    createYoutubeManagerFeature({
      env: createFeatureEnvironment({
        databasePath: filename,
      }),
    }),
    (error) => error instanceof YoutubeManagerInitializationError
      && error.code === "YOUTUBE_MANAGER_DATABASE_MIGRATION_FAILED"
      && error.cause?.message?.includes("already exists"),
  )

  const reopened = createSqliteDatabase({ filename })
  await reopened.connect()
  try {
    assert.equal(
      reopened.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'oauth_transactions'",
      ).get()?.name,
      "oauth_transactions",
      "Failed optional initialization must release its own SQLite connection without deleting existing file data.",
    )
  } finally {
    await reopened.close()
  }
})

test("wraps invalid YouTube configuration in an owner-specific custom error", async () => {
  await assert.rejects(
    () => createYoutubeManagerFeature({
      env: {
        NODE_ENV: "test",
        YOUTUBE_MANAGER_PAIRING_CODE: PAIRING_CODE,
        YOUTUBE_MANAGER_CREDENTIAL_KEYS: "{invalid-json",
        YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION: "v1",
      },
    }),
    (error) => {
      assert.ok(error instanceof YoutubeManagerInitializationError)
      assert.equal(error.code, "YOUTUBE_MANAGER_CONFIGURATION_INVALID")
      assert.equal(error.stage, "configuration")
      assert.ok(error.cause instanceof Error,
        "The original configuration parser failure must remain available as cause.")
      assert.match(error.reason, /YOUTUBE_MANAGER_CREDENTIAL_KEYS/)
      return true
    },
  )
})

test("classifies unsafe database paths before opening SQLite", async () => {
  await assert.rejects(
    () => createYoutubeManagerFeature({
      env: {
        NODE_ENV: "test",
        YOUTUBE_MANAGER_PAIRING_CODE: PAIRING_CODE,
        YOUTUBE_MANAGER_DATABASE_PATH: path.parse(process.cwd()).root,
      },
    }),
    (error) => {
      assert.ok(error instanceof YoutubeManagerInitializationError)
      assert.equal(error.code, "YOUTUBE_MANAGER_DATABASE_OPEN_FAILED")
      assert.equal(error.stage, "database-open")
      assert.ok(error.cause instanceof Error)
      assert.match(error.reason, /filesystem root/i)
      return true
    },
  )
})
