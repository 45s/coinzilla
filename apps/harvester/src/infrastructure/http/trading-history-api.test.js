import assert from "node:assert/strict"
import test from "node:test"
import { EventBus } from "@coinzilla/event-bus"
import { startTradingHistoryApi } from "./start-trading-history-api.js"

async function loadApi() {
  return import("./trading-history-api.js").catch(() => null)
}

function createMetadataQueries() {
  return {
    getSummary: () => ({
      ok: true,
      data: {
        orders: 3,
        fills: 2,
        commissions: 1,
      },
    }),
  }
}

function createOrderQueries({ calls, emptyPage } = {}) {
  return {
    listOrders: (input) => {
      calls.push({
        operation: "listOrders",
        input,
      })
      return {
        ok: true,
        data: emptyPage,
      }
    },
    getOrder: ({ id }) => {
      calls.push({
        operation: "getOrder",
        id,
      })
      return {
        ok: true,
        data: null,
      }
    },
  }
}

function createFillQueries({ calls, emptyPage } = {}) {
  return {
    listFills: (input) => {
      calls.push({
        operation: "listFills",
        input,
      })
      return {
        ok: true,
        data: emptyPage,
      }
    },
    getFill: ({ id }) => {
      calls.push({
        operation: "getFill",
        id,
      })
      return {
        ok: true,
        data: {
          id,
          commissions: [{
            amount: "0.00025000",
            assetCode: "BNB",
            quoteValueAmount: null,
          }],
        },
      }
    },
  }
}

function createCommissionQueries({ calls, emptyPage } = {}) {
  return {
    listCommissions: (input) => {
      calls.push({
        operation: "listCommissions",
        input,
      })
      return {
        ok: true,
        data: emptyPage,
      }
    },
  }
}

function createQueries(overrides = {}) {
  const calls = []
  const emptyPage = {
    items: [],
    pagination: {
      limit: 50,
      offset: 0,
      total: 0,
      hasMore: false,
    },
  }
  const queries = {
    ...createMetadataQueries(),
    ...createOrderQueries({
      calls,
      emptyPage,
    }),
    ...createFillQueries({
      calls,
      emptyPage,
    }),
    ...createCommissionQueries({
      calls,
      emptyPage,
    }),
    ...overrides,
  }
  return {
    queries,
    calls,
  }
}

async function startApi({ t, queries, exchangeAccounts = [], ledger, logger = { error() {} } } = {}) {
  const module = await loadApi()
  assert.ok(module, "Harvester must provide a versioned trading-history HTTP adapter.")
  const api = await module.startTradingHistoryApiServer({
    queries,
    environment: "testnet",
    port: 0,
    exchangeAccounts,
    ledger,
    logger,
  })
  t.after(async () => {
    await api.close()
  })
  return {
    module,
    api,
    baseUrl: `http://127.0.0.1:${api.address.port}`,
  }
}


function createLedgerApiDouble({ calls } = {}) {
  return {
    available: true,
    getSnapshot: async () => {
      calls.push("snapshot")
      return {
        marketSummaries: [{
          symbol: "DOGEUSDT",
          realizedProfitLoss: "5",
        }],
        positions: [{
          symbol: "DOGEUSDT",
          remainingQuantity: "1",
        }],
        executions: [{
          tradeId: "trade-1",
        }],
        syncStatuses: [],
      }
    },
    startSynchronization: async () => {
      calls.push("sync")
      return [{
        status: "running",
        runId: "ledger-run-1",
      }]
    },
    getSynchronizationStatuses: async () => {
      calls.push("status")
      return [{
        status: "running",
        runId: "ledger-run-1",
      }]
    },
    getStorageStatus: async () => {
      calls.push("storage-status")
      return {
        state: "connected",
        configured: true,
        databaseName: "coinzilla_ledger",
        checkedAt: "2026-11-30T10:00:00.000Z",
        latencyMs: 12,
        collections: {
          executions: true,
          orders: false,
          syncCursors: false,
          syncStatuses: true,
        },
        errorCode: null,
      }
    },
  }
}

test("serves Ledger summaries, synchronization status, and an operator-triggered sync command", async (t) => {
  const calls = []
  const ledger = createLedgerApiDouble({ calls })
  const { queries } = createQueries()
  const { baseUrl } = await startApi({
    t,
    queries,
    ledger,
  })

  const snapshot = await fetch(`${baseUrl}/api/v1/trading/ledger`)
  assert.equal(snapshot.status, 200, "The Ledger page must read authoritative Harvester projections.")
  assert.equal((await snapshot.json()).data.marketSummaries[0].realizedProfitLoss, "5")

  const started = await fetch(`${baseUrl}/api/v1/trading/ledger/sync`, {
    method: "POST",
  })
  assert.equal(started.status, 202, "An operator-triggered Ledger sync must be accepted asynchronously.")
  assert.equal((await started.json()).data[0].status, "running")

  const status = await fetch(`${baseUrl}/api/v1/trading/ledger/sync-status`)
  assert.equal(status.status, 200, "The Dashboard must be able to poll the latest synchronization status.")
  assert.equal((await status.json()).data[0].runId, "ledger-run-1")

  const storageStatus = await fetch(`${baseUrl}/api/v1/trading/ledger/storage-status`)
  assert.equal(storageStatus.status, 200, "The Dashboard must be able to inspect MongoDB health independently of history sync.")
  assert.equal((await storageStatus.json()).data.state, "connected")
  assert.deepEqual(calls, ["snapshot", "sync", "status", "storage-status"], "Each Ledger route must delegate to its application service.")
})

test("returns an explicit unavailable response when MongoDB Ledger persistence is disconnected", async (t) => {
  const { queries } = createQueries()
  const { baseUrl } = await startApi({
    t,
    queries,
    ledger: {
      available: false,
      code: "LEDGER_MONGODB_UNAVAILABLE",
    },
  })

  const response = await fetch(`${baseUrl}/api/v1/trading/ledger`)
  assert.equal(response.status, 503, "Unavailable Ledger data must not be represented as an empty successful response.")
  assert.equal((await response.json()).error.code, "LEDGER_MONGODB_UNAVAILABLE")

  const storageStatus = await fetch(`${baseUrl}/api/v1/trading/ledger/storage-status`)
  assert.equal(storageStatus.status, 200, "MongoDB health must remain inspectable when the Ledger repository is unavailable.")
  assert.equal((await storageStatus.json()).data.state, "unavailable", "The API must distinguish a failed configured connection from a missing URI.")
})

test("serves local metadata without bearer authentication", async (t) => {
  const { queries } = createQueries()
  const { baseUrl } = await startApi({
    t,
    queries,
  })

  const response = await fetch(`${baseUrl}/api/v1/trading/metadata`, {
    headers: { Origin: "http://127.0.0.1:4200" },
  })
  assert.equal(response.status, 200, "Local API metadata must be available without a bearer token.")
  assert.equal(response.headers.get("access-control-allow-origin"), "http://127.0.0.1:4200", "The local API must allow only the Dashboard browser origin.")
  const untrustedOrigin = await fetch(`${baseUrl}/api/v1/trading/metadata`, {
    headers: { Origin: "https://attacker.example" },
  })
  assert.equal(untrustedOrigin.headers.get("access-control-allow-origin"), null, "Untrusted websites must not read local trading history.")

  assert.deepEqual((await response.json()).data, {
    environment: "testnet",
    records: {
      orders: 3,
      fills: 2,
      commissions: 1,
    },
  }, "Metadata must identify the selected database environment and actual persisted record counts.")
});

test("routes order list filters and bounded pagination to the application query facade", async (t) => {
  const { queries, calls } = createQueries()
  const { baseUrl } = await startApi({
    t,
    queries,
  })
  const response = await fetch(
    `${baseUrl}/api/v1/trading/orders?symbol=BTCUSDT&side=BUY&status=FILLED&limit=25&offset=50`,
  )

  assert.equal(response.status, 200, "A valid order-list request must return its application result.")
  assert.deepEqual(calls[0], {
    operation: "listOrders",
    input: {
      filters: {
        symbol: "BTCUSDT",
        side: "BUY",
        status: "FILLED",
      },
      pagination: {
        limit: 25,
        offset: 50,
      },
    },
  }, "The HTTP adapter must translate query parameters into the transport-independent application query shape.")
});

test("decodes record identifiers, returns fill commissions, and reports missing records", async (t) => {
  const { queries, calls } = createQueries()
  const { baseUrl } = await startApi({
    t,
    queries,
  })

  const fillResponse = await fetch(`${baseUrl}/api/v1/trading/fills/fill%2F001`)
  assert.equal(fillResponse.status, 200, "A fill detail request must return its persisted commission facts.")
  const fillPayload = await fillResponse.json()
  assert.equal(fillPayload.data.id, "fill/001")
  assert.equal(fillPayload.data.commissions[0].amount, "0.00025000")
  assert.deepEqual(calls[0], {
    operation: "getFill",
    id: "fill/001",
  }, "The adapter must decode the record identifier before calling the application query.")

  const missingOrder = await fetch(`${baseUrl}/api/v1/trading/orders/missing-order`)
  assert.equal(missingOrder.status, 404, "A missing persisted record must use the not-found HTTP status.")
  assert.equal((await missingOrder.json()).error.code, "HARVESTER_TRADING_HISTORY_RECORD_NOT_FOUND")
});

test("rejects unsupported query parameters, methods, and unimplemented resources", async (t) => {
  const { queries } = createQueries()
  const { baseUrl } = await startApi({
    t,
    queries,
  })
  const invalidFilter = await fetch(`${baseUrl}/api/v1/trading/orders?rawSql=DROP`)
  assert.equal(invalidFilter.status, 400, "Unsupported query parameters must be rejected before application access.")
  assert.equal((await invalidFilter.json()).error.code, "HARVESTER_TRADING_HISTORY_QUERY_INVALID")

  const unsupportedMethod = await fetch(`${baseUrl}/api/v1/trading/orders`, {
    method: "POST",
  })
  assert.equal(unsupportedMethod.status, 405, "The trading-history API must reject unsupported HTTP methods.")

  const unimplementedResource = await fetch(`${baseUrl}/api/v1/trading/sessions`)
  assert.equal(unimplementedResource.status, 404, "The API must not invent a sessions resource.")
});

test("supports browser preflight and validates server configuration", async (t) => {
  const { queries } = createQueries()
  const { baseUrl, module } = await startApi({
    t,
    queries,
  })
  const preflight = await fetch(`${baseUrl}/api/v1/trading/orders`, {
    method: "OPTIONS",
    headers: {
      Origin: "http://127.0.0.1:4200",
      "Access-Control-Request-Headers": "content-type",
    },
  })
  assert.equal(preflight.status, 204, "Browser preflight must complete without requiring a token.")
  assert.match(preflight.headers.get("access-control-allow-headers"), /content-type/i)

  await assert.rejects(
    () => module.startTradingHistoryApiServer({
      queries,
      environment: "testnet",
      host: "0.0.0.0",
      port: 0,
    }),
    /127\.0\.0\.1/,
    "The unauthenticated local API must reject non-loopback binding.",
  )

  await assert.rejects(
    () => module.startTradingHistoryApiServer({
      queries,
      environment: "sandbox",
      port: 0,
    }),
    /environment/,
    "The API must reject invalid environment configuration.",
  )
});

test("serves only active Harvester provider accounts through the read-only exchange API", async (t) => {
  const { queries } = createQueries()
  const exchangeAccounts = [{
    providerInstanceId: "binance-live",
    providerType: "binance",
    accountId: "primary",
    environment: "live",
    connected: true,
    readAccountSnapshot: async () => ({
      ok: true,
      data: {
        sourceTime: 123,
        balances: [{
          value: {
            asset: { code: "USDT" },
            free: { amount: "12.5" },
            locked: { amount: "0" },
            total: { amount: "12.5" },
          },
        }],
      },
    }),
    readOpenOrders: async () => ({
      ok: true,
      data: [{
        value: {
          symbol: "BTCUSDT",
          side: "BUY",
        },
      }],
    }),
  }]
  const { baseUrl } = await startApi({
    t,
    queries,
    exchangeAccounts,
  })

  const list = await fetch(`${baseUrl}/api/v1/exchanges/accounts`)
  assert.equal(list.status, 200)
  assert.deepEqual((await list.json()).data, [{
    providerInstanceId: "binance-live",
    providerType: "binance",
    accountId: "primary",
    environment: "live",
    connected: true,
  }])

  const detail = await fetch(`${baseUrl}/api/v1/exchanges/accounts/binance-live`)
  assert.equal(detail.status, 200)
  const payload = await detail.json()
  assert.equal(payload.data.accountSnapshot.sourceTime, 123)
  assert.equal(payload.data.accountSnapshot.balances[0].total.amount, "12.5")
  assert.deepEqual(payload.data.openOrders, [{
    symbol: "BTCUSDT",
    side: "BUY",
  }])

  const missing = await fetch(`${baseUrl}/api/v1/exchanges/accounts/bitunix-live`)
  assert.equal(missing.status, 404)
})

test("serves the localhost IPv6 loopback alias without dropping the IPv4 API listener", async (t) => {
  const { queries } = createQueries()
  const { baseUrl, api } = await startApi({
    t,
    queries,
  })
  const port = api.address.port
  const localhostResponse = await fetch(
    `http://[::1]:${port}/api/v1/youtube-manager/health/live`,
    {
      headers: {
        Origin: "http://localhost:4200",
        Host: `localhost:${port}`,
        "sec-fetch-site": "same-site",
      },
    },
  )

  assert.equal(localhostResponse.status, 503,
    "The localhost IPv6 listener must route YouTube requests to the optional feature boundary instead of refusing the connection.")
  assert.equal((await localhostResponse.json()).error.code, "HARVESTER_YOUTUBE_MANAGER_UNAVAILABLE",
    "The localhost IPv6 listener must reach the existing Harvester API even when the optional YouTube feature is not initialized.")

  const ipv4Response = await fetch(`${baseUrl}/api/v1/trading/metadata`)
  assert.equal(ipv4Response.status, 200,
    "Adding the localhost IPv6 listener must preserve the existing IPv4 API listener.")
})

test("allows the Dashboard HTTP API from a dynamically selected localhost port", async (t) => {
  const { queries } = createQueries()
  const { baseUrl } = await startApi({
    t,
    queries,
  })
  for (const origin of ["http://127.0.0.1:4300", "http://localhost:4317"]) {
    const response = await fetch(`${baseUrl}/api/v1/trading/metadata`, {
      headers: { Origin: origin },
    })
    assert.equal(response.status, 200, `The local API must serve a Dashboard on ${origin}.`)
    assert.equal(
      response.headers.get("access-control-allow-origin"),
      origin,
      `The API must grant CORS only to the exact local Dashboard origin ${origin}.`,
    )
    await response.text()
  }
})

test("serves runtime operator status while persisted history reports database unavailability", async (t) => {
  const eventBus = new EventBus()
  const service = await startTradingHistoryApi({
    eventBus,
    operator: {
      async getStatus() {
        return {
          ok: true,
          data: {
            runtimeState: "RUNNING",
          },
        }
      },
    },
    env: {
      TRADING_MODE: "testnet",
      HARVESTER_API_PORT: "0",
    },
    logger: {
      info() {},
    },
  })
  t.after(async () => {
    await service.close()
    await eventBus.close()
  })
  const baseUrl = `http://127.0.0.1:${service.address.port}`

  const runtimeStatus = await fetch(`${baseUrl}/api/v1/trading/operator/status`)
  assert.equal(runtimeStatus.status, 200,
    "The local runtime status endpoint must work without relational trading-history persistence.")
  assert.equal((await runtimeStatus.json()).data.runtimeState, "RUNNING",
    "The Dashboard must receive the actual Harvester runtime status.")

  const historyMetadata = await fetch(`${baseUrl}/api/v1/trading/metadata`)
  assert.equal(historyMetadata.status, 503,
    "Persisted-history metadata must report service unavailable rather than an empty successful result.")
  const historyFailure = await historyMetadata.json()
  assert.equal(historyFailure.error.code, "HARVESTER_TRADING_HISTORY_PERSISTENCE_UNAVAILABLE",
    "The history response must identify the missing relational persistence explicitly.")
})

function assertSafeProviderFailureDiagnostic(entry) {
  assert.equal(entry.component, "trading-history-api", "The diagnostic must identify the API component.")
  assert.equal(entry.operation, "snapshot", "The diagnostic must identify the Ledger operation.")
  assert.equal(entry.route, "/api/v1/trading/ledger", "The diagnostic must identify the exact API route.")
  assert.equal(entry.providerOperation, "readMany", "The diagnostic must preserve the safe database provider operation.")
  assert.equal(entry.providerCollection, "ledger_executions", "The diagnostic must preserve the safe database collection.")
  assert.deepEqual(entry.providerCauseChain, [
    {
      name: "Error",
      code: "DB_PROVIDER_OPERATION_FAILED",
      safeMessage: "database provider operation failed",
    },
    {
      name: "MongoCommandError",
      code: 13,
      codeName: "Unauthorized",
      safeMessage: "database authorization failed",
    },
  ], "The diagnostic must preserve safe nested provider error codes without exposing raw messages.")
  assert.equal(JSON.stringify(entry).includes("private"), false,
    "Connection strings and arbitrary provider error messages must never leak into logs.")
}

async function getLedgerResponse(baseUrl) {
  const response = await fetch(`${baseUrl}/api/v1/trading/ledger`)
  const body = await response.json()
  return {
    response,
    body,
  }
}

test("logs the failing Ledger API route and safe database provider context", async (t) => {
  const logEntries = []
  const recoveryEntries = []
  let failing = true
  const { queries } = createQueries()
  const providerFailure = Object.assign(new Error("private MongoDB URI must not be logged"), {
    code: "DB_PROVIDER_OPERATION_FAILED",
    context: {
      operation: "readMany",
      collection: "ledger_executions",
      connectionString: "mongodb://private-secret",
    },
    cause: Object.assign(new Error("private server error"), {
      name: "MongoCommandError",
      code: 13,
      codeName: "Unauthorized",
    }),
  })
  const { baseUrl } = await startApi({
    t,
    queries,
    ledger: {
      available: true,
      getSnapshot: async () => {
        if (failing) {
          throw providerFailure
        }
        return {
          marketSummaries: [],
          positions: [],
          executions: [],
          syncStatuses: [],
        }
      },
    },
    logger: {
      error: (entry) => logEntries.push(entry),
      info: (entry) => recoveryEntries.push(entry),
    },
  })

  const { response } = await getLedgerResponse(baseUrl)
  assert.equal(response.status, 500, "A failed Ledger read must remain an explicit API failure.")
  assert.equal(logEntries.length, 1, "The failed request must emit one actionable server-side diagnostic.")
  assertSafeProviderFailureDiagnostic(logEntries[0])

  const { response: repeatedResponse } = await getLedgerResponse(baseUrl)
  assert.equal(repeatedResponse.status, 500, "Every repeated failed read must still return the underlying API failure.")
  assert.equal(logEntries.length, 1, "Identical repeated API failures must be rate-limited without hiding the failed response.")

  failing = false
  const { response: recoveredResponse } = await getLedgerResponse(baseUrl)
  assert.equal(recoveredResponse.status, 200, "A recovered provider must restore successful Ledger reads.")
  assert.equal(recoveryEntries[0].message, "Trading-history API request recovered",
    "The first successful request after a failure must emit an explicit recovery signal.")
  assert.equal(recoveryEntries[0].route, "/api/v1/trading/ledger",
    "The recovery signal must be scoped to the route that previously failed.")
})
