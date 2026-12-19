import assert from "node:assert/strict"
import { createServer } from "node:http"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { createYoutubeManagerFeature } from "./create-youtube-manager-feature.js"
import { createYoutubeManagerTestDatabase } from "../../test-support/youtube-manager-test-database.js"

const DASHBOARD_ORIGIN = "http://127.0.0.1:4200"
const PAIRING_CODE = "feature-test-pairing-code-with-more-than-32-characters"

function createFeatureEnvironment({ backupDirectory } = {}) {
  const credentialKey = Buffer.alloc(32, 7).toString("base64url")
  return {
    HARVESTER_API_PORT: "4201",
    YOUTUBE_MANAGER_PAIRING_CODE: PAIRING_CODE,
    YOUTUBE_MANAGER_CREDENTIAL_KEYS: JSON.stringify({ v1: credentialKey }),
    YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION: "v1",
    YOUTUBE_MANAGER_GOOGLE_CLIENT_ID: "test-client-id",
    YOUTUBE_MANAGER_GOOGLE_CLIENT_SECRET: "test-client-secret",
    YOUTUBE_MANAGER_GOOGLE_REDIRECT_URI: "http://127.0.0.1:4201/api/v1/youtube-manager/oauth/callback",
    YOUTUBE_MANAGER_BACKUP_DIRECTORY: backupDirectory,
    YOUTUBE_MANAGER_BACKUP_INTERVAL_HOURS: "24",
    YOUTUBE_MANAGER_BACKUP_RETENTION: "1",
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

test("composes paired OAuth and owner-scoped YouTube services on the Harvester database", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-youtube-feature-"))
  const database = await createYoutubeManagerTestDatabase({
    filename: path.join(directory, "harvester.sqlite"),
  })
  const feature = {
    current: null,
  }
  t.after(async () => {
    await feature.current?.close()
    await database.close()
    await rm(directory, {
      recursive: true,
      force: true,
    })
  })
  feature.current = await createYoutubeManagerFeature({
    database,
    env: createFeatureEnvironment({
      backupDirectory: path.join(directory, "backups"),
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
