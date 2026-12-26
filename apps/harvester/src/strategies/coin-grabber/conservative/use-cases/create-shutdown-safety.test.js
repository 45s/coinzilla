import assert from "node:assert/strict"
import nodeTest from "node:test"

import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { createConservativeShutdownSafety } from "./create-shutdown-safety.js"

const test = (...args) => {
  const [name, ...testArgs] = args
  return nodeTest(`[create-shutdown-safety.test.js] ${name}`, ...testArgs)
}

function createState() {
  const ownershipByClientOrderId = new Map()
  return {
    registry: {
      orders: [],
      getActiveOrders: () => [],
      getOwnership: ({ clientOrderId }) => ownershipByClientOrderId.has(clientOrderId)
        ? ownershipByClientOrderId.get(clientOrderId)
        : { strategyId: StrategyId.COIN_GRABBER },
    },
    ownershipByClientOrderId,
    replacementIntents: new Map(),
    trailingBuyRepriceIntents: new Map(),
    shutdownRecoveryReplanSymbols: new Set(),
    recoveryManagedPausedMarkets: new Set(),
    strategySafetyPauseStatuses: new Map(),
    operatorPausedMarkets: new Set(),
    paused: new Set(),
    durablePausedMarkets: new Set(),
    completedRecoverySellSymbols: new Set(),
    recoveryManagedCancellationClientOrderIds: new Set(),
    unrequestedTerminalOrderClientIds: new Set(),
    deferredEvaluations: new Set(),
  }
}


test("does not let another strategy's unresolved orders block Conservative shutdown", async () => {
  const state = createState()
  const lprBuy = {
    clientOrderId: "lpr-open-buy",
    brokerOrderId: "lpr-broker-buy",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "BTCUSDT" },
  }
  const lprSell = {
    clientOrderId: "lpr-open-sell",
    brokerOrderId: "lpr-broker-sell",
    side: "SELL",
    status: "UNKNOWN",
    market: { symbol: "BTCUSDT" },
  }
  state.registry.orders.push(lprBuy, lprSell)
  state.registry.getActiveOrders = () => [lprBuy, lprSell]
  state.ownershipByClientOrderId.set(lprBuy.clientOrderId, {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    purpose: "ENTRY",
  })
  state.ownershipByClientOrderId.set(lprSell.clientOrderId, {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    purpose: "RECOVERY_SELL",
  })
  const safety = createConservativeShutdownSafety({
    state,
    pairs: { BTCUSDT: { enabled: true } },
    runTransition: ({ task }) => task(),
  })

  safety.beginShutdown()
  const result = await safety.auditShutdownSafety({
    symbol: "BTCUSDT",
    reconciliationComplete: true,
    journalDurable: true,
    coverageResult: {
      ok: true,
      data: {
        covered: true,
        symbols: ["BTCUSDT"],
        findings: [],
      },
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.markets[0].status, "SAFE_TO_SHUTDOWN")
  assert.deepEqual(result.data.markets[0].blockers, [])
  assert.equal(result.data.markets[0].diagnostics.orders.otherStrategyOrderCount, 2)
  assert.deepEqual(result.data.markets[0].diagnostics.orders.otherStrategyIds, [
    StrategyId.LEGACY_POSITION_REDUCER,
  ])
})

test("fails closed when an active canonical order has no verifiable strategy owner", async () => {
  const state = createState()
  const order = {
    clientOrderId: "unattributed-buy",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "BTCUSDT" },
  }
  state.registry.orders.push(order)
  state.registry.getActiveOrders = () => [order]
  state.ownershipByClientOrderId.set(order.clientOrderId, undefined)
  const safety = createConservativeShutdownSafety({
    state,
    pairs: { BTCUSDT: { enabled: true } },
    runTransition: ({ task }) => task(),
  })

  safety.beginShutdown()
  const result = await safety.auditShutdownSafety({
    symbol: "BTCUSDT",
    reconciliationComplete: true,
    journalDurable: true,
    coverageResult: {
      ok: true,
      data: {
        covered: true,
        symbols: ["BTCUSDT"],
        findings: [],
      },
    },
  })

  assert.equal(result.data.markets[0].status, "UNSAFE")
  assert.ok(result.data.markets[0].blockers.includes("ORDER_OWNERSHIP_UNVERIFIED"))
  assert.equal(result.data.markets[0].diagnostics.orders.ownershipUnverifiedActiveOrderCount, 1)
  assert.equal(
    result.data.markets[0].diagnostics.orders.ownershipUnverifiedActiveOrders[0].clientOrderId,
    "unattributed-buy",
  )
})

function createUnsafeMarketDiagnosticState() {
  const state = createState()
  const buyOrder = {
    clientOrderId: "cg-open-buy",
    brokerOrderId: "cg-broker-buy",
    side: "BUY",
    status: "OPEN",
    executedQuantity: { amount: "0.25" },
    remainingQuantity: { amount: "0.75" },
    market: { symbol: "BTCUSDT" },
  }
  const recoverySell = {
    clientOrderId: "cg-open-recovery-sell",
    brokerOrderId: "cg-broker-sell",
    side: "SELL",
    status: "OPEN",
    remainingQuantity: { amount: "0.5" },
    limitPrice: { amount: "14" },
    market: { symbol: "BTCUSDT" },
  }
  state.registry.orders.push(buyOrder, recoverySell)
  state.registry.getActiveOrders = () => [buyOrder, recoverySell]
  state.paused.add("BTCUSDT")
  state.durablePausedMarkets.add("BTCUSDT")
  state.replacementIntents.set("BTCUSDT", { clientOrderId: "replacement-intent-1" })
  state.operatorPausedMarkets.add("BTCUSDT")
  state.strategySafetyPauseStatuses.set("BTCUSDT", {
    symbol: "BTCUSDT",
    reason: "ORDER_SUBMISSION_UNKNOWN",
    status: "INCOMPLETE",
    pauseFactPersisted: true,
    pauseEventPublished: true,
    canceled: 0,
    reconciled: 0,
    unresolvedOrders: [{
      clientOrderId: "cg-open-buy",
      brokerOrderId: "cg-broker-buy",
      status: "OPEN",
    }],
    blockerPersisted: true,
    blockerId: "pause-blocker-1",
    incompleteReasons: ["owned BUY remains unresolved"],
  })
  state.marketPriceEventIds = new Map([["BTCUSDT", 42]])
  state.prices = new Map([["BTCUSDT", {
    price: "13.9",
    timestamp: 1700000000000,
  }]])
  return state
}

function createStaleMarketPriceCoverageResult() {
  return {
    ok: true,
    data: {
      covered: false,
      symbols: ["BTCUSDT"],
      findings: [{
        symbol: "BTCUSDT",
        reason: "STALE_MARKET_PRICE",
        activeQuantity: "1",
        keepQuantity: "0.1",
        sellableQuantity: "0.9",
        outstandingRecoveryAmount: "12.5",
        activeSellCount: 0,
        committedQuantity: "0",
        requiredQuantity: "0.9",
        requiredPrice: "13.9",
      }],
      marketPriceEventIds: { BTCUSDT: 41 },
    },
  }
}

test("captures exact pause, order, transition, coverage and price evidence for an unsafe market", async () => {
  const state = createUnsafeMarketDiagnosticState()
  const safety = createConservativeShutdownSafety({
    state,
    pairs: { BTCUSDT: { enabled: true } },
    runTransition: ({ task }) => task(),
  })
  safety.beginShutdown()
  const result = await safety.auditShutdownSafety({
    symbol: "BTCUSDT",
    reconciliationComplete: false,
    journalDurable: false,
    coverageResult: createStaleMarketPriceCoverageResult(),
    externalBlockers: ["BROKER_HEALTH_UNAVAILABLE"],
  })
  const [{ diagnostics, status }] = result.data.markets

  assert.equal(status, "UNSAFE")
  assert.equal(diagnostics.safetyInputs.shutdownBuyGateActive, true)
  assert.equal(diagnostics.safetyInputs.reconciliationComplete, false)
  assert.equal(diagnostics.safetyInputs.journalDurable, false)
  assert.equal(diagnostics.pause.reason, "ORDER_SUBMISSION_UNKNOWN")
  assert.equal(diagnostics.pause.status, "INCOMPLETE")
  assert.equal(diagnostics.pause.operatorPaused, true)
  assert.equal(diagnostics.pause.unresolvedOrderCount, 1)
  assert.equal(diagnostics.orders.unresolvedOwnedBuyOrders[0].remainingQuantity, "0.75")
  assert.equal(diagnostics.orders.activeOwnedSellCount, 1)
  assert.equal(diagnostics.orders.activeOwnedSellOrders[0].clientOrderId, "cg-open-recovery-sell")
  assert.equal(diagnostics.orders.activeOwnedSellOrders[0].limitPrice, "14")
  assert.equal(diagnostics.pendingTransitions.orderReplacement, true)
  assert.equal(diagnostics.recoverySellCoverage.findings[0].reason, "STALE_MARKET_PRICE")
  assert.equal(diagnostics.recoverySellCoverage.findings[0].activeQuantity, "1")
  assert.equal(diagnostics.recoverySellCoverage.findings[0].keepQuantity, "0.1")
  assert.equal(diagnostics.recoverySellCoverage.findings[0].sellableQuantity, "0.9")
  assert.equal(diagnostics.recoverySellCoverage.findings[0].requiredQuantity, "0.9")
  assert.equal(diagnostics.recoverySellCoverage.marketPriceEventMatches, false)
  assert.equal(diagnostics.marketPrice.available, true)
  assert.equal(diagnostics.marketPrice.price, "13.9")
  assert.equal(diagnostics.marketPrice.timestamp, 1700000000000)
  assert.equal(diagnostics.marketPrice.eventId, 42)
  assert.deepEqual(diagnostics.externalBlockers, ["BROKER_HEALTH_UNAVAILABLE"])
})

test("keeps a hard strategy safety pause as a shutdown blocker", async () => {
  const state = createState()
  state.paused.add("BTCUSDT")
  state.durablePausedMarkets.add("BTCUSDT")
  const safety = createConservativeShutdownSafety({
    state,
    pairs: {
      BTCUSDT: { enabled: true },
    },
    runTransition: ({ task }) => task(),
  })

  safety.beginShutdown()
  const result = await safety.auditShutdownSafety({
    symbol: "BTCUSDT",
    reconciliationComplete: true,
    journalDurable: true,
    coverageResult: {
      ok: true,
      data: {
        covered: true,
        symbols: ["BTCUSDT"],
        findings: [],
      },
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.markets[0].status, "UNSAFE")
  assert.deepEqual(result.data.markets[0].blockers, ["STRATEGY_SAFETY_PAUSED"])
})

test("invalidates recovery coverage when BUY execution evidence changes before the safety marker", async () => {
  const state = createState()
  state.registry.orders.push({
    clientOrderId: "late-buy-fill",
    brokerOrderId: "broker-late-buy-fill",
    side: "BUY",
    status: "FILLED",
    executedQuantity: { amount: "1" },
    remainingQuantity: { amount: "0" },
    market: { symbol: "BTCUSDT" },
  })
  const safety = createConservativeShutdownSafety({
    state,
    pairs: {
      BTCUSDT: { enabled: true },
    },
    runTransition: ({ task }) => task(),
  })

  safety.beginShutdown()
  const result = await safety.auditShutdownSafety({
    symbol: "BTCUSDT",
    reconciliationComplete: true,
    journalDurable: true,
    coverageResult: {
      ok: true,
      data: {
        covered: true,
        buyEvidenceSignature: "stale-buy-evidence",
        symbols: ["BTCUSDT"],
        findings: [],
      },
    },
  })

  assert.equal(result.data.markets[0].status, "UNSAFE")
  assert.ok(
    result.data.markets[0].blockers.includes("LATE_BUY_FILL_INVALIDATED_RECOVERY_COVERAGE"),
  )
})

test("keeps a non-recovery-managed in-memory pause as a shutdown blocker", async () => {
  const state = createState()
  state.paused.add("BTCUSDT")
  const safety = createConservativeShutdownSafety({
    state,
    pairs: {
      BTCUSDT: { enabled: true },
    },
    runTransition: ({ task }) => task(),
  })

  safety.beginShutdown()
  const result = await safety.auditShutdownSafety({
    symbol: "BTCUSDT",
    reconciliationComplete: true,
    journalDurable: true,
    coverageResult: {
      ok: true,
      data: {
        covered: true,
        symbols: ["BTCUSDT"],
        findings: [],
      },
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.markets[0].status, "UNSAFE")
  assert.deepEqual(result.data.markets[0].blockers, ["STRATEGY_SAFETY_PAUSED"])
})

test("keeps a recovery-managed pause unsafe until cancellation facts are resolved", async () => {
  const state = createState()
  state.paused.add("BTCUSDT")
  state.recoveryManagedPausedMarkets.add("BTCUSDT")
  const safety = createConservativeShutdownSafety({
    state,
    pairs: {
      BTCUSDT: { enabled: true },
    },
    runTransition: ({ task }) => task(),
  })

  safety.beginShutdown()
  const result = await safety.auditShutdownSafety({
    symbol: "BTCUSDT",
    reconciliationComplete: true,
    journalDurable: true,
    coverageResult: {
      ok: true,
      data: {
        covered: true,
        symbols: ["BTCUSDT"],
        findings: [],
      },
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.markets[0].status, "UNSAFE")
  assert.deepEqual(result.data.markets[0].blockers, ["RECOVERY_MANAGED_MARKET_PAUSED"])
})

test("does not treat an external/manual open order as a Conservative-owned shutdown blocker", async () => {
  const state = createState()
  const safety = createConservativeShutdownSafety({
    state,
    pairs: {
      BTCUSDT: { enabled: true },
    },
    runTransition: ({ task }) => task(),
    // External-order policy may block new strategy actions, but shutdown
    // ownership rules must not adopt, cancel, or require an external order.
    hasBlockingOpenOrdersForSymbol: () => true,
  })

  safety.beginShutdown()
  const result = await safety.auditShutdownSafety({
    symbol: "BTCUSDT",
    reconciliationComplete: true,
    journalDurable: true,
    coverageResult: {
      ok: true,
      data: {
        covered: true,
        symbols: ["BTCUSDT"],
        findings: [],
      },
    },
  })

  assert.equal(result.ok, true, "Expected result.ok to equal true in \"does not treat an external/manual open order as a Conservative-owned shutdown blocker\".")
  assert.equal(
    result.data.markets[0].status,
    "SAFE_TO_SHUTDOWN",
    "A market with no owned unresolved orders may be safe even when an unrelated manual order remains external.",
  )
})

test("drains in-flight transitions before clearing deferred evaluations for shutdown", async () => {
  const state = createState()
  let releaseTransition
  const transitionGate = new Promise((resolve) => {
    releaseTransition = resolve
  })
  let transitionQueue = Promise.resolve()
  const runTransition = ({ task }) => {
    const result = transitionQueue.then(task)
    transitionQueue = result.catch(() => {})
    return result
  }
  const safety = createConservativeShutdownSafety({
    state,
    pairs: {
      BTCUSDT: { enabled: true },
    },
    runTransition,
  })
  const inFlightTransition = runTransition({
    task: async () => {
      await transitionGate
      state.deferredEvaluations.add("BTCUSDT")
      return { ok: true }
    },
  })

  safety.beginShutdown()
  assert.equal(
    state.shutdownBuyGate,
    true,
    "The BUY gate must close synchronously before the serialized shutdown barrier drains.",
  )
  releaseTransition()
  await inFlightTransition
  await safety.waitForShutdownGate()

  assert.equal(
    state.deferredEvaluations.has("BTCUSDT"),
    false,
    "shutdown must clear deferred work after the transition that could add it has drained",
  )
})


test("allows an open Recovery SELL to remain when canonical coverage is proven", async () => {
  const state = createState()
  const openSell = {
    clientOrderId: "owned-recovery-sell",
    side: "SELL",
    status: "OPEN",
    market: { symbol: "BTCUSDT" },
  }
  state.registry.orders.push(openSell)
  state.registry.getActiveOrders = () => [openSell]
  const safety = createConservativeShutdownSafety({
    state,
    pairs: {
      BTCUSDT: { enabled: true },
    },
    runTransition: ({ task }) => task(),
  })

  safety.beginShutdown()
  const result = await safety.auditShutdownSafety({
    symbol: "BTCUSDT",
    reconciliationComplete: true,
    journalDurable: true,
    coverageResult: {
      ok: true,
      data: {
        covered: true,
        symbols: ["BTCUSDT"],
        findings: [],
      },
    },
  })

  assert.equal(result.data.markets[0].status, "SAFE_TO_SHUTDOWN", "A covered canonical Recovery SELL may remain open after the BUY gate is closed and reconciliation is durable.")
  assert.equal(result.data.markets[0].blockers.includes("OWNED_SELL_ORDER_UNRESOLVED"), false, "SELL terminality is not required when the owning strategy proves live Recovery SELL coverage.")
})


test("treats cancel-pending and submission-unknown BUY states as unresolved", async () => {
  const state = createState()
  state.registry.orders.push(
    {
      clientOrderId: "buy-submission-unknown",
      side: "BUY",
      status: "SUBMISSION_UNKNOWN",
      market: { symbol: "BTCUSDT" },
    },
  )
  state.registry.getActiveOrders = () => []
  const safety = createConservativeShutdownSafety({
    state,
    pairs: { BTCUSDT: { enabled: true } },
    runTransition: ({ task }) => task(),
  })

  safety.beginShutdown()
  const result = await safety.auditShutdownSafety({
    symbol: "BTCUSDT",
    reconciliationComplete: true,
    journalDurable: true,
    coverageResult: {
      ok: true,
      data: {
        covered: true,
        symbols: ["BTCUSDT"],
        findings: [],
      },
    },
  })

  assert.equal(result.data.markets[0].status, "UNSAFE")
  assert.ok(result.data.markets[0].blockers.includes("OWNED_BUY_ORDER_UNRESOLVED"))
})


test("fails closed when Recovery SELL coverage is not proven", async () => {
  const state = createState()
  const openSell = {
    clientOrderId: "owned-recovery-sell",
    side: "SELL",
    status: "OPEN",
    market: { symbol: "BTCUSDT" },
  }
  state.registry.orders.push(openSell)
  state.registry.getActiveOrders = () => [openSell]
  const safety = createConservativeShutdownSafety({
    state,
    pairs: { BTCUSDT: { enabled: true } },
    runTransition: ({ task }) => task(),
  })
  safety.beginShutdown()
  const result = await safety.auditShutdownSafety({
    symbol: "BTCUSDT",
    reconciliationComplete: true,
    journalDurable: true,
    coverageResult: {
      ok: false,
      data: {
        covered: false,
        symbols: ["BTCUSDT"],
        findings: [],
      },
    },
  })
  assert.equal(result.data.markets[0].status, "UNSAFE", "An active SELL without authoritative owner coverage must keep shutdown incomplete.")
  assert.ok(result.data.markets[0].blockers.includes("RECOVERY_SELL_COVERAGE_UNVERIFIED"), "The failure must identify missing Recovery SELL coverage rather than generic SELL terminality.")
})


test("rejects recovery coverage when a later accepted market price event arrives before the safety marker", async () => {
  const state = createState()
  state.marketPriceEventIds = new Map([["BTCUSDT", 42]])
  const safety = createConservativeShutdownSafety({
    state,
    pairs: { BTCUSDT: { enabled: true } },
    runTransition: ({ task }) => task(),
  })

  safety.beginShutdown()
  const result = await safety.auditShutdownSafety({
    symbol: "BTCUSDT",
    reconciliationComplete: true,
    journalDurable: true,
    coverageResult: {
      ok: true,
      data: {
        covered: true,
        marketPriceEventIds: { BTCUSDT: 41 },
        symbols: ["BTCUSDT"],
        findings: [],
      },
    },
  })

  assert.equal(result.data.markets[0].status, "UNSAFE", "A safety marker must not reuse Recovery SELL coverage calculated against an older accepted market price.")
  assert.ok(result.data.markets[0].blockers.includes("LATE_MARKET_PRICE_INVALIDATED_RECOVERY_COVERAGE"), "The blocker must identify the market-price race that invalidated the coverage proof.")
})


test("accepts recovery coverage when the accepted market-price event identity is unchanged", async () => {
  const state = createState()
  state.marketPriceEventIds = new Map([["BTCUSDT", 42]])
  const safety = createConservativeShutdownSafety({
    state,
    pairs: { BTCUSDT: { enabled: true } },
    runTransition: ({ task }) => task(),
  })

  safety.beginShutdown()
  const result = await safety.auditShutdownSafety({
    symbol: "BTCUSDT",
    reconciliationComplete: true,
    journalDurable: true,
    coverageResult: {
      ok: true,
      data: {
        covered: true,
        marketPriceEventIds: { BTCUSDT: 42 },
        symbols: ["BTCUSDT"],
        findings: [],
      },
    },
  })

  assert.equal(result.data.markets[0].status, "SAFE_TO_SHUTDOWN", "The final safety marker may be published when the accepted price event still matches the coverage proof.")
  assert.deepEqual(result.data.markets[0].blockers, [], "Matching price evidence must not add a late-price invalidation blocker.")
})
