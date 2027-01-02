import assert from "node:assert/strict"
import { Readable } from "node:stream"
import test from "node:test"
import { handleTradingConsoleRequest } from "./trading-console-api.js"

const route = "/api/v1/trading/console/bitunix/futures"

function createRequest({ method = "GET", body, origin = "http://127.0.0.1:4200", url } = {}) {
  const request = Readable.from(
    body === undefined ? [] : [Buffer.from(JSON.stringify(body))],
  )
  request.method = method
  request.url = url
  request.headers = { origin }
  return request
}


function createRawRequest({ method = "POST", body = Buffer.alloc(0), origin = "http://127.0.0.1:4200", url } = {}) {
  const request = Readable.from(body.length === 0 ? [] : [body])
  request.method = method
  request.url = url
  request.headers = { origin }
  return request
}

function createResponse() {
  return {
    destroyed: false,
    writableEnded: false,
    status: undefined,
    headers: undefined,
    body: undefined,
    writeHead(...args) {
      const [status, headers] = args
      this.status = status
      this.headers = headers
    },
    end(body) {
      this.body = typeof body === "string" ? JSON.parse(body) : body
      this.writableEnded = true
    },
  }
}

function createConsole({
  placeOrder = async () => ({
    ok: true,
    data: {
      orderId: "test-1",
    },
  }),
  getWorkspace = async () => ({
    ok: true,
    data: {
      provider: "bitunix",
      marketType: "futures",
    },
  }),
  reconcile = async () => ({
    ok: true,
    data: {
      reconciled: true,
    },
  }),
  mergeOrders,
  previewMergeOrders,
} = {}) {
  return {
    available: true,
    getWorkspace,
    reconcile,
    placeOrder,
    ...(typeof mergeOrders === "function" ? { mergeOrders } : {}),
    ...(typeof previewMergeOrders === "function" ? { previewMergeOrders } : {}),
  }
}

function createConsoleRegistry(options) {
  return {
    "bitunix:futures": createConsole(options),
  }
}

test("workspace delegates to the selected broker and market adapter", async () => {
  const response = createResponse()
  const handled = await handleTradingConsoleRequest({
    request: createRequest(),
    response,
    pathname: `${route}/workspace`,
    tradingConsoles: createConsoleRegistry(),
  })
  assert.equal(handled, true)
  assert.equal(response.status, 200)
  assert.equal(response.body.data.provider, "bitunix")
})

test("workspace reports unavailable configuration without exposing provider credentials", async () => {
  const response = createResponse()
  await handleTradingConsoleRequest({
    request: createRequest(),
    response,
    pathname: `${route}/workspace`,
    tradingConsoles: {
      "bitunix:futures": {
        available: false,
        getStatus: () => ({ reason: "console disabled" }),
      },
    },
  })
  assert.equal(response.status, 503)
  assert.match(response.body.error.message, /console disabled/)
})

test("unknown broker and market selections fail closed", async () => {
  const response = createResponse()
  await handleTradingConsoleRequest({
    request: createRequest(),
    response,
    pathname: "/api/v1/trading/console/binance/spot/workspace",
    tradingConsoles: createConsoleRegistry(),
  })
  assert.equal(response.status, 503)
  assert.match(response.body.error.message, /binance spot/)
})

test("trading console rejects non-local browser origins", async () => {
  const response = createResponse()
  await handleTradingConsoleRequest({
    request: createRequest({ origin: "https://example.com" }),
    response,
    pathname: `${route}/workspace`,
    tradingConsoles: createConsoleRegistry(),
  })
  assert.equal(response.status, 403)
})

test("OPTIONS preflight is answered for the local Dashboard origin", async () => {
  const response = createResponse()
  await handleTradingConsoleRequest({
    request: createRequest({ method: "OPTIONS" }),
    response,
    pathname: `${route}/orders`,
    tradingConsoles: createConsoleRegistry(),
  })
  assert.equal(response.status, 204)
})

test("reconcile endpoint delegates to the selected console", async () => {
  let reconciliations = 0
  const response = createResponse()
  const tradingConsole = {
    ...createConsole(),
    reconcile: async () => {
      reconciliations += 1
      return {
        ok: true,
        data: { reconciled: true },
      }
    },
  }
  await handleTradingConsoleRequest({
    request: createRequest({
      method: "POST",
      body: {},
    }),
    response,
    pathname: `${route}/reconcile`,
    tradingConsoles: {
      "bitunix:futures": tradingConsole,
    },
  })
  assert.equal(response.status, 200)
  assert.equal(reconciliations, 1)
})

test("order submission requires explicit operator confirmation", async () => {
  let submitted = false
  const response = createResponse()
  await handleTradingConsoleRequest({
    request: createRequest({
      method: "POST",
      body: {
        symbol: "BTCUSDT",
        confirmation: "not confirmed",
      },
    }),
    response,
    pathname: `${route}/orders`,
    tradingConsoles: createConsoleRegistry({
      placeOrder: async () => {
        submitted = true
        return { ok: true }
      },
    }),
  })
  assert.equal(response.status, 400)
  assert.equal(submitted, false)
})

test("generic endpoint forwards broker-specific order fields without rewriting them", async () => {
  const orders = []
  const response = createResponse()
  const order = {
    symbol: "XAGUSDT",
    side: "BUY",
    orderType: "MARKET",
    tradeSide: "OPEN",
    qty: "1.000",
    clientId: "manual-test-1",
    reduceOnly: false,
  }
  await handleTradingConsoleRequest({
    request: createRequest({
      method: "POST",
      body: {
        ...order,
        confirmation: "PLACE LIVE ORDER",
      },
    }),
    response,
    pathname: `${route}/orders`,
    tradingConsoles: createConsoleRegistry({
      placeOrder: async (input) => {
        orders.push(input)
        return {
          ok: true,
          data: { orderId: "test-1" },
        }
      },
    }),
  })
  assert.equal(response.status, 200)
  assert.deepEqual(orders, [order])
})

test("unsupported HTTP methods do not dispatch broker operations", async () => {
  let orders = 0
  const response = createResponse()
  await handleTradingConsoleRequest({
    request: createRequest({ method: "DELETE" }),
    response,
    pathname: `${route}/workspace`,
    tradingConsoles: createConsoleRegistry({
      placeOrder: async () => {
        orders += 1
        return { ok: true }
      },
    }),
  })
  assert.equal(response.status, 405)
  assert.equal(orders, 0)
})


test("workspace forwards the requested exchange market to Harvester", async () => {
  let requested
  const response = createResponse()
  await handleTradingConsoleRequest({
    request: createRequest({ url: `${route}/workspace?symbol=BTCUSDT` }),
    response,
    pathname: `${route}/workspace`,
    tradingConsoles: createConsoleRegistry({
      getWorkspace: async (input) => {
        requested = input
        return {
          ok: true,
          data: {
            symbol: "BTCUSDT",
          },
        }
      },
    }),
  })
  assert.deepEqual(requested, { symbol: "BTCUSDT" },
    "Workspace selection must reach the provider console without being replaced by a default symbol.")
})

test("reconcile forwards the selected exchange market to Harvester", async () => {
  let requested
  const response = createResponse()
  await handleTradingConsoleRequest({
    request: createRequest({
      method: "POST",
      body: { symbol: "BTCUSDT" },
    }),
    response,
    pathname: `${route}/reconcile`,
    tradingConsoles: createConsoleRegistry({
      reconcile: async (input) => {
        requested = input
        return {
          ok: true,
          data: {
            reconciled: true,
          },
        }
      },
    }),
  })
  assert.deepEqual(requested, { symbol: "BTCUSDT" },
    "The selected market must be reconciled before the order gate can open.")
})


test("merge endpoint requires explicit confirmation before invoking the broker-neutral merger", async () => {
  let invoked = false
  const response = createResponse()
  await handleTradingConsoleRequest({
    request: createRequest({
      method: "POST",
      body: { confirmation: "no" },
    }),
    response,
    pathname: `${route}/merge`,
    tradingConsoles: createConsoleRegistry({
      mergeOrders: async () => { invoked = true; return { ok: true } },
    }),
  })
  assert.equal(response.status, 400)
  assert.equal(invoked, false)
})

test("merge endpoint forwards selected broker IDs and explicit confirmation only", async () => {
  let received
  const response = createResponse()
  const sourceOrderIds = ["order-1", "order-2"]
  await handleTradingConsoleRequest({
    request: createRequest({
      method: "POST",
      body: {
        sourceOrderIds,
        orders: [{ brokerOrderId: "forged" }],
        marketRules: { tickSize: "0.00000001" },
        confirmation: "MERGE SELECTED ORDERS",
      },
    }),
    response,
    pathname: `${route}/merge`,
    tradingConsoles: createConsoleRegistry({
      mergeOrders: async input => {
        received = input
        return {
          ok: true,
          data: { merged: true },
        }
      },
    }),
  })
  assert.equal(response.status, 200)
  assert.deepEqual(received, {
    sourceOrderIds,
    confirmation: "MERGE SELECTED ORDERS",
  })
  assert.deepEqual(response.body.data, { merged: true })
})

test("merge preview delegates only selected IDs to broker-authoritative reads", async () => {
  let received
  const response = createResponse()
  const sourceOrderIds = ["order-1", "order-2"]
  await handleTradingConsoleRequest({
    request: createRequest({
      method: "POST",
      body: {
        sourceOrderIds,
        orders: [{ brokerOrderId: "forged" }],
        marketRules: { tickSize: "0.00000001" },
      },
    }),
    response,
    pathname: `${route}/merge-preview`,
    tradingConsoles: createConsoleRegistry({
      previewMergeOrders: async input => {
        received = input
        return {
          ok: true,
          data: {
            replacement: {
              quantity: "2",
              price: "1",
            },
          },
        }
      },
    }),
  })
  assert.equal(response.status, 200)
  assert.deepEqual(received, { sourceOrderIds })
  assert.deepEqual(response.body.data.replacement, {
    quantity: "2",
    price: "1",
  })
})

test("Binance Spot merge requests preserve exact provider account scope", async () => {
  const response = createResponse()
  let received
  const sourceOrderIds = ["101", "102"]
  const scope = {
    providerInstanceId: "binance-testnet",
    accountId: "primary",
    environment: "testnet",
    symbol: "BTCUSDT",
  }
  await handleTradingConsoleRequest({
    request: createRequest({
      method: "POST",
      body: {
        sourceOrderIds,
        ...scope,
        confirmation: "MERGE SELECTED ORDERS",
      },
    }),
    response,
    pathname: "/api/v1/trading/console/binance/spot/merge",
    tradingConsoles: {
      "binance:spot": createConsole({
        mergeOrders: async input => {
          received = input
          return {
            ok: true,
            mutationOutcome: "CONFIRMED",
            orderOutcome: "CONFIRMED",
          }
        },
      }),
    },
  })
  assert.equal(response.status, 200)
  assert.deepEqual(received, {
    sourceOrderIds,
    ...scope,
    confirmation: "MERGE SELECTED ORDERS",
  })
})

test("merge endpoint fails closed when a provider adapter has no verified merge capability", async () => {
  const response = createResponse()
  await handleTradingConsoleRequest({
    request: createRequest({
      method: "POST",
      body: { confirmation: "MERGE SELECTED ORDERS" },
    }),
    response,
    pathname: `${route}/merge`,
    tradingConsoles: createConsoleRegistry(),
  })
  assert.equal(response.status, 501)
  assert.equal(response.body.error.code, "NOT_IMPLEMENTED")
})

test("merge preview returns NOT_IMPLEMENTED when the provider has no authoritative merge reads", async () => {
  const response = createResponse()
  await handleTradingConsoleRequest({
    request: createRequest({
      method: "POST",
      body: { sourceOrderIds: ["order-1", "order-2"] },
    }),
    response,
    pathname: `${route}/merge-preview`,
    tradingConsoles: createConsoleRegistry(),
  })
  assert.equal(response.status, 501)
  assert.equal(response.body.error.code, "NOT_IMPLEMENTED")
})

test("merge returns NOT_IMPLEMENTED without invoking cancellation when the provider has no merge adapter", async () => {
  const response = createResponse()
  await handleTradingConsoleRequest({
    request: createRequest({
      method: "POST",
      body: {
        sourceOrderIds: ["order-1", "order-2"],
        confirmation: "MERGE SELECTED ORDERS",
      },
    }),
    response,
    pathname: `${route}/merge`,
    tradingConsoles: createConsoleRegistry(),
  })
  assert.equal(response.status, 501)
  assert.equal(response.body.error.code, "NOT_IMPLEMENTED")
})


test("returns false for paths outside the Trading Console API", async () => {
  const response = createResponse()
  const handled = await handleTradingConsoleRequest({
    request: createRequest(),
    response,
    pathname: "/api/v1/trading/history",
    tradingConsoles: createConsoleRegistry(),
  })
  assert.equal(handled, false)
  assert.equal(response.status, undefined)
})

test("rejects empty, malformed and oversized JSON request bodies", async () => {
  const cases = [
    {
      body: Buffer.alloc(0),
      status: 400,
    },
    {
      body: Buffer.from("{invalid"),
      status: 400,
    },
    {
      body: Buffer.alloc(16_385, "x"),
      status: 413,
    },
  ]
  for (const entry of cases) {
    const response = createResponse()
    await handleTradingConsoleRequest({
      request: createRawRequest({ body: entry.body }),
      response,
      pathname: `${route}/merge-preview`,
      tradingConsoles: createConsoleRegistry({
        previewMergeOrders: async () => ({ ok: true }),
      }),
    })
    assert.equal(response.status, entry.status)
    assert.equal(response.body.ok, false)
  }
})

test("adds the exact local origin to CORS responses when the listener supplies it", async () => {
  const response = createResponse()
  response.tradingHistoryOrigin = "http://127.0.0.1:4200"
  await handleTradingConsoleRequest({
    request: createRequest(),
    response,
    pathname: `${route}/workspace`,
    tradingConsoles: createConsoleRegistry(),
  })
  assert.equal(response.headers["access-control-allow-origin"], "http://127.0.0.1:4200")
  assert.equal(response.headers.vary, "Origin")
})

test("does not write to an already closed HTTP response", async () => {
  const response = createResponse()
  response.destroyed = true
  await handleTradingConsoleRequest({
    request: createRequest(),
    response,
    pathname: `${route}/workspace`,
    tradingConsoles: createConsoleRegistry(),
  })
  assert.equal(response.status, undefined)
})

test("returns an unknown mutation outcome and redacts provider secrets after a thrown merge error", async () => {
  const response = createResponse()
  await handleTradingConsoleRequest({
    request: createRequest({
      method: "POST",
      body: {
        sourceOrderIds: ["101", "102"],
        confirmation: "MERGE SELECTED ORDERS",
      },
    }),
    response,
    pathname: "/api/v1/trading/console/binance/spot/merge",
    tradingConsoles: {
      "binance:spot": createConsole({
        mergeOrders: async () => {
          throw new Error("apiKey=private-value signature=private-signature")
        },
      }),
    },
  })
  assert.equal(response.status, 502)
  assert.equal(response.body.mutationOutcome, "UNKNOWN")
  assert.equal(response.body.error.message.includes("private-value"), false)
  assert.equal(response.body.error.message.includes("private-signature"), false)
  assert.match(response.body.error.message, /REDACTED/)
})

test("maps preview exceptions to a safe server failure", async () => {
  const response = createResponse()
  await handleTradingConsoleRequest({
    request: createRequest({
      method: "POST",
      body: { sourceOrderIds: ["101", "102"] },
    }),
    response,
    pathname: "/api/v1/trading/console/binance/spot/merge-preview",
    tradingConsoles: {
      "binance:spot": createConsole({
        previewMergeOrders: async () => {
          throw new Error("preview provider failure")
        },
      }),
    },
  })
  assert.equal(response.status, 503)
  assert.equal(response.body.error.code, "TRADING_CONSOLE_MERGE_PREVIEW_FAILED")
})


test("does not write to an HTTP response that has already ended", async () => {
  const response = createResponse()
  response.writableEnded = true
  await handleTradingConsoleRequest({
    request: createRequest(),
    response,
    pathname: `${route}/workspace`,
    tradingConsoles: createConsoleRegistry(),
  })
  assert.equal(response.status, undefined)
})

test("adds the configured local origin to OPTIONS preflight headers", async () => {
  const response = createResponse()
  response.tradingHistoryOrigin = "http://127.0.0.1:4200"
  await handleTradingConsoleRequest({
    request: createRequest({ method: "OPTIONS" }),
    response,
    pathname: `${route}/merge`,
    tradingConsoles: createConsoleRegistry(),
  })
  assert.equal(response.status, 204)
  assert.equal(response.headers["access-control-allow-origin"], "http://127.0.0.1:4200")
})
