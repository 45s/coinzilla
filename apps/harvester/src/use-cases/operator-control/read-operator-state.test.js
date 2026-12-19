import nodeTest from "node:test"
const test = (...[name, ...args]) => nodeTest(`[read-operator-state.test.js] ${  name}`, ...args)
import assert from "node:assert/strict"
import { createReadOperatorState } from "./read-operator-state.js"

const actor = Object.freeze({
  id: "telegram-user:12345",
  roles: Object.freeze(["trading-operator"]),
})

const DEFAULT_RUNTIME_SNAPSHOT = {
    observedAt: 2000,
    startedAt: 100,
    connected: true,
    tradingEnabled: true,
    tradingMode: "testnet",
    strategyMode: "conservative",
    stopping: false,
    readinessInputs: {
      markets: {
        DOGEUSDT: {
          price: {
            marketStreamHealthCapabilityStatus: "SUPPORTED",
            marketStreamHealth: {
              symbol: "DOGEUSDT",
              status: "OBSERVING",
              observedAt: 1400,
              recoveryAttempts: 0,
            },
          },
        },
      },
    },
    userData: {
      ready: false,
      status: "AUTHORITATIVE_RECONCILIATION_REQUIRED",
      lastEventAt: 1500,
      ageMs: 500,
    },
  }

const DEFAULT_MARKETS = [
    {
      symbol: "DOGEUSDT",
      enabled: true,
      baseAsset: "DOGE",
      quoteAsset: "USDT",
      marketMetadataReady: true,
      latestPrice: "0.12",
      priceTimestamp: 1400,
      priceFresh: false,
      operatorPaused: false,
      safetyPaused: false,
      recoveryManagedPaused: false,
      replacementPending: false,
      trailingBuyRepricePending: false,
      openOrderBlockerActive: false,
      volatilityProtection: { mode: "PROTECTED",
reason: "HIGH_VOLATILITY" },
      blockers: ["MARKET_PRICE_STALE", "VOLATILITY_PROTECTION_ACTIVE"],
    },
    {
      symbol: "BTCUSDT",
      enabled: false,
      baseAsset: "BTC",
      quoteAsset: "USDT",
      marketMetadataReady: true,
      latestPrice: null,
      priceTimestamp: null,
      priceFresh: false,
      operatorPaused: false,
      safetyPaused: false,
      recoveryManagedPaused: false,
      replacementPending: false,
      trailingBuyRepricePending: false,
      openOrderBlockerActive: false,
      volatilityProtection: null,
      blockers: ["MARKET_DISABLED"],
    },
  ]

function createHarness({
  runtimeSnapshot = DEFAULT_RUNTIME_SNAPSHOT,
  markets = DEFAULT_MARKETS,
  marketResult = { ok: true,
data: { markets } },
} = {}) {
  const calls = []
  const engine = {
    getOperatorMarketSnapshots: async () => {
      calls.push("markets")
      return marketResult
    },
  }
  const readState = createReadOperatorState({
    engine,
    getRuntimeSnapshot: () => {
      calls.push("runtime")
      return runtimeSnapshot
    },
  })
  return { calls,
readState }
}

test("returns an authorized immutable runtime status with explicit readiness and market counts", async () => {
  const { readState } = createHarness()

  const result = await readState.getStatus({ actor })

  assert.equal(result.ok, true, "An authorized operator must receive a successful read-only runtime status.")
  assert.equal(result.data.readiness.state, "BLOCKED", "An unready user-data gate must be reported as blocked.")
  assert.equal(
    result.data.readiness.blockers.includes("AUTHORITATIVE_RECONCILIATION_REQUIRED"),
    true,
    "The status must expose the actual user-data reconciliation blocker instead of claiming the runtime is ready.",
  )
  assert.deepEqual(
    result.data.markets,
    { configured: 2,
enabled: 1,
blocked: 1,
ready: 0 },
    "The status summary must count configured, enabled, and blocked markets from the same snapshot.",
  )
  assert.equal(result.data.userData.ageMs, 500, "The status must preserve the age of the last user-data status event.")
  assert.equal(Object.isFrozen(result.data), true, "The application query must return an immutable status snapshot.")
  assert.equal(Object.isFrozen(result.data.readiness.blockers), true, "The blocker list must not expose mutable application state.")
})

test("returns market snapshots with global readiness blockers without mutating engine data", async () => {
  const { readState } = createHarness()

  const result = await readState.getMarkets({ actor })

  assert.equal(result.ok, true, "An authorized operator must receive a successful market snapshot.")
  assert.equal(result.data.markets[0].readiness, "BLOCKED", "An enabled market must be blocked while user-data readiness is closed.")
  assert.deepEqual(
    result.data.markets[0].blockers,
    ["MARKET_PRICE_STALE", "VOLATILITY_PROTECTION_ACTIVE", "USER_DATA_NOT_READY"],
    "Market output must combine market-local and global readiness blockers without hiding either source.",
  )
  assert.equal(result.data.markets[1].readiness, "DISABLED", "A disabled configured market must remain visibly disabled.")
  assert.deepEqual(
    result.data.markets[1].blockers,
    ["MARKET_DISABLED"],
    "A disabled market must not inherit trading-readiness blockers from the enabled runtime.",
  )
  assert.equal(Object.isFrozen(result.data.markets), true, "The returned market collection must be immutable.")
  assert.equal(Object.isFrozen(result.data.markets[0].blockers), true, "The returned blocker list must be immutable.")
})

test("reports observation-only readiness when trading is explicitly disabled", async () => {
  const { readState } = createHarness({
    runtimeSnapshot: {
      observedAt: 2000,
      startedAt: 100,
      connected: true,
      tradingEnabled: false,
      tradingMode: "testnet",
      strategyMode: "conservative",
      stopping: false,
      userData: { ready: false,
status: "NOT_SUBSCRIBED",
lastEventAt: null,
ageMs: null },
    },
  })

  const result = await readState.getMarkets({ actor })

  assert.equal(result.ok, true, "Read-only market inspection must remain available when trading is disabled.")
  assert.equal(result.data.markets[0].readiness, "OBSERVATION_ONLY", "A non-trading runtime must not be mislabeled as trading-ready or blocked.")
  assert.deepEqual(
    result.data.markets[0].blockers,
    ["MARKET_PRICE_STALE", "VOLATILITY_PROTECTION_ACTIVE"],
    "Observation-only output must preserve market-data blockers without inventing a user-data trading blocker.",
  )
})

test("rejects an unauthorized query before reading runtime or engine state", async () => {
  const { calls, readState } = createHarness()

  const result = await readState.getStatus({ actor: { id: "untrusted",
roles: [] } })

  assert.equal(result.ok, false, "A caller without the trading-operator role must not read operator status.")
  assert.equal(result.errors[0].code, "OPERATOR_UNAUTHORIZED", "Unauthorized query failures must use the stable operator authorization code.")
  assert.deepEqual(calls, [], "Unauthorized queries must be rejected before runtime or engine state is accessed.")
})

test("wraps an untyped engine snapshot failure with a stable operator code and preserves its cause", async () => {
  const engineFailure = new Error("account snapshot unavailable")
  const { readState } = createHarness({
    marketResult: { ok: false,
errors: [engineFailure] },
  })

  const result = await readState.getMarkets({ actor })

  assert.equal(result.ok, false, "A failed engine snapshot must make the market query fail rather than return partial data.")
  assert.equal(result.errors[0].name, "OperatorQueryError", "The operator query boundary must identify its owning failure type.")
  assert.equal(result.errors[0].code, "HARVESTER_OPERATOR_MARKET_SNAPSHOT_READ_FAILED", "The operator market read failure must expose its stable code.")
  assert.equal(result.errors[0].cause, engineFailure, "The operator query error must preserve the original engine failure by identity.")
  assert.equal(result.errors[0].context.operation, "READ_MARKETS", "The operator query error must identify the failed application operation.")
  assert.equal(result.errors[0].context.component, "harvester.operator", "The operator query error must identify its owning component.")
})

test("returns a typed runtime-snapshot validation failure with safe operation context", async () => {
  const { readState } = createHarness({
    runtimeSnapshot: {
      observedAt: "not-a-timestamp",
      tradingEnabled: true,
      userData: { ready: false },
    },
  })

  const result = await readState.getStatus({ actor })

  assert.equal(result.ok, false, "An invalid runtime snapshot must fail closed instead of producing a healthy status.")
  assert.equal(result.errors[0].name, "OperatorQueryError", "Runtime snapshot validation must use the feature-owned error type.")
  assert.equal(result.errors[0].code, "HARVESTER_OPERATOR_RUNTIME_SNAPSHOT_INVALID", "Runtime snapshot validation must expose its stable error code.")
  assert.equal(result.errors[0].cause instanceof TypeError, true, "The validation failure must preserve the underlying input-shape cause.")
  assert.equal(result.errors[0].context.operation, "READ_STATUS", "Runtime snapshot diagnostics must identify the failed status query.")
})

test("returns a typed market-snapshot validation failure with the affected symbol", async () => {
  const { readState } = createHarness({
    marketResult: {
      ok: true,
      data: { markets: [{ symbol: "DOGEUSDT",
enabled: true,
blockers: "invalid" }] },
    },
  })

  const result = await readState.getMarkets({ actor })

  assert.equal(result.ok, false, "A malformed market snapshot must fail closed instead of returning incomplete market data.")
  assert.equal(result.errors[0].name, "OperatorQueryError", "Market snapshot validation must use the feature-owned error type.")
  assert.equal(result.errors[0].code, "HARVESTER_OPERATOR_MARKET_SNAPSHOT_INVALID", "Market snapshot validation must expose its stable error code.")
  assert.equal(result.errors[0].cause instanceof TypeError, true, "The market validation failure must preserve its underlying shape error.")
  assert.equal(result.errors[0].context.symbol, "DOGEUSDT", "Market snapshot diagnostics must identify the affected symbol.")
})


const COMPLETE_READINESS_INPUTS = {
    configuration: { validated: true,
enabledMarkets: ["BTCUSDT"] },
    broker: {
      connected: true,
      identity: { providerInstanceId: "binanceTestnet",
providerType: "binance",
environment: "testnet",
accountId: "private-account-id" },
      capabilities: { validated: true,
missing: [] },
    },
    account: {
      preflight: { completed: true,
durable: true,
sourceTime: 19900,
balanceCount: 2 },
      openOrders: { completed: true,
durable: true,
observedAt: 19950,
orderCount: 0,
readiness: "READY",
blockReasons: [],
unownedSymbols: [] },
    },
    userData: { subscriptionEstablished: true,
preflightComplete: true,
requiresReconciliation: false,
accountingFailed: false,
streamUnsafe: false,
pendingRecovery: false,
safetyHaltRequired: false },
    processContinuity: { storeConfigured: true,
previousProcessStarted: false,
restorationEnabled: false },
    markets: {
      BTCUSDT: {
        route: {
          expected: { providerInstanceId: "binanceTestnet",
providerType: "binance",
environment: "testnet" },
          actual: { providerInstanceId: "binanceTestnet",
providerType: "binance",
environment: "testnet" },
          priceSubscriptionReady: true,
          bookSubscriptionReady: true,
        },
        price: {
          valid: true,
          fresh: true,
          timestamp: 19999,
          source: "WEBSOCKET",
          websocketEventReceived: true,
          marketStreamHealthCapabilityStatus: "SUPPORTED",
          marketStreamHealth: {
            symbol: "BTCUSDT",
            status: "HEALTHY",
            observedAt: 19999,
          },
        },
        book: { required: true,
fresh: true,
timestamp: 19998,
eventReceived: true },
        volatility: { enabled: false,
snapshot: null },
        externalOrdersPolicy: "IGNORE",
        unownedOrderObserved: false,
      },
    },
  }

const COMPLETE_RUNTIME_SNAPSHOT = {
      observedAt: 20000,
startedAt: 100,
connected: true,
tradingEnabled: true,
tradingMode: "testnet",
      strategyMode: "conservative",
stopping: false,
startupComplete: true,
      userData: { ready: true,
status: "READY",
lastEventAt: 19990,
ageMs: 10 },
      readinessInputs: COMPLETE_READINESS_INPUTS,
    }

const COMPLETE_READINESS_MARKETS = [{
      symbol: "BTCUSDT",
enabled: true,
marketMetadataReady: true,
orderType: "LIMIT_MAKER",
      latestPrice: "65000",
priceTimestamp: 19999,
priceFresh: true,
bookTimestamp: 19998,
      bookFresh: true,
volatilityProtection: null,
blockers: [],
    }]

test("includes the source-backed readiness report in the authorized status and market read models", async () => {
  const { readState } = createHarness({
    runtimeSnapshot: COMPLETE_RUNTIME_SNAPSHOT,
    markets: COMPLETE_READINESS_MARKETS,
  })
  const status = await readState.getStatus({ actor })
  const markets = await readState.getMarkets({ actor })
  assert.equal(status.ok, true, "An authorized status read must succeed with complete readiness evidence.")
  assert.equal(status.data.readinessReport.status, "HEALTHY", "The operator status must expose the consolidated source-backed readiness result used at startup.")
  assert.equal(status.data.readinessReport.markets[0].symbol, "BTCUSDT", "The consolidated report must retain per-market identity.")
  assert.equal(markets.ok, true, "An authorized market read must succeed.")
  assert.equal(markets.data.readinessReport.status, "HEALTHY", "The market read model must expose the same readiness contract.")
  assert.equal(JSON.stringify(status.data.readinessReport).includes("private-account-id"), false, "The operator report must not expose private account identifiers.")
})