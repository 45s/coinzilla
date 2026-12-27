import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { EventBus } from "@coinzilla/event-bus"
import { startHarvesterLocalApi } from "../../bootstrap/start-harvester-local-api.js"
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

test("serves the Harvester API and shared WebSocket adapter on IPv6 loopback", async () => {
  const eventBus = new EventBus()
  const api = await startTradingHistoryApiServer({
    queries: createQueries(),
    environment: "testnet",
    eventBus,
    port: 0,
  })
  try {
    assert.ok(api.addresses.some((address) => address.address === "::1"),
      "The same API port must be available on IPv6 loopback.")
    const response = await fetch(
      `http://[::1]:${api.address.port}/api/v1/youtube-manager/health/ready`,
      { headers: { origin: "http://localhost:4200" } },
    )
    assert.equal(response.status, 503)
    assert.equal(response.headers.get("access-control-allow-origin"), "http://localhost:4200")
    assert.equal((await response.json()).error.code, "HARVESTER_YOUTUBE_MANAGER_UNAVAILABLE")
  } finally {
    await api.close()
    await eventBus.close()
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

test("composes a specific missing-pairing reason outside the Trading History bootstrap", async () => {
  const eventBus = new EventBus()
  let serverInput
  const api = await startHarvesterLocalApi({
    startApi: async ({ startServer, ...input }) => {
      serverInput = await startServer({ ...input, queries: createQueries(), environment: "testnet" })
      return { address: serverInput.address, close: () => serverInput.close() }
    },
    startServer: async () => ({ address: { address: "127.0.0.1", port: 4201 }, close: async () => {} }),
    database: null,
    eventBus,
    env: {
      TRADING_MODE: "testnet",
      NODE_ENV: "test",
    },
    logger: {
      info() {},
      warn() {},
    },
    startServer: async (input) => {
      serverInput = input
      return {
        address: {
          address: "127.0.0.1",
          port: 4201,
        },
        close: async () => {},
      }
    },
  })
  try {
    assert.equal(serverInput.youtubeManagerRequestHandler, undefined)
    assert.deepEqual(serverInput.youtubeManagerAvailability, {
      state: "unavailable",
      dashboardOrigins: ["http://127.0.0.1:4200", "http://localhost:4200", "http://[::1]:4200"],
      error: {
        code: "YOUTUBE_MANAGER_PAIRING_CODE_NOT_CONFIGURED",
        message: "YouTube Manager pairing is not configured.",
        reason: "Set YOUTUBE_MANAGER_PAIRING_CODE to a deployment-managed secret containing 32–512 characters.",
      },
    })
  } finally {
    await api.close()
    await eventBus.close()
  }
})

test("returns the feature-owned initialization code and safe reason when YouTube is unavailable", async () => {
  const api = await startTradingHistoryApiServer({
    queries: createQueries(),
    environment: "testnet",
    port: 0,
    youtubeManagerAvailability: {
      state: "unavailable",
      error: {
        code: "YOUTUBE_MANAGER_DATABASE_OPEN_FAILED",
        message: "YouTube Manager could not open its dedicated SQLite database.",
        reason: "SQLITE_CANTOPEN: unable to open database file",
      },
    },
  })
  try {
    const response = await fetch(`http://127.0.0.1:${api.address.port}/api/v1/youtube-manager/health/ready`, {
      headers: { origin: "http://127.0.0.1:4200" },
    })
    assert.equal(response.headers.get("access-control-allow-origin"), "http://127.0.0.1:4200",
      "Unavailable diagnostics must remain readable by the configured local Dashboard.")
    assert.equal(response.headers.get("access-control-allow-credentials"), "true")
    assert.equal(response.status, 503,
      "An unavailable optional feature must remain unavailable without failing the shared Harvester listener.")
    assert.deepEqual(await response.json(), {
      ok: false,
      error: {
        code: "YOUTUBE_MANAGER_DATABASE_OPEN_FAILED",
        message: "YouTube Manager could not open its dedicated SQLite database.",
        reason: "SQLITE_CANTOPEN: unable to open database file",
      },
    }, "The local API must return the YouTube-owned stable code and actionable safe reason.")
  } finally {
    await api.close()
  }
})

test("returns unavailable diagnostics with custom Dashboard-origin CORS", async () => {
  const api = await startTradingHistoryApiServer({
    queries: createQueries(),
    environment: "testnet",
    port: 0,
    youtubeManagerAvailability: {
      state: "unavailable",
      dashboardOrigins: ["http://localhost:4300"],
      error: {
        code: "YOUTUBE_MANAGER_DATABASE_OPEN_FAILED",
        message: "YouTube Manager could not open its database.",
        reason: "SQLITE_CANTOPEN: unable to open [redacted path]",
      },
    },
  })
  try {
    const response = await fetch(
      `http://127.0.0.1:${api.address.port}/api/v1/youtube-manager/health/ready`,
      { headers: { origin: "http://localhost:4300" } },
    )
    assert.equal(response.status, 503)
    assert.equal(response.headers.get("access-control-allow-origin"), "http://localhost:4300")
    assert.equal((await response.json()).error.reason, "SQLITE_CANTOPEN: unable to open [redacted path]")
  } finally {
    await api.close()
  }
})

test("answers local Dashboard preflight requests while YouTube initialization is unavailable", async () => {
  const api = await startTradingHistoryApiServer({
    queries: createQueries(),
    environment: "testnet",
    port: 0,
  })
  try {
    const response = await fetch(`http://127.0.0.1:${api.address.port}/api/v1/youtube-manager/pairing`, {
      method: "OPTIONS",
      headers: {
        origin: "http://127.0.0.1:4200",
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    })
    assert.equal(response.status, 204)
    assert.equal(response.headers.get("access-control-allow-origin"), "http://127.0.0.1:4200")
    assert.equal(response.headers.get("access-control-allow-methods"), "GET, POST, PATCH, DELETE, OPTIONS")
  } finally {
    await api.close()
  }
})

test("starts YouTube Manager through process-level composition without trading-history persistence", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-youtube-api-"))
  const eventBus = new EventBus()
  const pairingCode = "test-only-pairing-code-32-characters"
  const api = await startHarvesterLocalApi({
    database: null,
    eventBus,
    env: {
      TRADING_MODE: "testnet",
      NODE_ENV: "test",
      HARVESTER_API_PORT: "4201",
      YOUTUBE_MANAGER_DATABASE_PATH: path.join(directory, "youtube-manager.sqlite"),
      YOUTUBE_MANAGER_PAIRING_CODE: pairingCode,
    },
    logger: {
      info() {},
      warn() {},
    },
    startServer: (input) => startTradingHistoryApiServer({
      ...input,
      port: 0,
    }),
  })
  try {
    const response = await fetch(`http://127.0.0.1:${api.address.port}/api/v1/youtube-manager/health/ready`)
    assert.equal(response.status, 200,
      "YouTube readiness must depend on its own connected SQLite database, not trading-history persistence.")
    const pairingResponse = await fetch(`http://127.0.0.1:${api.address.port}/api/v1/youtube-manager/pairing`, {
      method: "POST",
      headers: {
        Origin: "http://127.0.0.1:4200",
        "sec-fetch-site": "same-site",
        "sec-fetch-mode": "cors",
        "content-type": "application/json",
      },
      body: JSON.stringify({ pairingCode }),
    })
    assert.equal(pairingResponse.status, 200,
      "Harvester must pair the local Dashboard while its trading-history database is absent.")
  } finally {
    await api.close()
    await eventBus.close()
    await rm(directory, {
      recursive: true,
      force: true,
    })
  }
})
