import assert from "node:assert/strict"
import test from "node:test"
import { startTradingHistoryApiServer } from "./trading-history-api.js"

function createQueries() {
  return Object.freeze({
    getSummary: async () => ({
      ok: true,
      data: {},
    }),
    listOrders: async () => ({
      ok: true,
      data: [],
    }),
    getOrder: async () => ({
      ok: true,
      data: null,
    }),
    listFills: async () => ({
      ok: true,
      data: [],
    }),
    getFill: async () => ({
      ok: true,
      data: null,
    }),
    listCommissions: async () => ({
      ok: true,
      data: [],
    }),
  })
}

test("serves YouTube routes through the existing Harvester API listener", async () => {
  let receivedServer
  const api = await startTradingHistoryApiServer({
    queries: createQueries(),
    environment: "testnet",
    port: 0,
    youtubeManagerRequestHandler: async ({ request, response, server }) => {
      receivedServer = server
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({
        path: request.url,
        sameListener: server.listening,
      }))
    },
  })
  try {
    const response = await fetch(`http://127.0.0.1:${api.address.port}/api/v1/youtube-manager/session`)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      path: "/api/v1/youtube-manager/session",
      sameListener: true,
    })
    assert.ok(receivedServer, "The feature handler must receive the existing Harvester HTTP server.")
    assert.equal(receivedServer.address().port, api.address.port)
  } finally {
    await api.close()
  }
})

test("returns an explicit unavailable response when optional YouTube initialization failed", async () => {
  const api = await startTradingHistoryApiServer({
    queries: createQueries(),
    environment: "testnet",
    port: 0,
  })
  try {
    const response = await fetch(`http://127.0.0.1:${api.address.port}/api/v1/youtube-manager/session`)
    assert.equal(response.status, 503)
    const body = await response.json()
    assert.equal(body.ok, false)
    assert.equal(body.error.code, "HARVESTER_YOUTUBE_MANAGER_UNAVAILABLE")
  } finally {
    await api.close()
  }
})


test("composes the real YouTube feature on the shared Harvester database and listener", async () => {
  const { createSqliteDatabase } = await import("@coinzilla/db")
  const { HARVESTER_RELATIONAL_MIGRATIONS } = await import("../../persistence/infrastructure/relational-migrations.js")
  const { createYoutubeManagerFeature } = await import("../../youtube-manager/create-youtube-manager-feature.js")
  const database = createSqliteDatabase({ filename: ":memory:" })
  await database.connect()
  await database.migrate(HARVESTER_RELATIONAL_MIGRATIONS)
  const pairingCode = "test-only-pairing-code-32-characters"
  const feature = await createYoutubeManagerFeature({
    database,
    env: {
      YOUTUBE_MANAGER_PAIRING_CODE: pairingCode,
    },
  })
  const api = await startTradingHistoryApiServer({
    queries: createQueries(),
    environment: "testnet",
    port: 0,
    youtubeManagerRequestHandler: feature.requestHandler,
  })
  try {
    const port = api.address.port
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/health/ready`)
    assert.equal(response.status, 200,
      "The existing IPv4 loopback listener must continue to serve the initialized YouTube feature.")

    const pairingResponse = await fetch(`http://[::1]:${port}/api/v1/youtube-manager/pairing`, {
      method: "POST",
      headers: {
        Origin: "http://localhost:4200",
        Host: `localhost:${port}`,
        "sec-fetch-site": "same-site",
        "content-type": "application/json",
      },
      body: JSON.stringify({ pairingCode }),
    })
    assert.equal(pairingResponse.status, 200,
      "A Dashboard opened at localhost must pair through the IPv6 loopback listener without violating the same-site Host/Origin checks.")
    assert.equal((await pairingResponse.json()).authenticated, true,
      "The localhost pairing request must establish the local YouTube Manager session.")
    const setCookie = pairingResponse.headers.getSetCookie().join(", ")
    const sessionCookie = setCookie.match(/youtube_manager_session=[^;,]+/)?.[0]
    const csrfCookie = setCookie.match(/youtube_manager_csrf=[^;,]+/)?.[0]
    assert.ok(sessionCookie,
      "The IPv6 localhost pairing response must issue the strict HttpOnly session cookie.")
    assert.ok(csrfCookie,
      "The IPv6 localhost pairing response must issue the strict CSRF cookie.")
    assert.match(setCookie, /SameSite=Strict/,
      "The localhost session cookies must retain the existing strict same-site security policy.")

    const sessionResponse = await fetch(`http://[::1]:${port}/api/v1/youtube-manager/session`, {
      headers: {
        Origin: "http://localhost:4200",
        Host: `localhost:${port}`,
        Cookie: `${sessionCookie}; ${csrfCookie}`,
      },
    })
    assert.equal(sessionResponse.status, 200,
      "A session created through the localhost alias must be readable through the same alias.")
    assert.equal((await sessionResponse.json()).authenticated, true,
      "The strict session cookie issued by localhost pairing must authenticate the session endpoint.")

    assert.deepEqual(
      database.prepare("SELECT version FROM schema_migrations ORDER BY version").all().map(({ version }) => version),
      [1, 2, 3, 4, 5, 6],
    )
    assert.deepEqual(
      database.prepare("SELECT version FROM youtube_manager_schema_migrations ORDER BY version").all().map(({ version }) => version),
      [1],
    )
  } finally {
    await api.close()
    await feature.close()
    await database.close()
  }
})
