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
  const feature = await createYoutubeManagerFeature({
    database,
    env: {},
  })
  const api = await startTradingHistoryApiServer({
    queries: createQueries(),
    environment: "testnet",
    port: 0,
    youtubeManagerRequestHandler: feature.requestHandler,
  })
  try {
    const response = await fetch(`http://127.0.0.1:${api.address.port}/api/v1/youtube-manager/health/ready`)
    assert.equal(response.status, 200)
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
