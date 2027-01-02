import assert from "node:assert/strict"
import test from "node:test"
import { createHarvesterRuntimeResult } from "./create-harvester-runtime-result.js"

function createRuntimeBroker({ accountSnapshot, includeOpenOrders, includeManualOrderReads }) {
  const broker = {
    getCanonicalOrderHistory: () => ["orders"],
    getCanonicalOrder: () => ["order"],
    getFills: () => ["fills"],
    getPrices: () => ["prices"],
    getAccountSnapshot: () => accountSnapshot,
    getOpenOrders: () => ["open-order"],
    getManualOpenOrders: () => ({
      ok: true,
      data: [],
    }),
    getManualOrder: () => ({
      ok: true,
      data: null,
    }),
    getManualMarketRules: () => ({
      ok: true,
      data: {},
    }),
    getExchangeMarkets: () => ({
      ok: true,
      data: [],
    }),
    getOrderPriceBounds: ({ symbol, side }) => ({
      ok: true,
      data: {
        status: "NOT_APPLICABLE",
        symbol,
        side,
      },
    }),
    cancelOrder: () => ({
      ok: true,
      mutationOutcome: "CONFIRMED",
    }),
    placeOrder: () => ({
      ok: true,
      mutationOutcome: "CONFIRMED",
    }),
  }
  if (!includeOpenOrders) {
    delete broker.getOpenOrders
  }
  if (!includeManualOrderReads) {
    delete broker.getManualOpenOrders
    delete broker.getManualOrder
  }
  return broker
}

function createRuntimeResources({
  accountSnapshot,
  tradingEngine,
  includeOpenOrders = true,
  includeManualOrderReads = true,
} = {}) {
  return {
    broker: createRuntimeBroker({
      accountSnapshot,
      includeOpenOrders,
      includeManualOrderReads,
    }),
    tradingEngine,
    userDataState: {
      ready: false,
      preflightComplete: false,
      tradingActivationDeferred: false,
      accountRecoverySnapshotRequired: false,
      accountRecoverySnapshotVerified: false,
      status: "CONNECTING",
    },
    userDataSubscription: { disconnect() {} },
    subscriptions: [
      { symbol: "BTCUSDT" },
      { symbol: "BTCUSDT" },
      { symbol: "ETHUSDT" },
    ],
    exchangeAccountUpdateListeners: new Set(),
    candleHistoryService: {
      getSnapshot: ({ symbol }) => ({ symbol }),
    },
  }
}

function createRuntimeStartup() {
  return {
    appConfig: {},
    eventPublisher: {},
    environment: "testnet",
    brokerName: "binance",
    providerRequired: true,
    executionRoutes: [{
      strategyId: "CG_conservative",
      symbol: "BTCUSDT",
    }],
    executionSymbols: ["BTCUSDT"],
    pairs: {
      BTCUSDT: {},
    },
    marketDataProviderIdentities: {
      BTCUSDT: {
        providerInstanceId: "binance-testnet-primary",
        providerType: "binance",
      },
    },
    tradingEnabled: true,
    tradingMode: "testnet",
  }
}

function createRuntimePortfolio({ accountSnapshot, portfolioValue } = {}) {
  return {
    accountRuntime: {
      identity: {
        providerInstanceId: "binance-testnet-primary",
        providerType: "binance",
        accountId: "account-primary",
      },
    },
    processMarketPrice() {},
    updatePortfolio() {},
    updateTradingAccounting() {},
    updateAggressiveTradingAccounting() {},
    getRecoveryLedger() {},
    getAggressiveInventoryBasisLedger() {},
    getMarketMetadata() {},
    getAccountSnapshot: () => accountSnapshot,
    getPortfolio: () => portfolioValue,
    recoveredState: {},
  }
}

function createRuntimeFixture({
  marketDataStart = async () => ({
    ok: true,
    data: { started: true },
  }),
  tradingEngine,
  includeOpenOrders,
  includeManualOrderReads,
} = {}) {
  const accountSnapshot = { balances: [] }
  const portfolioValue = { id: "portfolio" }
  const resources = createRuntimeResources({
    accountSnapshot,
    tradingEngine,
    includeOpenOrders,
    includeManualOrderReads,
  })
  let startupCompletions = 0
  const runtime = createHarvesterRuntimeResult({
    startup: createRuntimeStartup(),
    portfolio: createRuntimePortfolio({
      accountSnapshot,
      portfolioValue,
    }),
    resources,
    accountSnapshots: {
      refreshAccountSnapshot: () => accountSnapshot,
    },
    stop: () => "stopped",
    userDataEvents: {
      drainUserDataEvents: () => "drained",
    },
    marketDataLifecycle: {
      start: marketDataStart,
      stop: () => "market-data-stopped",
    },
    completeStartup: () => {
      startupCompletions += 1
    },
  })
  return {
    runtime,
    resources,
    accountSnapshot,
    portfolioValue,
    listeners: resources.exchangeAccountUpdateListeners,
    getStartupCompletions: () => startupCompletions,
  }
}

test("builds a frozen runtime handle with canonical account and market-data metadata", () => {
  const fixture = createRuntimeFixture()
  const { runtime, resources } = fixture

  assert.equal(Object.isFrozen(runtime), true, "The public Harvester runtime handle must be immutable")
  assert.equal(runtime.providerInstanceId, "binance-testnet-primary", "The runtime must expose the owning account identity")
  assert.equal(runtime.tradingEnabled, true, "Configured execution markets must retain the trading-enabled state")
  assert.deepEqual(runtime.executionSymbols, ["BTCUSDT"], "The runtime must expose the canonical execution-symbol list")
  assert.deepEqual(runtime.marketDataSources, {
    BTCUSDT: "binance-testnet-primary",
  }, "The runtime must expose the source identity selected for each market")
  assert.deepEqual(runtime.subscriptions, ["BTCUSDT", "ETHUSDT"], "Subscriptions must be deduplicated in the runtime view")

  resources.userDataState.ready = true
  assert.equal(runtime.userDataReady, true, "Runtime readiness properties must remain live getters")
})

test("delegates account, broker, volatility and event-subscription APIs to composed services", () => {
  const fixture = createRuntimeFixture()
  const { runtime, accountSnapshot, portfolioValue, listeners } = fixture

  assert.equal(runtime.getOperator(), undefined, "Operator access must remain safe when no operator lifecycle is configured")
  assert.equal(runtime.userDataStatus, "CONNECTING", "Runtime status must expose the live user-data state")
  assert.deepEqual(runtime.recoveredState, {}, "Recovered state must delegate to the account workflow")
  assert.equal(runtime.portfolio, portfolioValue, "The Portfolio getter must delegate to the account workflow")
  assert.equal(runtime.getExchangeAccountSnapshot(), accountSnapshot, "Account snapshots must come from the composed broker")
  assert.deepEqual(runtime.getExchangeOpenOrders(), ["open-order"], "Exchange open orders must delegate to the broker")
  assert.equal(runtime.getOrderOwnership({ orderId: "101" }), undefined, "Order ownership remains optional")
  assert.equal(runtime.getVolatilityProtectionState({ symbol: "BTCUSDT" }), undefined, "Volatility protection state remains optional")
  assert.equal(runtime.refreshAccountSnapshot(), accountSnapshot, "Refresh must delegate to the account snapshot manager")
  const historyReader = runtime.getBrokerHistoryReader()
  assert.deepEqual(historyReader.getCanonicalOrderHistory(), ["orders"], "Order-history reads must delegate to the broker port")
  assert.deepEqual(historyReader.getCanonicalOrder(), ["order"], "Canonical order lookup must be exposed to Ledger history synchronization")
  assert.deepEqual(historyReader.getExchangeMarkets(), {
    ok: true,
    data: [],
  }, "Market catalogs must be exposed to Ledger history synchronization")
  assert.deepEqual(historyReader.getOpenOrders(), ["open-order"], "Supported current open-order snapshots must be exposed to Ledger synchronization")
  assert.deepEqual(historyReader.getFills(), ["fills"], "Fill-history reads must delegate to the broker port")
  assert.deepEqual(historyReader.getPrices(), ["prices"], "Price-history reads must delegate to the broker port")
  assert.deepEqual(runtime.getVolatilityData({ symbol: "BTCUSDT" }), { symbol: "BTCUSDT" }, "Volatility reads must delegate to candle history")
  assert.equal(runtime.stop(), "stopped", "Runtime stop must preserve the composed shutdown function")

  const listener = () => {}
  const unsubscribe = runtime.subscribeExchangeAccountUpdates(listener)
  assert.equal(listeners.has(listener), true, "The listener must be registered with the account update stream")
  unsubscribe()
  assert.equal(listeners.has(listener), false, "The returned unsubscribe callback must remove the listener")
})

test("does not advertise an optional open-order reader when the broker does not support it", () => {
  const fixture = createRuntimeFixture({
    includeOpenOrders: false,
  })

  assert.equal(typeof fixture.runtime.getBrokerHistoryReader().getOpenOrders, "undefined",
    "Optional open-order capability must only be exposed when the underlying broker implements it.")
})

function assertBinanceMergePortDelegates(port) {
  assert.equal(port.providerType, "binance")
  assert.equal(port.providerInstanceId, "binance-testnet-primary")
  assert.equal(port.accountId, "account-primary")
  assert.equal(port.environment, "testnet")
  assert.deepEqual(port.getManualOpenOrders({ symbol: "BTCUSDT" }), {
    ok: true,
    data: [],
  })
  assert.deepEqual(port.getManualOrder({
    symbol: "BTCUSDT",
    orderId: "101",
  }), {
    ok: true,
    data: null,
  })
  assert.deepEqual(port.getManualMarketRules({ symbol: "BTCUSDT" }), {
    ok: true,
    data: {},
  })
  assert.deepEqual(port.getExchangeMarkets(), {
    ok: true,
    data: [],
  })
  assert.deepEqual(port.getOpenOrders({ symbol: "BTCUSDT" }), ["open-order"])
  assert.deepEqual(port.getOrderPriceBounds({
    symbol: "BTCUSDT",
    side: "BUY",
  }), {
    ok: true,
    data: {
      status: "NOT_APPLICABLE",
      symbol: "BTCUSDT",
      side: "BUY",
    },
  })
  assert.deepEqual(port.cancelOrder({
    symbol: "BTCUSDT",
    orderId: "101",
  }), {
    ok: true,
    mutationOutcome: "CONFIRMED",
  })
  assert.deepEqual(port.placeOrder({
    symbol: "BTCUSDT",
    side: "BUY",
    quantity: "0.01",
    price: "65000",
  }), {
    ok: true,
    mutationOutcome: "CONFIRMED",
  })
}

test("exposes the account-scoped Binance merge port only with complete capabilities and safe runtime readiness", () => {
  const fixture = createRuntimeFixture()
  const { runtime, resources } = fixture
  const port = runtime.getTradingConsoleMergePort()
  assertBinanceMergePortDelegates(port)
  assert.equal(port.isUserDataReady(), false)
  assert.equal(port.isMutationReady(), false)

  resources.userDataState.ready = true
  resources.userDataState.preflightComplete = true
  assert.equal(port.isUserDataReady(), true)
  assert.equal(port.isMutationReady(), true)

  resources.userDataState.streamUnsafe = true
  assert.equal(port.isUserDataReady(), false)
  assert.equal(port.isMutationReady(), false)
})

test("blocks Binance merge readiness while account-recovery reconciliation is incomplete", () => {
  const fixture = createRuntimeFixture()
  const { runtime, resources } = fixture
  const port = runtime.getTradingConsoleMergePort()
  resources.userDataState.ready = true
  resources.userDataState.preflightComplete = true
  resources.userDataState.accountRecoverySnapshotRequired = true
  resources.userDataState.accountRecoverySnapshotVerified = false

  assert.equal(port.isUserDataReady(), false)
  assert.equal(port.isMutationReady(), false)

  resources.userDataState.accountRecoverySnapshotVerified = true
  assert.equal(port.isUserDataReady(), true)
  assert.equal(port.isMutationReady(), true)
})

test("does not expose the Binance merge port when exact manual-order reads are unavailable", () => {
  const fixture = createRuntimeFixture({ includeManualOrderReads: false })
  assert.equal(fixture.runtime.getTradingConsoleMergePort(), undefined)
})

test("completes startup only after market-data startup succeeds", async () => {
  const fixture = createRuntimeFixture()

  const result = await fixture.runtime.startMarketData()

  assert.deepEqual(
    result,
    {
      ok: true,
      data: { started: true },
    },
    "The runtime must return the market-data lifecycle result",
  )
  assert.equal(fixture.getStartupCompletions(), 1, "Startup completion must be signalled after successful market-data startup")
})

test("does not complete startup when market-data startup reports failure", async () => {
  const failure = new Error("market data failed")
  const fixture = createRuntimeFixture({
    marketDataStart: async () => ({
      ok: false,
      errors: [failure],
    }),
  })

  await assert.rejects(
    fixture.runtime.startMarketData(),
    (error) => error === failure,
    "The runtime must preserve the original market-data startup failure",
  )
  assert.equal(fixture.getStartupCompletions(), 0, "Failed market-data startup must not signal startup completion")
})

test("returns typed result failures when optional aggressive runtime controls are unavailable", () => {
  const fixture = createRuntimeFixture({
    tradingEngine: {},
  })

  const result = fixture.runtime.stopAggressiveMarket({ symbol: "BTCUSDT" })

  assert.equal(result.ok, false, "Unavailable GC controls must return a failed Result instead of throwing")
  assert.match(result.errors[0].message, /GC strategy runtime is unavailable/, "The Result must explain the unavailable strategy runtime")
})

test("rejects invalid exchange-account update listeners", () => {
  const fixture = createRuntimeFixture()

  assert.throws(
    () => fixture.runtime.subscribeExchangeAccountUpdates(undefined),
    /Exchange account update listener must be a function/,
  )
})


test("delegates available aggressive controls and market-data lifecycle operations", () => {
  const calls = []
  const fixture = createRuntimeFixture({
    tradingEngine: {
      stopAggressiveMarket: input => {
        calls.push(["stop", input])
        return {
          ok: true,
          data: { stopped: true },
        }
      },
      resumeAggressiveMarket: input => {
        calls.push(["resume", input])
        return {
          ok: true,
          data: { resumed: true },
        }
      },
      isAggressiveMarketStopped: input => input.symbol === "BTCUSDT",
    },
  })

  assert.deepEqual(fixture.runtime.stopAggressiveMarket({ symbol: "BTCUSDT" }), {
    ok: true,
    data: { stopped: true },
  })
  assert.deepEqual(fixture.runtime.resumeAggressiveMarket({ symbol: "BTCUSDT" }), {
    ok: true,
    data: { resumed: true },
  })
  assert.equal(fixture.runtime.isAggressiveMarketStopped({ symbol: "BTCUSDT" }), true)
  assert.equal(fixture.runtime.stopMarketData(), "market-data-stopped")
  assert.equal(fixture.runtime.drainUserDataEvents(), "drained")
  assert.deepEqual(calls, [
    ["stop", { symbol: "BTCUSDT" }],
    ["resume", { symbol: "BTCUSDT" }],
  ])
})
