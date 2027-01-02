import assert from "node:assert/strict"
import test from "node:test"

import { createBinanceSpotMergeConsoleAdapter } from "./create-binance-spot-merge-console-adapter.js"

const identity = {
  providerType: "binance",
  providerInstanceId: "binance-testnet",
  accountId: "primary",
  environment: "testnet",
}

function order({ id, price }) {
  return {
    brokerOrderId: id,
    clientOrderId: ["manual-", id].join(""),
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    status: "OPEN",
    originalQuantity: "0.00100000",
    executedQuantity: "0.00000000",
    remainingQuantity: "0.00100000",
    limitPrice: price,
    timeInForce: "GTC",
  }
}

function createRuntimeOrders() {
  return [
    order({
      id: "101",
      price: "65000.00",
    }),
    order({
      id: "102",
      price: "65000.00",
    }),
  ]
}

function createRuntimeReadPort(orders) {
  return {
    getExchangeMarkets: async () => ({
      ok: true,
      data: [{ symbol: "BTCUSDT" }],
    }),
    getManualOpenOrders: async ({ symbol }) => ({
      ok: true,
      data: orders.filter(item => item.symbol === symbol && item.status !== "CANCELED"),
    }),
    getManualOrder: async ({ orderId }) => ({
      ok: true,
      data: orders.find(item => item.brokerOrderId === String(orderId)) ?? null,
    }),
    getManualMarketRules: async () => ({
      ok: true,
      data: {
        symbol: "BTCUSDT",
        tickSize: "0.01",
        stepSize: "0.00001",
        minQuantity: "0.00001",
        minNotional: "5",
        supportedOrderTypes: ["LIMIT", "LIMIT_MAKER"],
        unvalidatedConstraints: [],
      },
    }),
    getOpenOrders: async () => ({
      ok: true,
      data: orders.filter(item => item.status !== "CANCELED").map(item => ({
        id: item.brokerOrderId,
        symbol: item.symbol,
      })),
    }),
    getOrderPriceBounds: async ({ symbol, side }) => ({
      ok: true,
      data: {
        status: "NOT_APPLICABLE",
        symbol,
        side,
      },
    }),
  }
}

function createRuntimeMutationPort({ orders, calls }) {
  return {
    cancelOrder: async input => {
      calls.push(["cancel", input])
      const index = orders.findIndex(item => item.brokerOrderId === String(input.orderId))
      if (index >= 0) {
        orders[index] = {
          ...orders[index],
          status: "CANCELED",
        }
      }
      return {
        ok: true,
        mutationOutcome: "CONFIRMED",
      }
    },
    placeOrder: async ({ order: replacement }) => {
      calls.push(["place", replacement])
      orders.push({
        brokerOrderId: "201",
        clientOrderId: replacement.clientOrderId,
        symbol: replacement.symbol,
        side: replacement.side,
        type: "LIMIT",
        status: "OPEN",
        originalQuantity: replacement.quantity,
        executedQuantity: "0",
        remainingQuantity: replacement.quantity,
        limitPrice: replacement.price,
        timeInForce: replacement.timeInForce,
      })
      return {
        ok: true,
        mutationOutcome: "CONFIRMED",
        data: {
          brokerOrderId: "201",
        },
      }
    },
  }
}

function createRuntimeBrokerPort({ orders, calls, userDataReady }) {
  return {
    ...identity,
    ...createRuntimeReadPort(orders),
    ...createRuntimeMutationPort({
      orders,
      calls,
    }),
    isMutationReady: () => userDataReady,
  }
}

function createRuntime({ userDataReady = true } = {}) {
  const orders = createRuntimeOrders()
  const calls = []
  const brokerPort = createRuntimeBrokerPort({
    orders,
    calls,
    userDataReady,
  })
  return {
    calls,
    orders,
    brokerPort,
    runtime: {
      providerType: "binance",
      getTradingConsoleMergePort: () => brokerPort,
    },
  }
}

test("routes aggregate Harvester account runtimes to the exact Binance account selected in Open Orders", async () => {
  const first = createRuntime()
  const second = createRuntime()
  const firstRead = first.brokerPort.getManualOrder
  const secondRead = second.brokerPort.getManualOrder
  first.brokerPort.getManualOrder = async input => {
    first.calls.push(["read", input])
    return firstRead(input)
  }
  second.brokerPort.getManualOrder = async input => {
    second.calls.push(["read", input])
    return secondRead(input)
  }
  second.brokerPort.providerInstanceId = "binance-live-secondary"
  second.brokerPort.accountId = "secondary"
  second.brokerPort.environment = "live"
  const console = createBinanceSpotMergeConsoleAdapter({
    runtime: {
      accountRuntimes: [first.runtime, second.runtime],
    },
    env: {},
  })

  const result = await console.previewMergeOrders({
    sourceOrderIds: ["101", "102"],
    providerInstanceId: "binance-live-secondary",
    accountId: "secondary",
    environment: "live",
    symbol: "BTCUSDT",
  })

  assert.equal(console.available, true)
  assert.equal(result.ok, true)
  assert.equal(result.data.replacement.symbol, "BTCUSDT")
  assert.deepEqual(first.calls, [])
  assert.deepEqual(second.calls, [
    ["read", {
      symbol: "BTCUSDT",
      orderId: "101",
    }],
    ["read", {
      symbol: "BTCUSDT",
      orderId: "102",
    }],
  ])
})

test("rejects an aggregate-runtime account scope that does not match any active Binance account", async () => {
  const first = createRuntime()
  const second = createRuntime()
  second.brokerPort.providerInstanceId = "binance-live-secondary"
  second.brokerPort.accountId = "secondary"
  second.brokerPort.environment = "live"
  const console = createBinanceSpotMergeConsoleAdapter({
    runtime: {
      accountRuntimes: [first.runtime, second.runtime],
    },
    env: {},
  })

  const result = await console.previewMergeOrders({
    sourceOrderIds: ["101", "102"],
    providerInstanceId: "unknown-account",
    accountId: "secondary",
    environment: "live",
    symbol: "BTCUSDT",
  })

  assert.equal(result.ok, false)
  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_ACCOUNT_SCOPE_MISMATCH")
  assert.deepEqual(first.calls, [])
  assert.deepEqual(second.calls, [])
})

test("provides the Trading page with a verified Binance Spot market and mergeable-order workspace", async () => {
  const { runtime } = createRuntime()
  const console = createBinanceSpotMergeConsoleAdapter({
    runtime,
    env: {},
  })

  const result = await console.getWorkspace({
    symbol: "BTCUSDT",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.provider, "binance")
  assert.equal(result.data.marketType, "spot")
  assert.equal(result.data.providerInstanceId, identity.providerInstanceId)
  assert.equal(result.data.accountId, identity.accountId)
  assert.equal(result.data.mergeAvailable, true)
  assert.equal(result.data.reconciliationSupported, false)
  assert.equal(result.data.data.markets.data[0].symbol, "BTCUSDT")
  assert.equal(result.data.data.mergeableOrders.data.length, 2)
})

test("requires account selection on the Trading page when multiple Binance accounts are active", async () => {
  const first = createRuntime()
  const second = createRuntime()
  second.brokerPort.providerInstanceId = "binance-live-secondary"
  second.brokerPort.accountId = "secondary"
  second.brokerPort.environment = "live"
  const console = createBinanceSpotMergeConsoleAdapter({
    runtime: {
      accountRuntimes: [first.runtime, second.runtime],
    },
    env: {},
  })

  const result = await console.getWorkspace({
    symbol: "BTCUSDT",
  })

  assert.equal(result.ok, false)
  assert.equal(result.error.code, "BINANCE_SPOT_ACCOUNT_SELECTION_REQUIRED")
})

test("composes Binance Spot preview over the active account-scoped runtime without mutation", async () => {
  const { runtime, calls } = createRuntime()
  const console = createBinanceSpotMergeConsoleAdapter({
    runtime,
    env: {
      BINANCE_TRADING_CONSOLE_ALLOW_ORDER_MUTATIONS: "false",
    },
  })
  const result = await console.previewMergeOrders({
    sourceOrderIds: ["101", "102"],
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    environment: identity.environment,
    symbol: "btcusdt",
  })

  assert.equal(console.available, true)
  assert.equal(result.ok, true)
  assert.equal(result.data.replacement.quantity, "0.002")
  assert.equal(result.data.replacement.price, "65000")
  assert.equal(result.data.replacement.symbol, "BTCUSDT")
  assert.deepEqual(calls, [])
})

test("rejects a merge request for a different provider account before broker access", async () => {
  const { runtime, calls } = createRuntime()
  const console = createBinanceSpotMergeConsoleAdapter({
    runtime,
    env: {},
  })
  const result = await console.previewMergeOrders({
    sourceOrderIds: ["101", "102"],
    providerInstanceId: "another-account",
    accountId: identity.accountId,
    environment: identity.environment,
    symbol: "BTCUSDT",
  })

  assert.equal(result.ok, false)
  assert.equal(result.error.name, "TradingConsoleMergeError")
  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_ACCOUNT_SCOPE_MISMATCH")
  assert.deepEqual(calls, [])
})

test("blocks execution when the active Harvester runtime is not fully reconciled", async () => {
  const { runtime, calls } = createRuntime({
    userDataReady: false,
  })
  const console = createBinanceSpotMergeConsoleAdapter({
    runtime,
    env: {
      BINANCE_TRADING_CONSOLE_ALLOW_ORDER_MUTATIONS: "true",
    },
  })
  const result = await console.mergeOrders({
    sourceOrderIds: ["101", "102"],
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    environment: identity.environment,
    symbol: "BTCUSDT",
    confirmation: "MERGE SELECTED ORDERS",
  })

  assert.equal(console.getStatus().userDataReady, false)
  assert.equal(console.getStatus().orderMutationState, "BLOCKED")
  assert.equal(result.ok, false)
  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_MUTATION_NOT_READY")
  assert.deepEqual(calls, [])
})

test("executes Binance Spot cancel-and-replace and logs verified readbacks", async () => {
  const { runtime, calls } = createRuntime()
  const logs = []
  const console = createBinanceSpotMergeConsoleAdapter({
    runtime,
    env: {
      BINANCE_TRADING_CONSOLE_ALLOW_ORDER_MUTATIONS: "true",
    },
    logger: {
      debug: record => logs.push({
        level: "debug",
        ...record,
      }),
      info: record => logs.push({
        level: "info",
        ...record,
      }),
      warn: record => logs.push({
        level: "warn",
        ...record,
      }),
    },
  })

  const result = await console.mergeOrders({
    sourceOrderIds: ["101", "102"],
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    environment: identity.environment,
    symbol: "BTCUSDT",
    confirmation: "MERGE SELECTED ORDERS",
  })

  assert.equal(result.ok, true)
  assert.equal(result.mutationOutcome, "CONFIRMED")
  assert.deepEqual(result.data.cancelledOrderIds, ["101", "102"])
  assert.equal(result.data.replacementOrder.brokerOrderId, "201")
  assert.deepEqual(calls.map(([method]) => method), [
    "cancel",
    "cancel",
    "place",
  ])
  assert.ok(logs.some(record => record.stage === "source-orders.read" && record.status === "completed"))
  assert.ok(logs.some(record => record.stage === "preflight.re-read" && record.status === "completed"))
  assert.ok(logs.some(record => record.stage === "source-cancellation.readback" && record.status === "completed"))
  assert.ok(logs.some(record => record.stage === "replacement.dispatch" && record.status === "completed"))
  assert.ok(
    logs.some(record => record.stage === "replacement.readback"
      && record.status === "completed"
      && record.orderStatus === "OPEN"),
    JSON.stringify(logs),
  )
  assert.ok(logs.some(record => record.stage === "merge.execution" && record.status === "completed" && record.level === "info"))
  assert.ok(logs.some(record => record.replacementReadbackOrderId === "201"))
})

test("keeps merge behavior independent from diagnostic logger failures", async () => {
  const { runtime } = createRuntime()
  const console = createBinanceSpotMergeConsoleAdapter({
    runtime,
    env: {},
    logger: {
      debug: () => {
        throw new Error("debug transport unavailable")
      },
      warn: () => {
        throw new Error("warn transport unavailable")
      },
      info: () => {
        throw new Error("info transport unavailable")
      },
    },
  })
  const result = await console.previewMergeOrders({
    sourceOrderIds: ["101", "102"],
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    environment: identity.environment,
    symbol: "BTCUSDT",
  })

  assert.equal(result.ok, true)
})

test("quarantines an unexpected cancellation exception as an unknown outcome", async () => {
  const { runtime, brokerPort, calls } = createRuntime()
  brokerPort.cancelOrder = async () => {
    calls.push(["cancel-throw"])
    throw new Error("cancellation transport failed after dispatch")
  }
  const console = createBinanceSpotMergeConsoleAdapter({
    runtime,
    env: {
      BINANCE_TRADING_CONSOLE_ALLOW_ORDER_MUTATIONS: "true",
    },
  })
  const result = await console.mergeOrders({
    sourceOrderIds: ["101", "102"],
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    environment: identity.environment,
    symbol: "BTCUSDT",
    confirmation: "MERGE SELECTED ORDERS",
  })

  assert.equal(result.mutationOutcome, "UNKNOWN")
  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_CANCELLATION_OUTCOME_UNKNOWN")
  assert.equal(console.getStatus().orderMutationState, "RECONCILIATION_REQUIRED")
  assert.deepEqual(calls, [["cancel-throw"]])
})

test("blocks all later merge attempts after an unknown cancellation outcome", async () => {
  const { runtime, brokerPort, calls } = createRuntime()
  brokerPort.cancelOrder = async input => {
    calls.push(["cancel-unknown", input])
    return {
      ok: false,
      mutationOutcome: "UNKNOWN",
      errors: [new Error("cancellation acknowledgement lost")],
    }
  }
  const console = createBinanceSpotMergeConsoleAdapter({
    runtime,
    env: {
      BINANCE_TRADING_CONSOLE_ALLOW_ORDER_MUTATIONS: "true",
    },
  })
  const request = {
    sourceOrderIds: ["101", "102"],
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    environment: identity.environment,
    symbol: "BTCUSDT",
    confirmation: "MERGE SELECTED ORDERS",
  }

  const first = await console.mergeOrders(request)
  const callsAfterUnknown = calls.length
  const preview = await console.previewMergeOrders(request)
  const second = await console.mergeOrders(request)

  assert.equal(first.mutationOutcome, "UNKNOWN")
  assert.equal(typeof first.error.message, "string")
  assert.equal(console.getStatus().orderMutationState, "RECONCILIATION_REQUIRED")
  assert.equal(preview.ok, false)
  assert.equal(preview.error.code, "TRADING_CONSOLE_MERGE_RECONCILIATION_REQUIRED")
  assert.equal(second.ok, false)
  assert.equal(second.error.code, "TRADING_CONSOLE_MERGE_RECONCILIATION_REQUIRED")
  assert.equal(calls.length, callsAfterUnknown)

  const restartedApiAdapter = createBinanceSpotMergeConsoleAdapter({
    runtime,
    env: {
      BINANCE_TRADING_CONSOLE_ALLOW_ORDER_MUTATIONS: "true",
    },
  })
  assert.equal(restartedApiAdapter.getStatus().orderMutationState, "RECONCILIATION_REQUIRED")
  const afterAdapterRestart = await restartedApiAdapter.mergeOrders(request)
  assert.equal(afterAdapterRestart.error.code, "TRADING_CONSOLE_MERGE_RECONCILIATION_REQUIRED")
  assert.equal(calls.length, callsAfterUnknown)
})

test("serializes merge mutations for one active Binance runtime", async () => {
  const { runtime, brokerPort, orders } = createRuntime()
  let resolveCancellation
  let notifyCancellationStarted
  let firstCancellation = true
  const cancellationStarted = new Promise(resolve => {
    notifyCancellationStarted = resolve
  })
  brokerPort.cancelOrder = async input => {
    const confirmCancellation = () => {
      const existingOrder = orders.find(item => item.brokerOrderId === String(input.orderId))
      if (existingOrder) {
        existingOrder.status = "CANCELED"
      }
      return {
        ok: true,
        mutationOutcome: "CONFIRMED",
      }
    }
    if (!firstCancellation) {
      return confirmCancellation()
    }
    firstCancellation = false
    notifyCancellationStarted()
    return new Promise(resolve => {
      resolveCancellation = () => resolve(confirmCancellation())
    })
  }
  const console = createBinanceSpotMergeConsoleAdapter({
    runtime,
    env: {
      BINANCE_TRADING_CONSOLE_ALLOW_ORDER_MUTATIONS: "true",
    },
  })
  const request = {
    sourceOrderIds: ["101", "102"],
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    environment: identity.environment,
    symbol: "BTCUSDT",
    confirmation: "MERGE SELECTED ORDERS",
  }
  const first = console.mergeOrders(request)
  await cancellationStarted
  assert.equal(console.getStatus().orderMutationState, "IN_PROGRESS")
  const second = await console.mergeOrders(request)
  resolveCancellation()
  await first

  assert.equal(console.getStatus().orderMutationState, "READY")
  assert.equal(second.ok, false)
  assert.equal(second.error.code, "TRADING_CONSOLE_MERGE_IN_PROGRESS")
})

test("requires explicit mutation authorization and private-session readiness", async () => {
  const { runtime, calls } = createRuntime()
  const console = createBinanceSpotMergeConsoleAdapter({
    runtime,
    env: {
      BINANCE_TRADING_CONSOLE_ALLOW_ORDER_MUTATIONS: "false",
    },
  })
  const result = await console.mergeOrders({
    sourceOrderIds: ["101", "102"],
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    environment: identity.environment,
    symbol: "BTCUSDT",
    confirmation: "MERGE SELECTED ORDERS",
  })

  assert.equal(result.ok, false)
  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_MUTATION_NOT_READY")
  assert.deepEqual(calls, [])
})
