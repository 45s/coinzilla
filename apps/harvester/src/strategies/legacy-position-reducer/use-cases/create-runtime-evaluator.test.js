import assert from "node:assert/strict"
import test from "node:test"
import {
  Asset,
  Balance,
  CanonicalOrder,
  Fill,
  Market,
  Money,
  Quantity,
  TradingRules,
} from "@coinzilla/entities"
import { Portfolio } from "../../../domain/portfolio/portfolio.js"
import { OrderRegistry } from "../../../domain/orders/order-registry.js"
import { createOrderOwnership } from "../../../domain/orders/order-ownership.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { assertLegacyPositionReducerCycleState } from "../domain/cycle-state.js"
import {
  createLegacyPosition,
  createLegacyPositionAccounting,
} from "../domain/legacy-position.js"
import { createLegacyPositionReducerAccountingWorkflow } from "./create-accounting-workflow.js"
import { createLegacyPositionReducerRuntimeEvaluator } from "./create-runtime-evaluator.js"

const symbol = "ZROUSDT"
const marketPrice = Object.freeze({
  symbol,
  price: "12.3",
})
const marketMetadata = Object.freeze({
  market: Object.freeze({ symbol }),
  tradingRules: Object.freeze({ constraints: Object.freeze([]) }),
})
const pairConfig = Object.freeze({ minProfit: "0.1" })
const accountSnapshot = Object.freeze({
  balances: Object.freeze([]),
})
const stopState = Object.freeze({
  status: "RUNNING",
  decision: null,
})
const snapshot = Object.freeze({
  cycleState: Object.freeze({
    cycleId: "rs-cycle-1",
    positionId: "rs-position-1",
    status: "ACCUMULATING",
  }),
  recoveryPosition: undefined,
  planInput: Object.freeze({
    recoveryQuantity: "0",
    configuredLegacyQuantity: "0",
    legacyRemainingQuantity: "0",
    verifiedUnreservedLegacyQuantity: "0",
    recoveryCostBasis: "0",
    legacyAverageCost: "0",
    thirdAssetFeeQuoteValue: "0",
  }),
  cumulativeNetSellProceeds: "0",
  pendingBuyCommitment: "0",
  activeOrders: Object.freeze([]),
  lastBuyPrice: undefined,
})

function createRuntimeWorkflow({
  capture,
  portfolio,
  cycleState = snapshot.cycleState,
  activeOrders = snapshot.activeOrders,
  recoveryPosition = snapshot.recoveryPosition,
  getSellPlanPreviewInput = ({ snapshot: currentSnapshot }) => currentSnapshot.planInput,
}) {
  return {
    getPortfolio: () => portfolio,
    getTransitionSnapshot: (input) => {
      capture.snapshotInput = input
      return Object.freeze({
        ...snapshot,
        cycleState,
        activeOrders,
        recoveryPosition,
        stopState: input.stopState,
        strategyStopped: input.strategyStopped,
        buyAdmissionBlocked: input.buyAdmissionBlocked,
        buyAdmissionBlockedReason: input.buyAdmissionBlockedReason,
        sellAdmissionBlocked: input.sellAdmissionBlocked,
        sellAdmissionBlockedReason: input.sellAdmissionBlockedReason,
        marketPaused: input.marketPaused,
        reconciliationComplete: input.reconciliationComplete,
        openOrdersReconciled: input.openOrdersReconciled,
        blockingOpenOrdersPresent: input.blockingOpenOrdersPresent,
        marketPriceFresh: input.marketPriceFresh,
        requiresReconciliation: input.requiresReconciliation,
        safetyHaltRequired: input.safetyHaltRequired,
        accountingFailed: input.accountingFailed,
        reconciliationBlockers: input.reconciliationBlockers,
        readinessBlockers: input.readinessBlockers,
      })
    },
    getSellPlanPreviewInput,
  }
}

function createDefaultBuyDecisionEvaluator({ capture }) {
  return (input) => {
    capture.buyDecisionInput = input
    return Object.freeze({
      decision: Object.freeze({
        outcome: "WAIT",
        reasonCode: "TEST_WAIT",
        explanation: "No action in runtime wrapper test",
      }),
    })
  }
}

function createRuntimeEvaluator({
  capture,
  stopStateOverride,
  buyAdmissionBlocked,
  buyAdmissionBlockedReason,
  sellAdmissionBlocked,
  sellAdmissionBlockedReason,
  isMarketPriceFresh,
  isStopping,
  hasBlockingOpenOrdersForSymbol,
  legacyPositionReducerPairs,
  logger,
  portfolio,
  getPortfolio,
  getLegacyPositionReducerMarketMetadata = async () => marketMetadata,
  getAccountSnapshot = async () => accountSnapshot,
  evaluateSellDecision,
  evaluateBuyDecision,
  cycleState,
  activeOrders,
  recoveryPosition,
  getSellPlanPreviewInput,
  submitOrder,
}) {
  return createLegacyPositionReducerRuntimeEvaluator({
    legacyPositionReducerWorkflow: createRuntimeWorkflow({
      capture,
      portfolio,
      cycleState,
      activeOrders,
      recoveryPosition,
      getSellPlanPreviewInput,
    }),
    legacyPositionReducerStopWorkflow: {
      getState: () => stopStateOverride,
      isBuyAdmissionBlocked: () => buyAdmissionBlocked,
      getBuyAdmissionBlockReason: () => buyAdmissionBlockedReason,
      isSellAdmissionBlocked: () => sellAdmissionBlocked,
      getSellAdmissionBlockReason: () => sellAdmissionBlockedReason,
    },
    legacyPositionReducerPairs,
    getLegacyPositionReducerMarketMetadata,
    getAccountSnapshot,
    isMarketPriceFresh,
    isStopping,
    hasBlockingOpenOrdersForSymbol,
    submitOrder: submitOrder ?? (async () => Object.freeze({
      ok: true,
      data: Object.freeze({ submitted: true }),
    })),
    logger,
    getPortfolio,
    evaluateBuyDecision: evaluateBuyDecision ?? createDefaultBuyDecisionEvaluator({
      capture,
    }),
    evaluateSellDecision,
  })
}

function createRuntimeState({ stateOverrides }) {
  return {
    prices: new Map([[symbol, marketPrice]]),
    paused: new Set(),
    durablePausedMarkets: new Set(),
    operatorPausedMarkets: new Set(),
    ...stateOverrides,
  }
}

function createRuntime({
  stateOverrides = {},
  stopStateOverride = stopState,
  buyAdmissionBlocked = false,
  buyAdmissionBlockedReason = null,
  sellAdmissionBlocked = false,
  sellAdmissionBlockedReason = null,
  isMarketPriceFresh = () => true,
  isStopping = () => false,
  hasBlockingOpenOrdersForSymbol = () => false,
  legacyPositionReducerPairs = { [symbol]: pairConfig },
  logger,
  getLegacyPositionReducerMarketMetadata,
  getAccountSnapshot,
  evaluateSellDecision,
  evaluateBuyDecision,
  cycleState,
  activeOrders,
  recoveryPosition,
  getSellPlanPreviewInput,
  submitOrder,
  portfolioOverride,
} = {}) {
  const capture = {}
  const portfolio = portfolioOverride ?? new Portfolio()
  const state = createRuntimeState({ stateOverrides })
  const evaluate = createRuntimeEvaluator({
    capture,
    stopStateOverride,
    buyAdmissionBlocked,
    buyAdmissionBlockedReason,
    sellAdmissionBlocked,
    sellAdmissionBlockedReason,
    isMarketPriceFresh,
    isStopping,
    hasBlockingOpenOrdersForSymbol,
    legacyPositionReducerPairs,
    logger,
    portfolio,
    getPortfolio: () => portfolio,
    getLegacyPositionReducerMarketMetadata,
    getAccountSnapshot,
    evaluateSellDecision,
    evaluateBuyDecision,
    cycleState,
    activeOrders,
    recoveryPosition,
    getSellPlanPreviewInput,
    submitOrder,
  })
  return {
    evaluate,
    input: {
      symbol,
      state,
    },
    getSnapshotInput: () => capture.snapshotInput,
    getBuyDecisionInput: () => capture.buyDecisionInput,
  }
}

test("logs the final account-safety deferral instead of the stale BUY eligibility reason", async () => {
  const records = []
  const runtime = createRuntime({
    logger: { debug: (record) => records.push(record) },
    evaluateBuyDecision: () => ({
      decision: {
        outcome: "SUBMIT",
        reasonCode: "BUY_TRANCHE_ELIGIBLE",
        explanation: "REASON: The original BUY policy decision was eligible.",
      },
      action: {
        side: "BUY",
        type: "LIMIT",
        quantity: "1",
        price: "12.3",
      },
    }),
    submitOrder: async () => ({
      ok: true,
      data: {
        submitted: false,
        deferred: true,
        reasonCode: "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
        reason: "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
        explanation: "REASON: BUY submission blocked by account safety rule USER_DATA_RECONCILIATION_REQUIRED (blockerId=account-blocker-1); account-level safety admission is closed.",
        decision: {
          outcome: "SUBMIT",
          reasonCode: "BUY_TRANCHE_ELIGIBLE",
          explanation: "REASON: The original BUY policy decision was eligible.",
        },
      },
    }),
  })

  await runtime.evaluate(runtime.input)
  const result = records.find((record) =>
    record.message === "LPR_ORDER_TRACE runtime.transition.result")

  assert.equal(result.reasonCode, "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
    "The final account-wide gate reason must override the earlier BUY policy reason.")
  assert.equal(result.reason,
    "REASON: BUY submission blocked by account safety rule USER_DATA_RECONCILIATION_REQUIRED (blockerId=account-blocker-1); account-level safety admission is closed.",
    "The runtime result must preserve the exact account blocker predicate and identity.")
  assert.equal(result.policyReasonCode, "BUY_TRANCHE_ELIGIBLE",
    "The original policy reason remains available separately from the final execution gate.")
  assert.equal(result.policyReason,
    "REASON: The original BUY policy decision was eligible.",
    "The original policy explanation must not be lost when the final gate overrides the primary reason.")
})

test("logs the production Legacy Position Reducer snapshot before policy evaluation", async () => {
  const records = []
  const runtime = createRuntime({
    logger: { debug: (record) => records.push(record) },
  })
  await runtime.evaluate({
    ...runtime.input,
    marketEventId: "market-event-runtime-1",
  })
  const diagnostic = records.find((record) =>
    record.message === "LPR_ORDER_TRACE runtime.snapshot")

  assert.ok(diagnostic, "The runtime must emit a structured snapshot diagnostic.")
  assert.equal(diagnostic.symbol, symbol)
  assert.equal(diagnostic.marketEventId, "market-event-runtime-1")
  assert.equal(diagnostic.strategyId, "legacy-position-reducer")
  assert.equal(diagnostic.cycleState.status, "ACCUMULATING")
  assert.equal(diagnostic.recoveryPosition, null)
  assert.equal(diagnostic.portfolioStateShared, true)
  assert.equal(diagnostic.portfolioPositionCount, 0)
  assert.equal(diagnostic.canonicalPortfolioPositionCount, 0)
  assert.equal(diagnostic.activeOrders.length, 0)
  assert.equal(diagnostic.marketPaused, false)
  assert.equal(diagnostic.reconciliationComplete, true)
  assert.equal(diagnostic.readiness.openOrdersReconciled, true)
  assert.equal(diagnostic.readiness.marketPriceFresh, true)
  assert.deepEqual(diagnostic.readiness.reconciliationBlockers, [])
})

const EXPECTED_LPR_RECONCILIATION_BLOCKERS = [
  "BLOCKING_OPEN_ORDERS",
  "RECONCILIATION_REQUIRED",
  "SAFETY_HALT_REQUIRED",
  "ACCOUNTING_FAILED",
]

async function getLprRuntimeSnapshotDiagnostic(options = {}) {
  const records = []
  const runtime = createRuntime({
    logger: { debug: (record) => records.push(record) },
    ...options,
  })
  await runtime.evaluate(runtime.input)
  return records.find((record) =>
    record.message === "LPR_ORDER_TRACE runtime.snapshot")
}

function assertLprReadinessBlockers({ diagnostic } = {}) {
  assert.deepEqual(diagnostic.readiness.reconciliationBlockers, EXPECTED_LPR_RECONCILIATION_BLOCKERS)
  assert.deepEqual(diagnostic.readiness.readinessBlockers, EXPECTED_LPR_RECONCILIATION_BLOCKERS)
  assert.equal(diagnostic.readiness.blockingOpenOrdersPresent, true)
  assert.equal(diagnostic.readiness.marketPriceFresh, true)
}

test("runtime snapshot diagnostics preserve malformed active-order evidence without throwing", async () => {
  const records = []
  const runtime = createRuntime({
    logger: { debug: (record) => records.push(record) },
    activeOrders: null,
  })

  const result = await runtime.evaluate(runtime.input)

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /activeOrders must be an array/)
  const diagnostic = records.find((record) =>
    record.message === "LPR_ORDER_TRACE runtime.snapshot")
  assert.ok(diagnostic, "Malformed snapshot evidence must be logged before validation.")
  assert.deepEqual(diagnostic.activeOrders, [])
  assert.equal(diagnostic.activeOrdersValid, false)
  assert.equal(diagnostic.activeOrderCount, null)
})

test("runtime snapshot diagnostics preserve malformed active-order entries without throwing", async () => {
  const records = []
  const runtime = createRuntime({
    logger: { debug: (record) => records.push(record) },
    activeOrders: [null],
  })

  const result = await runtime.evaluate(runtime.input)

  assert.equal(result.ok, false)
  const diagnostic = records.find((record) =>
    record.message === "LPR_ORDER_TRACE runtime.snapshot")
  assert.ok(diagnostic, "Malformed order evidence must not prevent the runtime snapshot trace.")
  assert.deepEqual(diagnostic.activeOrders, [{
    invalidEntry: true,
    entryType: "null",
  }])
  assert.ok(records.some((record) =>
    record.message === "LPR_ORDER_TRACE snapshot.input"),
  "The raw transition snapshot must still be logged before policy validation.")
})

test("logs every exact reconciliation blocker before LPR BUY policy evaluation", async () => {
  const diagnostic = await getLprRuntimeSnapshotDiagnostic({
    hasBlockingOpenOrdersForSymbol: () => true,
    isMarketPriceFresh: () => true,
    stateOverrides: {
      requiresReconciliation: true,
      safetyHaltRequired: true,
      accountingFailed: true,
    },
  })

  assert.equal(diagnostic.reconciliationComplete, false)
  assertLprReadinessBlockers({ diagnostic })
})

function createPopulatedRuntimeDiagnosticsFixture() {
  const portfolio = {
    positions: [{
      value: {
        quantity: { amount: "3" },
        spent: "12",
        quoteNetCashFlow: undefined,
      },
    }],
  }
  const activeOrders = [
    {
      clientOrderId: "rs-sell-1",
      side: "SELL",
      status: "OPEN",
      executedQuantity: { amount: "1" },
      rawPayload: { apiKey: "must-not-appear" },
    },
    {
      clientOrderId: "rs-buy-1",
      side: "BUY",
      status: "PARTIALLY_FILLED",
      executedQuantity: "2",
    },
    {
      clientOrderId: "rs-sell-2",
      side: "SELL",
      status: "OPEN",
    },
  ]
  return {
    portfolio,
    activeOrders,
    recoveryPosition: {
      value: {
        quantity: { amount: "3" },
        spent: "12",
        quoteNetCashFlow: undefined,
      },
    },
  }
}

test("logs populated portfolio and active-order diagnostics", async () => {
  const records = []
  const fixture = createPopulatedRuntimeDiagnosticsFixture()
  const runtime = createRuntime({
    logger: { debug: (record) => records.push(record) },
    portfolioOverride: fixture.portfolio,
    activeOrders: fixture.activeOrders,
    recoveryPosition: fixture.recoveryPosition,
  })

  await runtime.evaluate(runtime.input)

  const diagnostic = records.find((record) =>
    record.message === "LPR_ORDER_TRACE runtime.snapshot")
  assert.deepEqual(diagnostic.recoveryPosition, {
    quantity: "3",
    spent: "12",
    quoteNetCashFlow: null,
  })
  assert.deepEqual(diagnostic.activeOrders, [
    {
      clientOrderId: "rs-sell-1",
      side: "SELL",
      status: "OPEN",
      executedQuantity: "1",
    },
    {
      clientOrderId: "rs-buy-1",
      side: "BUY",
      status: "PARTIALLY_FILLED",
      executedQuantity: "2",
    },
    {
      clientOrderId: "rs-sell-2",
      side: "SELL",
      status: "OPEN",
      executedQuantity: null,
    },
  ])
  assert.equal(diagnostic.portfolioPositionCount, 1)
  assert.equal(diagnostic.canonicalPortfolioPositionCount, 1)
  assert.equal(diagnostic.activeOrderCount, 3)
  assert.equal(diagnostic.portfolioPositions, undefined)
  assert.equal(diagnostic.canonicalPortfolioPositions, undefined)
  assert.equal(JSON.stringify(diagnostic).includes("must-not-appear"), false,
    "Runtime diagnostics must not expose arbitrary portfolio or broker payload fields.")
})

test("emits runtime DEBUG traces without the legacy diagnostic flag", async () => {
  const debugRecords = []
  const runtime = createRuntime({
    logger: { debug: (record) => debugRecords.push(record) },
  })

  const result = await runtime.evaluate(runtime.input)

  assert.equal(result.ok, true, "Diagnostics must not change runtime evaluation.")
  assert.ok(debugRecords.some((record) => record.message === "LPR_ORDER_TRACE runtime.snapshot"),
    "The production LPR runtime snapshot must always be recorded at DEBUG.")
})


test("recognizes local, durable and operator market pause sources", async () => {
  const pauseStates = [
    { paused: new Set([symbol]) },
    { durablePausedMarkets: new Set([symbol]) },
    { operatorPausedMarkets: new Set([symbol]) },
  ]
  for (const stateOverrides of pauseStates) {
    const runtime = createRuntime({ stateOverrides })
    await runtime.evaluate(runtime.input)
    assert.equal(runtime.getSnapshotInput().marketPaused, true)
  }
})

test("builds the runtime snapshot from canonical market, account and stop state", async () => {
  const runtime = createRuntime()
  const result = await runtime.evaluate(runtime.input)
  const snapshotInput = runtime.getSnapshotInput()

  assert.equal(result.ok, true, "The runtime evaluator must return the shared result contract.")
  assert.equal(result.data.decision.outcome, "WAIT", "The runtime wrapper must preserve the pure BUY policy decision.")
  assert.equal(snapshotInput.marketMetadata, marketMetadata,
    "The runtime snapshot must use the configured canonical market metadata.")
  assert.equal(snapshotInput.pairConfig, pairConfig,
    "The runtime snapshot must preserve the configured Legacy Position Reducer pair policy.")
  assert.equal(snapshotInput.accountSnapshot, accountSnapshot,
    "The runtime snapshot must use the authoritative account-balance snapshot.")
  assert.equal(snapshotInput.strategyStopped, false,
    "A running process must not be marked stopped by account-admission state.")
  assert.equal(snapshotInput.marketPaused, false,
    "An unpaused market must remain eligible for runtime evaluation.")
  assert.equal(snapshotInput.reconciliationComplete, true,
    "Fresh market data and no blockers must produce a reconciled snapshot.")
  assert.equal(snapshotInput.stopState, stopState,
    "The runtime snapshot must carry the canonical account STOP state.")
  assert.equal(snapshotInput.buyAdmissionBlocked, false,
    "A RUNNING STOP state and clear admission latch must allow BUY admission.")
  assert.equal(snapshotInput.sellAdmissionBlocked, false,
    "A clear STOP persistence boundary must not block an otherwise eligible SELL.")
})

test("does not submit when an owned active order is awaiting reconciliation", async () => {
  let checkedSymbol
  let checkedStrategyId
  const runtime = createRuntime({
    hasBlockingOpenOrdersForSymbol: ({ symbol: requestedSymbol, strategyId }) => {
      checkedSymbol = requestedSymbol
      checkedStrategyId = strategyId
      return true
    },
  })
  const result = await runtime.evaluate(runtime.input)
  const snapshotInput = runtime.getSnapshotInput()

  assert.equal(result.ok, true, "An unresolved owned order must produce a safe evaluation result.")
  assert.equal(result.data.decision.outcome, "WAIT",
    "A new LPR order must not be submitted while an owned active order is awaiting reconciliation.")
  assert.equal(checkedSymbol, symbol,
    "The runtime must check unresolved owned orders for the exact market being evaluated.")
  assert.equal(checkedStrategyId, StrategyId.LEGACY_POSITION_REDUCER,
    "The LPR runtime must select the LPR-specific external-order policy instead of inheriting the Conservative policy.")
  assert.equal(snapshotInput.strategyStopped, false)
  assert.equal(snapshotInput.marketPaused, false)
  assert.equal(snapshotInput.reconciliationComplete, false)
})

test("blocks new BUY admission while explaining the active STOP gate", async () => {
  const records = []
  const runtime = createRuntime({
    logger: { debug: (record) => records.push(record) },
    buyAdmissionBlocked: true,
    buyAdmissionBlockedReason: "REASON: The STOP blocker was resolved, but a controlled restart is required before new BUY or SELL orders can be admitted.",
    stopStateOverride: Object.freeze({
      status: "CLEAR",
      decision: null,
    }),
  })
  const result = await runtime.evaluate(runtime.input)
  const snapshotInput = runtime.getSnapshotInput()

  assert.equal(result.ok, true, "A BUY-blocked runtime snapshot must remain a successful evaluation result.")
  assert.equal(result.data.decision.outcome, "WAIT", "The BUY policy must not create an action.")
  assert.equal(snapshotInput.strategyStopped, false,
    "Account STOP must not mark the whole strategy runtime as shut down.")
  assert.equal(snapshotInput.buyAdmissionBlocked, true,
    "An LPR STOP must block new BUY spending.")
  assert.equal(snapshotInput.sellAdmissionBlocked, false,
    "A durable LPR STOP must leave the first recovery SELL independently eligible.")
  assert.equal(runtime.getBuyDecisionInput().strategyStopped, true,
    "The BUY policy must receive the admission gate without globally stopping the runtime.")
  const snapshotTrace = records.find((record) =>
    record.message === "LPR_ORDER_TRACE runtime.snapshot")
  assert.equal(snapshotTrace.reasonCode, "BUY_ADMISSION_BLOCKED")
  assert.equal(snapshotTrace.reason,
    "REASON: The STOP blocker was resolved, but a controlled restart is required before new BUY or SELL orders can be admitted.")
  assert.equal(snapshotTrace.readiness.buyAdmissionBlockedReason,
    "REASON: The STOP blocker was resolved, but a controlled restart is required before new BUY or SELL orders can be admitted.",
    "The runtime snapshot must explain why BUY admission is blocked.")
})

test("keeps an independent SELL blocker separate from the durable BUY STOP reason", async () => {
  const records = []
  const runtime = createRuntime({
    logger: { debug: (record) => records.push(record) },
    buyAdmissionBlocked: true,
    buyAdmissionBlockedReason: "The durable STOP blocks new BUY admission.",
    sellAdmissionBlocked: true,
    sellAdmissionBlockedReason: "REASON: SELL admission is blocked by unresolved owned-order reconciliation.",
    stopStateOverride: Object.freeze({
      status: "STOPPED",
      decision: Object.freeze({
        reasonCode: "OPERATOR_STOP",
        explanation: "REASON: The operator STOP blocks new BUY spending.",
      }),
    }),
  })

  await runtime.evaluate(runtime.input)
  const snapshotTrace = records.find((record) =>
    record.message === "LPR_ORDER_TRACE runtime.snapshot")

  assert.equal(snapshotTrace.readiness.buyAdmissionBlockedReason,
    "REASON: The operator STOP blocks new BUY spending.")
  assert.equal(snapshotTrace.readiness.sellAdmissionBlockedReason,
    "REASON: SELL admission is blocked by unresolved owned-order reconciliation.",
    "A durable BUY STOP must not hide the independent reason that SELL admission is blocked.")
})

test("skips evaluation when market price is missing or stale", async () => {
  const staleRuntime = createRuntime({
    isMarketPriceFresh: () => false,
  })
  const staleResult = await staleRuntime.evaluate(staleRuntime.input)
  assert.equal(staleResult.ok, true)
  assert.equal(staleResult.data.skipped, true)
  assert.equal(staleResult.data.reasonCode, "MARKET_PRICE_NOT_FRESH")
  assert.equal(staleResult.data.reason,
    "REASON: No LPR decision was made because the current market price is missing or stale.")
  assert.equal(staleRuntime.getSnapshotInput(), undefined)

  const missingPriceRuntime = createRuntime({
    stateOverrides: { prices: new Map() },
  })
  const missingPriceResult = await missingPriceRuntime.evaluate(missingPriceRuntime.input)
  assert.equal(missingPriceResult.ok, true)
  assert.equal(missingPriceResult.data.skipped, true)
  assert.equal(missingPriceRuntime.getSnapshotInput(), undefined)
})

test("skips symbols without an enabled Legacy Position Reducer pair", async () => {
  const runtime = createRuntime({
    legacyPositionReducerPairs: {},
  })
  const result = await runtime.evaluate(runtime.input)

  assert.equal(result.ok, true)
  assert.equal(result.data.skipped, true)
  assert.equal(result.data.reasonCode, "LPR_PAIR_NOT_CONFIGURED")
  assert.equal(result.data.reason, `REASON: No LPR pair configuration exists for ${symbol}.`)
  assert.equal(runtime.getSnapshotInput(), undefined)
})


test("previews the current mixed SELL plan without submitting an order", async () => {
  const expectedDecision = Object.freeze({
    decision: Object.freeze({ outcome: "SUBMIT" }),
    orderIntent: Object.freeze({
      side: "SELL",
      type: "LIMIT_MAKER",
      price: "12.3",
      quantity: "1",
    }),
  })
  let capturedDecisionInput
  const runtime = createRuntime({
    evaluateSellDecision: (input) => {
      capturedDecisionInput = input
      return expectedDecision
    },
  })

  const result = await runtime.evaluate.getSellPlan(runtime.input)

  assert.equal(result.ok, true)
  assert.equal(result.data.sellDecision, expectedDecision)
  assert.equal(capturedDecisionInput.cycleState.status, "ACCUMULATING")
  assert.equal(capturedDecisionInput.planInput, snapshot.planInput)
})

test("previews an active SELL using a valid hypothetical accumulating cycle without mutating the submitted cycle", async () => {
  const submittedCycleState = Object.freeze({
    cycleId: "rs-cycle-1",
    positionId: "rs-position-1",
    status: "SELL_SUBMITTED",
    sellOrderIdentity: Object.freeze({
      clientOrderId: "rs-sell-1",
      brokerOrderId: "broker-rs-sell-1",
    }),
    terminalOrderStatus: null,
    terminalReconciled: false,
    profitabilityEligible: null,
  })
  let capturedCycleState
  const expectedDecision = Object.freeze({
    decision: Object.freeze({
      outcome: "SUBMIT",
      reasonCode: "TEST_PREVIEW_SUBMIT",
    }),
    orderIntent: Object.freeze({
      side: "SELL",
      type: "LIMIT_MAKER",
      price: "12.3",
      quantity: "1",
    }),
  })
  const runtime = createRuntime({
    cycleState: submittedCycleState,
    evaluateSellDecision: (input) => {
      capturedCycleState = input.cycleState
      assertLegacyPositionReducerCycleState({ state: input.cycleState })
      return expectedDecision
    },
  })

  const result = await runtime.evaluate.getSellPlan(runtime.input)

  assert.equal(result.ok, true,
    result.errors?.[0]?.message ?? "The preview must calculate against a valid hypothetical accumulating cycle.")
  assert.equal(result.data.sellDecision, expectedDecision,
    "The pure preview must preserve the eligible SELL decision.")
  assert.equal(capturedCycleState.status, "ACCUMULATING",
    "The preview must calculate as though the prior SELL is terminally released.")
  assert.equal(capturedCycleState.sellOrderIdentity, null,
    "The preview must not carry the previous active SELL identity into the hypothetical accumulation state.")
  assert.equal(capturedCycleState.terminalOrderStatus, null,
    "The hypothetical preview cycle must clear terminal order status.")
  assert.equal(capturedCycleState.terminalReconciled, false,
    "The hypothetical preview cycle must restore the pre-submission reconciliation invariant.")
  assert.equal(capturedCycleState.profitabilityEligible, null,
    "The hypothetical preview cycle must clear prior terminal profitability.")
  assert.equal(submittedCycleState.status, "SELL_SUBMITTED",
    "The real submitted cycle state must remain unchanged during pure preview.")
  assert.equal(submittedCycleState.sellOrderIdentity.clientOrderId, "rs-sell-1",
    "The real SELL reservation identity must remain intact until cancellation is authoritatively reconciled.")
})

test("preserves a missing cycle state in the hypothetical SELL-plan preview", async () => {
  let capturedCycleState = "not-called"
  const expectedDecision = {
    decision: {
      outcome: "SUBMIT",
      reasonCode: "TEST_PREVIEW_SUBMIT",
    },
    orderIntent: {
      side: "SELL",
      type: "LIMIT_MAKER",
      price: "12.3",
      quantity: "1",
    },
  }
  const runtime = createRuntime({
    cycleState: null,
    evaluateSellDecision: (input) => {
      capturedCycleState = input.cycleState
      return expectedDecision
    },
  })

  const result = await runtime.evaluate.getSellPlan(runtime.input)

  assert.equal(result.ok, true)
  assert.equal(result.data.sellDecision, expectedDecision)
  assert.equal(capturedCycleState, null)
})

test("previews an accumulating SELL plan when the workflow has no reservation preview adapter", async () => {
  let capturedPlanInput
  const runtime = createRuntime({
    getSellPlanPreviewInput: null,
    evaluateSellDecision: (input) => {
      capturedPlanInput = input.planInput
      return {
        decision: {
          outcome: "WAIT",
          reasonCode: "TEST_PREVIEW_WAIT",
        },
      }
    },
  })

  const result = await runtime.evaluate.getSellPlan(runtime.input)

  assert.equal(result.ok, true,
    "A cycle without an active SELL identity may use its immutable snapshot plan for hypothetical preview.")
  assert.equal(capturedPlanInput, snapshot.planInput,
    "The fallback preview must use the authoritative snapshot plan without mutating the persisted cycle.")
})

test("sell-plan preview fails closed when the pair configuration or market metadata is missing", async () => {
  const missingPairRuntime = createRuntime({
    legacyPositionReducerPairs: {},
  })
  const missingPairResult = await missingPairRuntime.evaluate.getSellPlan(missingPairRuntime.input)
  assert.equal(missingPairResult.ok, false)

  const missingMetadataRuntime = createRuntime({
    getLegacyPositionReducerMarketMetadata: async () => undefined,
  })
  const missingMetadataResult = await missingMetadataRuntime.evaluate.getSellPlan(missingMetadataRuntime.input)
  assert.equal(missingMetadataResult.ok, false)
})

test("sell-plan preview returns a failed result when authoritative account snapshot retrieval throws", async () => {
  const runtime = createRuntime({
    getAccountSnapshot: async () => {
      throw new Error("account snapshot unavailable")
    },
  })

  const result = await runtime.evaluate.getSellPlan(runtime.input)

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].message, "account snapshot unavailable")
})

function createRuntimeLifecycleMarket() {
  const baseAsset = new Asset({
    id: "binance:ZRO",
    code: "ZRO",
  })
  const quoteAsset = new Asset({
    id: "binance:USDT",
    code: "USDT",
  })
  const market = new Market({
    venue: "binance",
    symbol,
    baseAsset,
    quoteAsset,
  })
  return {
    baseAsset,
    quoteAsset,
    market,
  }
}

function createRuntimeLifecycleBuyOrder({ market, baseAsset, quoteAsset } = {}) {
  return new CanonicalOrder({
    clientOrderId: "rs-buy-1",
    brokerOrderId: "broker-rs-buy-1",
    market,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "2",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "5.01",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "5.01",
      asset: baseAsset,
    }),
    status: "FILLED",
    createdAt: 1,
    acknowledgedAt: 2,
    updatedAt: 3,
    completedAt: 3,
  })
}

function createRuntimeLifecycleBuyOwnership({ buyOrder } = {}) {
  return createOrderOwnership({
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "rs-position-1",
      purpose: "RECOVERY_BUY",
      cycleId: "rs-cycle-1",
    },
    clientOrderId: buyOrder.clientOrderId,
    brokerOrderId: buyOrder.brokerOrderId,
  })
}

function createRuntimeLifecycleBuyFill({ buyOrder, market, baseAsset, quoteAsset } = {}) {
  return new Fill({
    tradeId: "rs-buy-fill-1",
    brokerOrderId: buyOrder.brokerOrderId,
    clientOrderId: buyOrder.clientOrderId,
    market,
    side: "BUY",
    price: new Money({
      amount: "2",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "5.01",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "10.02",
      asset: quoteAsset,
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

function createRuntimeLifecycleWorkflow({ buyOrder, buyOwnership, market } = {}) {
  return createLegacyPositionReducerAccountingWorkflow({
    initialPortfolio: new Portfolio(),
    initialOrderRegistry: new OrderRegistry({
      orders: [buyOrder],
      ownerships: [buyOwnership],
    }),
    initialLegacyPositions: [{
      market,
      position: createLegacyPosition({
        invested: "100",
        quantity: "50",
      }),
      accounting: createLegacyPositionAccounting(),
    }],
    createCycleId: () => "rs-cycle-2",
  })
}

function createRuntimeLifecycleMarketMetadata({ market, quoteAsset } = {}) {
  return {
    market,
    orderType: "LIMIT_MAKER",
    supportedOrderTypes: ["LIMIT_MAKER", "LIMIT"],
    tradingRules: new TradingRules({
      market,
      constraints: [{
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: new Money({
          amount: "0.1",
          asset: quoteAsset,
        }),
      }],
    }),
  }
}

function createRuntimeLifecycleAccountSnapshot({ baseAsset } = {}) {
  return {
    balances: [new Balance({
      free: new Quantity({
        amount: "55.01",
        asset: baseAsset,
      }),
      locked: new Quantity({
        amount: "0",
        asset: baseAsset,
      }),
    })],
  }
}

function createRuntimeLifecycleSellOrder({ action, market, baseAsset, quoteAsset } = {}) {
  return new CanonicalOrder({
    clientOrderId: "rs-sell-1",
    market,
    side: "SELL",
    type: action.type,
    limitPrice: new Money({
      amount: action.price,
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: action.quantity,
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "PENDING",
    createdAt: 4,
    updatedAt: 4,
  })
}

function createRuntimeLifecycleSellOwnership({ action, order } = {}) {
  return createOrderOwnership({
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: action.positionId,
      purpose: action.purpose,
      cycleId: action.cycleId,
    },
    clientOrderId: order.clientOrderId,
  })
}

function createRuntimeLifecycleSubmitter({ workflow, market, baseAsset, quoteAsset, metrics } = {}) {
  return async ({ action }) => {
    metrics.submitCalls += 1
    metrics.submittedAction = action
    const order = createRuntimeLifecycleSellOrder({
      action,
      market,
      baseAsset,
      quoteAsset,
    })
    const ownership = createRuntimeLifecycleSellOwnership({
      action,
      order,
    })
    const reserved = await workflow.reserveSellCycle({
      order,
      ownership,
      durableIntent: true,
      sellPlan: action.plan,
    })
    assert.equal(reserved.ok, true,
      reserved.errors?.[0]?.message ?? "The sole SELL cycle must be durably reserved before registration.")
    workflow.getExecutionCallbacks().onPendingOrder({
      order,
      ownership,
    })
    return {
      ok: true,
      data: { submitted: true },
    }
  }
}

function createRuntimeLifecycleSellDecision({ metrics } = {}) {
  metrics.sellEvaluations += 1
  return {
    stopState,
    decision: {
      outcome: "SUBMIT",
      reasonCode: "RS_SELL_PROFITABILITY_AND_FILTERS_PASSED",
      explanation: "Test confirms the production transition composition submits its owned SELL.",
    },
    orderIntent: {
      side: "SELL",
      type: "LIMIT_MAKER",
      quantity: "5.02",
      plan: {
        price: "2",
        quantity: "5.02",
        recoverySellQuantity: "5.01",
        legacySellQuantity: "0.01",
      },
    },
  }
}

function createRuntimeLifecycleEvaluator({ workflow, market, baseAsset, quoteAsset, metrics } = {}) {
  const metadata = createRuntimeLifecycleMarketMetadata({
    market,
    quoteAsset,
  })
  const accountSnapshotForRuntime = createRuntimeLifecycleAccountSnapshot({ baseAsset })
  return createLegacyPositionReducerRuntimeEvaluator({
    legacyPositionReducerWorkflow: workflow,
    legacyPositionReducerStopWorkflow: {
      getState: () => stopState,
      isBuyAdmissionBlocked: () => false,
      isSellAdmissionBlocked: () => false,
    },
    legacyPositionReducerPairs: {
      [symbol]: {
        sellQuantity: "0.01",
        minProfit: "0.1",
        thirdAssetFeeQuoteValue: "0",
      },
    },
    getLegacyPositionReducerMarketMetadata: async () => metadata,
    getAccountSnapshot: async () => accountSnapshotForRuntime,
    isMarketPriceFresh: () => true,
    isStopping: () => false,
    hasBlockingOpenOrdersForSymbol: () => false,
    evaluateSellDecision: () => createRuntimeLifecycleSellDecision({ metrics }),
    evaluateBuyDecision: () => ({
      decision: {
        outcome: "WAIT",
        reasonCode: "RS_WAITING_FOR_ORDER_RECONCILIATION",
        explanation: "No second BUY may be submitted while the sole SELL is active.",
      },
    }),
    submitOrder: createRuntimeLifecycleSubmitter({
      workflow,
      market,
      baseAsset,
      quoteAsset,
      metrics,
    }),
  })
}

async function createRuntimeLifecycleFixture() {
  const assets = createRuntimeLifecycleMarket()
  const buyOrder = createRuntimeLifecycleBuyOrder(assets)
  const buyOwnership = createRuntimeLifecycleBuyOwnership({ buyOrder })
  const workflow = createRuntimeLifecycleWorkflow({
    buyOrder,
    buyOwnership,
    market: assets.market,
  })
  const buyResult = await workflow.applyBuyFill({
    fill: createRuntimeLifecycleBuyFill({
      buyOrder,
      ...assets,
    }),
  })
  assert.equal(buyResult.ok, true,
    buyResult.errors?.[0]?.message ?? "The canonical recovery BUY fill must be applied.")
  assert.equal(workflow.getBuyExecutionVwap({ cycleId: "rs-cycle-1" }), "2",
    "The runtime snapshot must derive its recovery BUY reference from actual canonical fills.")
  const metrics = {
    sellEvaluations: 0,
    submitCalls: 0,
  }
  return {
    workflow,
    metrics,
    evaluate: createRuntimeLifecycleEvaluator({
      workflow,
      ...assets,
      metrics,
    }),
    input: {
      symbol,
      state: {
        prices: new Map([[symbol, marketPrice]]),
        paused: new Set(),
        durablePausedMarkets: new Set(),
        operatorPausedMarkets: new Set(),
      },
    },
  }
}

test("composes a filled recovery BUY into one reserved mixed SELL and blocks a duplicate transition", async () => {
  const fixture = await createRuntimeLifecycleFixture()
  const submitted = await fixture.evaluate(fixture.input)
  assert.equal(submitted.ok, true,
    submitted.errors?.[0]?.message ?? "The production runtime evaluator must submit the profitable mixed SELL.")
  assert.equal(submitted.data.submitted, true)
  assert.equal(fixture.metrics.submittedAction.side, "SELL")
  assert.equal(fixture.metrics.submittedAction.purpose, "RECOVERY_SELL")
  assert.equal(fixture.metrics.submittedAction.strategyId, StrategyId.LEGACY_POSITION_REDUCER)
  assert.equal(fixture.metrics.submittedAction.positionId, "rs-position-1")
  assert.equal(fixture.metrics.submittedAction.cycleId, "rs-cycle-1")
  assert.equal(fixture.metrics.submittedAction.price, "12.3")
  assert.equal(fixture.workflow.getReservedSellCycle({ cycleId: "rs-cycle-1" }).clientOrderId, "rs-sell-1",
    "The sole cycle reservation must be held for the exact registered SELL order.")

  const blocked = await fixture.evaluate(fixture.input)
  assert.equal(blocked.ok, true)
  assert.equal(blocked.data.decision.outcome, "WAIT",
    "A second evaluation must wait while the first SELL remains active.")
  assert.equal(fixture.metrics.submitCalls, 1,
    "The runtime must not submit a second SELL or a new BUY while the cycle SELL is unresolved.")
  assert.equal(fixture.metrics.sellEvaluations, 1,
    "The SELL policy must not be reevaluated while the owned SELL order is active.")
})


test("keeps LPR SELL admission closed while STOP persistence is pending", async () => {
  const runtime = createRuntime({
    buyAdmissionBlocked: true,
    sellAdmissionBlocked: true,
    stopStateOverride: Object.freeze({
      status: "CLEAR",
      decision: null,
    }),
  })
  const result = await runtime.evaluate(runtime.input)
  const snapshotInput = runtime.getSnapshotInput()

  assert.equal(result.ok, true,
    "An unverified STOP persistence boundary must remain a safe evaluation result.")
  assert.equal(snapshotInput.buyAdmissionBlocked, true,
    "BUY admission must remain blocked while the STOP fact is pending.")
  assert.equal(snapshotInput.sellAdmissionBlocked, true,
    "SELL admission must remain blocked until STOP durability is confirmed.")
})

test("restores the current SELL's remaining legacy reservation before evaluating its target preview", async () => {
  const submittedCycleState = Object.freeze({
    ...snapshot.cycleState,
    status: "SELL_SUBMITTED",
    sellOrderIdentity: Object.freeze({
      clientOrderId: "rs-sell-1",
      brokerOrderId: "broker-rs-sell-1",
    }),
  })
  let capturedPlanInput
  const runtime = createRuntime({
    cycleState: submittedCycleState,
    activeOrders: [{
      clientOrderId: "rs-sell-1",
      brokerOrderId: "broker-rs-sell-1",
      side: "SELL",
      status: "OPEN",
      ownership: {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        positionId: "rs-position-1",
        cycleId: "rs-cycle-1",
      },
    }],
    getSellPlanPreviewInput: ({ snapshot: currentSnapshot }) => ({
      ...currentSnapshot.planInput,
      verifiedUnreservedLegacyQuantity: "0.8015",
    }),
    evaluateSellDecision: (input) => {
      capturedPlanInput = input.planInput
      return {
        decision: {
          outcome: "SUBMIT",
          reasonCode: "TEST_PREVIEW_SUBMIT",
        },
        orderIntent: {
          type: "LIMIT_MAKER",
          price: "12.3",
          quantity: "1",
        },
      }
    },
  })

  const result = await runtime.evaluate.getSellPlan(runtime.input)

  assert.equal(result.ok, true)
  assert.equal(capturedPlanInput.verifiedUnreservedLegacyQuantity, "0.8015",
    "The pure SELL decision must receive the plan input with the matching active SELL's remaining legacy reservation restored.")
  assert.equal(submittedCycleState.status, "SELL_SUBMITTED")
  assert.equal(submittedCycleState.sellOrderIdentity.clientOrderId, "rs-sell-1")
})

test("fails closed when an active SELL preview cannot resolve its durable reservation", async () => {
  const submittedCycleState = Object.freeze({
    ...snapshot.cycleState,
    status: "SELL_SUBMITTED",
    sellOrderIdentity: Object.freeze({
      clientOrderId: "rs-sell-1",
      brokerOrderId: "broker-rs-sell-1",
    }),
  })
  let sellDecisionCalled = false
  const runtime = createRuntime({
    cycleState: submittedCycleState,
    activeOrders: [{
      clientOrderId: "rs-sell-1",
      brokerOrderId: "broker-rs-sell-1",
      side: "SELL",
      status: "OPEN",
      ownership: {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        positionId: "rs-position-1",
        cycleId: "rs-cycle-1",
      },
    }],
    getSellPlanPreviewInput: () => {
      throw new Error("durable SELL reservation unavailable")
    },
    evaluateSellDecision: () => {
      sellDecisionCalled = true
      return {
        decision: { outcome: "SUBMIT" },
        orderIntent: {
          type: "LIMIT_MAKER",
          price: "12.3",
          quantity: "1",
        },
      }
    },
  })

  const result = await runtime.evaluate.getSellPlan(runtime.input)

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].message, "durable SELL reservation unavailable")
  assert.equal(sellDecisionCalled, false,
    "The runtime must not calculate or replace SELL coverage when its durable reservation cannot be resolved.")
})


test("returns a typed failure when canonical market metadata is unavailable", async () => {
  const runtime = createRuntime({
    getLegacyPositionReducerMarketMetadata: async () => undefined,
  })

  const result = await runtime.evaluate(runtime.input)

  assert.equal(result.ok, false, "Missing canonical market metadata must stop evaluation.")
  assert.match(result.errors[0].message, /market metadata is unavailable/,
    "The result must explain that authoritative market metadata is missing.")
})

test("rejects a malformed transition result instead of treating it as a policy decision", async () => {
  const runtime = createRuntime({
    evaluateBuyDecision: () => "invalid-transition-result",
  })

  const result = await runtime.evaluate(runtime.input)

  assert.equal(result.ok, false, "A primitive transition result must fail the runtime result contract.")
  assert.match(result.errors[0].message, /invalid result/,
    "The runtime must expose its stable invalid-result error.")
})


test("fails active SELL preview when the durable reservation boundary is unavailable", async () => {
  const runtime = createRuntime({
    cycleState: Object.freeze({
      ...snapshot.cycleState,
      status: "SELL_SUBMITTED",
      sellOrderIdentity: Object.freeze({
        clientOrderId: "rs-sell-1",
        brokerOrderId: "broker-rs-sell-1",
      }),
    }),
    getSellPlanPreviewInput: null,
  })

  const result = await runtime.evaluate.getSellPlan(runtime.input)

  assert.equal(result.ok, false, "An active SELL must never be previewed without its durable reservation boundary.")
  assert.match(result.errors[0].message, /durable reservation boundary/,
    "The preview must explain why an active SELL cannot be recalculated.")
})

test("rejects incomplete runtime dependencies at composition time", () => {
  assert.throws(() => createLegacyPositionReducerRuntimeEvaluator({}),
    /legacyPositionReducerWorkflow\.getTransitionSnapshot must be a function/,
    "The runtime must reject missing authoritative workflow dependencies before it can evaluate.")
})
