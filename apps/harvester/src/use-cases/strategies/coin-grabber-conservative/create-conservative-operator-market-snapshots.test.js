import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createConservativeOperatorMarketSnapshotsGetter } from "./create-conservative-operator-market-snapshots.js"

function createState() {
  return {
    prices: new Map([
      ["ADAUSDT", {
        price: "0.5",
        timestamp: 100,
      }],
    ]),
    books: new Map([
      ["ADAUSDT", {
        timestamp: 100,
      }],
    ]),
    operatorPausedMarkets: new Set(),
    operatorBuyPausedMarkets: new Set(),
    operatorAllBuysPaused: false,
    durablePausedMarkets: new Set(),
    paused: new Set(),
    recoveryManagedPausedMarkets: new Set(),
    replacementIntents: new Map(),
    trailingBuyRepriceIntents: new Map(),
    strategySafetyPauseStatuses: new Map(),
    volatilityProtection: new Map(),
  }
}

function createGetter({ state = createState(), pairs, overrides = {} } = {}) {
  return createConservativeOperatorMarketSnapshotsGetter({
    state,
    pairs: pairs ?? {
      ADAUSDT: {
        enabled: true,
        orderType: "LIMIT_MAKER",
      },
      DOGEUSDT: {
        enabled: false,
      },
    },
    runTransition: async ({ task }) => task(),
    getCurrentMarketMetadata: ({ symbol }) => symbol === "ADAUSDT"
      ? {
        market: {
          baseAsset: { code: "ADA" },
          quoteAsset: { code: "USDT" },
        },
        orderType: "LIMIT_MAKER",
      }
      : undefined,
    isMarketPriceFresh: () => true,
    isMarketBookFresh: () => true,
    hasBlockingOpenOrdersForSymbol: () => false,
    isVolatilityProtectionEnabledForSymbol: () => false,
    ...overrides,
  })
}

nodeTest("returns immutable per-market operator snapshots with current metadata and freshness", async () => {
  const result = await createGetter()()

  assert.equal(result.ok, true)
  assert.deepEqual(result.data.markets.map(({ symbol, blockers }) => ({
    symbol,
    blockers,
  })), [
    {
      symbol: "ADAUSDT",
      blockers: [],
    },
    {
      symbol: "DOGEUSDT",
      blockers: ["MARKET_DISABLED"],
    },
  ])
  assert.equal(result.data.markets[0].baseAsset, "ADA")
  assert.equal(result.data.markets[0].quoteAsset, "USDT")
  assert.equal(result.data.markets[0].latestPrice, "0.5")
  assert.equal(result.data.markets[0].priceFresh, true)
  assert.equal(Object.isFrozen(result.data.markets), true)
  assert.equal(Object.isFrozen(result.data.markets[0]), true)
})

nodeTest("reports independent market data, operator, recovery and protection blockers", async () => {
  const state = createState()
  state.durablePausedMarkets.add("ADAUSDT")
  state.operatorPausedMarkets.add("ADAUSDT")
  state.operatorBuyPausedMarkets.add("ADAUSDT")
  state.recoveryManagedPausedMarkets.add("ADAUSDT")
  state.replacementIntents.set("ADAUSDT", {})
  state.trailingBuyRepriceIntents.set("ADAUSDT", {})
  state.strategySafetyPauseStatuses.set("ADAUSDT", {
    status: "INCOMPLETE",
  })
  state.volatilityProtection.set("ADAUSDT", {
    mode: "PROTECTED",
    reason: "VOLATILITY_ACTIVE",
    stableCandleCount: 0,
    volatilityRatio: "2",
    natr: "2",
    referenceNatr: "1",
    atr: "1",
  })
  const result = await createGetter({
    state,
    overrides: {
      isMarketPriceFresh: () => false,
      isMarketBookFresh: () => false,
      hasBlockingOpenOrdersForSymbol: () => true,
      isVolatilityProtectionEnabledForSymbol: () => true,
    },
  })()

  assert.equal(result.ok, true)
  assert.deepEqual(result.data.markets[0].blockers, [
    "MARKET_PRICE_STALE",
    "MARKET_BOOK_STALE",
    "STRATEGY_SAFETY_PAUSED",
    "OPERATOR_PAUSED",
    "OPERATOR_BUYS_PAUSED",
    "RECOVERY_MANAGED_PAUSED",
    "ORDER_REPLACEMENT_PENDING",
    "TRAILING_BUY_REPRICE_PENDING",
    "VOLATILITY_PROTECTION_ACTIVE",
    "OPEN_ORDER_OWNERSHIP_BLOCKER",
    "STRATEGY_PAUSE_CANCELLATION_INCOMPLETE",
  ])
  assert.equal(result.data.markets[0].safetyPauseCancellation.status, "INCOMPLETE")
  assert.equal(result.data.markets[0].volatilityProtection.mode, "PROTECTED")
})

nodeTest("does not query open-order ownership for a disabled market", async () => {
  const calls = []
  const result = await createGetter({
    overrides: {
      hasBlockingOpenOrdersForSymbol: ({ symbol }) => {
        calls.push(["open-orders", symbol])
        return true
      },
      isVolatilityProtectionEnabledForSymbol: (symbol) => {
        calls.push(["volatility", symbol])
        return true
      },
    },
  })()

  assert.deepEqual(result.data.markets[1].blockers, ["MARKET_DISABLED"])
  assert.deepEqual(calls, [
    ["open-orders", "ADAUSDT"],
    ["volatility", "ADAUSDT"],
    ["volatility", "DOGEUSDT"],
  ])
})
