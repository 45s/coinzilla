import assert from "node:assert/strict"
import nodeTest from "node:test"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import {
  createConservativeEngineEvaluationContext,
  createConservativeEngineMarketEventContext,
  createConservativeEngineRecoverySubmissionContext,
  createEngineLegacyPositionReducerActionAuthorizer,
  createEngineRecoverySellerActionAuthorizer,
  createLatestTransitionEvaluatorDependencies,
} from "./create-engine-evaluation-context.js"

nodeTest("does not create a Legacy Position Reducer authorizer when no Legacy Position Reducer markets are configured", () => {
  const result = createEngineRecoverySellerActionAuthorizer({
    context: {
      state: {},
    },
    dependencies: {
      legacyPositionReducerPairs: {},
    },
  })
  assert.equal(result, undefined, "Conservative-only composition must not create a Legacy Position Reducer authorizer.")
})

function createEvaluatorFixture() {
  const state = {
    registry: {},
  }
  const context = {
    state,
    pairs: {
      ADAUSDT: {
        enabled: true,
      },
    },
    settings: {
      investment: "100",
    },
    isVolatilityProtectionEnabledForSymbol: () => true,
    hasBlockingOpenOrdersForSymbol: () => false,
    nextEvaluationId: () => 7,
    submit: () => ({ ok: true }),
    evaluateLatestTransition: () => ({ ok: true }),
    shutdownRecoverySubmission: {
      allowed: false,
    },
    aggressiveStoppedMarkets: new Set(),
  }
  const dependencies = {
    logger: {},
    legacyPositionReducerLogger: {},
    canTrade: () => true,
    isStopping: () => false,
    isMarketPriceFresh: () => true,
    isMarketBookFresh: () => true,
    getVolatilityData: () => ({ ok: true }),
    getPortfolio: () => ({}),
    getRecoveryLedger: () => ({}),
    strategyPolicy: () => ({ action: "NO_ACTION" }),
    legacyPositionReducerPairs: {},
    aggressivePairs: {},
    createLatestTransitionEvaluator: (evaluatorDependencies) => (options) =>
      evaluatorDependencies.evaluateLatestTransition(options),
  }
  return {
    state,
    context,
    dependencies,
  }
}

function assertTransitionDelegation({ context, evaluatorDependencies }) {
  const transitionOptions = {
    symbol: "ADAUSDT",
  }
  const transitionResult = {
    ok: true,
    data: {
      evaluated: true,
    },
  }
  const calls = []
  context.evaluateLatestTransition = (options) => {
    calls.push(options)
    return transitionResult
  }
  assert.equal(
    evaluatorDependencies.evaluateLatestTransition(transitionOptions),
    transitionResult,
    "The evaluator wrapper must delegate to the current transition function.",
  )
  assert.deepEqual(calls, [transitionOptions], "The evaluator wrapper must preserve the transition input.")
  assert.equal(evaluatorDependencies.isAggressiveMarketStopped({ marketId: "ada-market" }), false)
  context.aggressiveStoppedMarkets.add("ada-market")
  assert.equal(evaluatorDependencies.isAggressiveMarketStopped({ marketId: "ada-market" }), true)
  evaluatorDependencies.setShutdownRecoverySubmissionAllowed(true)
  assert.equal(context.shutdownRecoverySubmission.allowed, true)
}

nodeTest("passes current runtime state and injected safety capabilities to the evaluator", () => {
  const { state, context, dependencies } = createEvaluatorFixture()
  const evaluatorDependencies = createLatestTransitionEvaluatorDependencies({
    context,
    dependencies,
  })

  assert.equal(evaluatorDependencies.state, state, "The evaluator must use the live runtime state.")
  assert.equal(evaluatorDependencies.pairs, context.pairs, "The evaluator must use configured Conservative markets.")
  assert.equal(evaluatorDependencies.logger, dependencies.logger, "The evaluator must use the strategy logger.")
  assert.equal(evaluatorDependencies.isVolatilityProtectionEnabledForSymbol, context.isVolatilityProtectionEnabledForSymbol)
  assertTransitionDelegation({
    context,
    evaluatorDependencies,
  })
})


nodeTest("composes the Conservative transition evaluator and shutdown recovery operations", () => {
  const { state, context, dependencies } = createEvaluatorFixture()
  dependencies.state = state
  dependencies.getCurrentMarketMetadata = () => ({ market: { id: "ada-market" } })
  dependencies.getPortfolio = () => ({ value: {} })
  dependencies.getRecoveryLedger = () => undefined
  dependencies.nextEvaluationId = () => "evaluation-1"
  dependencies.strategyPolicy = { evaluate: () => ({ actions: [] }) }
  dependencies.pairs = context.pairs
  dependencies.settings = context.settings
  context.getCurrentMarketMetadata = dependencies.getCurrentMarketMetadata
  context.hasBlockingOpenOrdersForSymbol = () => false
  context.runTransition = async ({ task }) => task()
  context.dependencies = dependencies

  createConservativeEngineEvaluationContext({ context })

  assert.equal(typeof context.evaluateLatestTransition, "function",
    "The engine evaluation context must expose the composed latest-transition evaluator.")
  assert.equal(typeof context.reconcileRecoverySellsForShutdown, "function",
    "The engine evaluation context must expose shutdown recovery reconciliation.")
  assert.equal(typeof context.auditShutdownRecoverySellCoverage, "function",
    "The engine evaluation context must expose shutdown recovery coverage auditing.")
})

nodeTest("wires the fresh-price waiter and market event transition handlers", () => {
  const { state, context, dependencies } = createEvaluatorFixture()
  state.prices = new Map()
  dependencies.isMarketPriceFresh = () => true
  dependencies.setTimeoutFn = () => 1
  dependencies.clearTimeoutFn = () => undefined
  dependencies.getPortfolio = () => ({ value: {} })
  dependencies.getRecoveryLedger = () => undefined
  dependencies.canTrade = () => true
  context.dependencies = dependencies
  context.getCurrentMarketMetadata = () => ({ market: { id: "ada-market" } })
  context.pairs = {}
  context.evaluateLatestTransition = () => ({ ok: true })
  context.nextMarketPriceEventId = () => "market-event-1"
  context.pause = async () => undefined
  context.getPortfolio = dependencies.getPortfolio
  context.getRecoveryLedger = dependencies.getRecoveryLedger
  context.canTrade = dependencies.canTrade
  let bookHandlerOptions
  const createMarketBookTransitionHandler = (options) => {
    bookHandlerOptions = options
    return () => undefined
  }

  createConservativeEngineMarketEventContext({
    context,
    createMarketBookTransitionHandler,
  })

  assert.equal(typeof context.waitForFreshMarketPrice, "function",
    "The engine must expose the shared fresh-market-price waiter.")
  assert.equal(typeof context.processMarketBookTransition, "function",
    "The engine must expose its injected market-book transition handler.")
  assert.equal(typeof context.processMarketPriceTransition, "function",
    "The engine must expose the shared market-price transition handler.")
  assert.equal(bookHandlerOptions.state, state,
    "The market-book handler must receive the live engine state.")
})


nodeTest("composes Legacy Position Reducer cancellation and trailing-BUY workflows", () => {
  const { context, dependencies } = createEvaluatorFixture()
  context.dependencies = {
    ...dependencies,
    broker: {},
    logger: {},
    completeRecoveryCycle: async () => ({ ok: true }),
    eventPublisher: {},
  }

  createConservativeEngineRecoverySubmissionContext({ context })

  assert.equal(typeof context.cancelAndReconcileRecoverySells, "function",
    "The Conservative context must expose the shared Recovery SELL cancellation workflow.")
  assert.equal(typeof context.cancelAndReconcileTrailingBuy, "function",
    "The Conservative context must expose canonical trailing-BUY cancellation and fill reconciliation.")
  assert.equal(typeof context.maybeReplaceTrailingBuy, "function",
    "The Conservative context must expose the trailing-BUY replacement workflow.")
})


nodeTest("creates the canonical LPR authorizer and maps historical dependencies only at the compatibility boundary", () => {
  const stopWorkflow = {
    latch: async () => ({
      ok: true,
      data: { durable: true },
    }),
  }
  const sharedDependencies = {
    getPortfolio: () => ({}),
    getAccountSnapshot: () => ({}),
    getAdditionalTrackedBaseQuantity: () => [],
    getAdditionalTrackedQuoteCashFlow: () => [],
  }
  const received = []
  const createLegacyPositionReducerActionAuthorizer = (input) => {
    received.push(input)
    return () => ({ ok: true })
  }
  const canonical = createEngineLegacyPositionReducerActionAuthorizer({
    context: { state: {} },
    dependencies: {
      ...sharedDependencies,
      legacyPositionReducerPairs: { ADAUSDT: { enabled: true } },
      legacyPositionReducerStopWorkflow: stopWorkflow,
      createLegacyPositionReducerActionAuthorizer,
    },
  })
  const historical = createEngineRecoverySellerActionAuthorizer({
    context: { state: {} },
    dependencies: {
      ...sharedDependencies,
      legacyPositionReducerPairs: { ADAUSDT: { enabled: true } },
      legacyPositionReducerStopWorkflow: stopWorkflow,
      createLegacyPositionReducerActionAuthorizer,
    },
  })

  assert.equal(typeof canonical, "function", "Canonical LPR routes must create the account-wide authorizer.")
  assert.equal(typeof historical, "function", "LPR dependencies must use canonical names at the runtime composition boundary.")
  assert.equal(received[0].legacyPositionReducerPairs.ADAUSDT.enabled, true)
  assert.equal(received[1].legacyPositionReducerPairs.ADAUSDT.enabled, true)
  assert.equal(received[1].legacyPositionReducerStopWorkflow, stopWorkflow)
})


nodeTest("fails closed when configured LPR markets lack the public action-authorizer factory", () => {
  assert.throws(
    () => createEngineLegacyPositionReducerActionAuthorizer({
      context: { state: {} },
      dependencies: { legacyPositionReducerPairs: { ADAUSDT: { enabled: true } } },
    }),
    /Shared bootstrap must inject the public Legacy Position Reducer action-authorizer factory/,
  )
})

nodeTest("fails closed when shared bootstrap does not inject the public strategy evaluator", () => {
  const { context } = createEvaluatorFixture()
  context.dependencies = {}

  assert.throws(
    () => createConservativeEngineEvaluationContext({ context }),
    /Shared bootstrap must inject the public strategy transition evaluator/,
  )
})

function createLprRecoverySellContext({ status } = {}) {
  const order = {
    clientOrderId: "lpr-recovery-sell-1",
    brokerOrderId: "broker-lpr-recovery-sell-1",
    side: "SELL",
    status,
    market: { id: "ada-market", symbol: "ADAUSDT" },
  }
  const ownership = {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "lpr-position-1",
    cycleId: "lpr-cycle-1",
  }
  let registeredOrder = order
  const registry = {
    getActiveOrders: () => [registeredOrder],
    getOwnership: () => ownership,
    getOrder: () => registeredOrder,
    applyUpdate: ({ order: updatedOrder }) => {
      registeredOrder = updatedOrder
      return { registry, unknown: false, stale: false }
    },
  }
  const context = {
    state: { registry },
    dependencies: {
      broker: {},
      logger: {},
      eventPublisher: {},
      completeRecoveryCycle: async () => ({ ok: true, data: { eligible: true } }),
      validateRecoverySellCancellationScope: () => undefined,
    },
    pairs: { ADAUSDT: { enabled: true } },
    publishOrderCancelFailed: () => undefined,
    publishOrderCancelled: () => undefined,
    reconcileTerminalOrderFills: async () => ({ ok: true }),
    pause: async () => undefined,
  }
  return { context, order }
}

nodeTest("does not apply Conservative filled-cycle completion to an LPR-owned recovery SELL", async () => {
  const { context, order } = createLprRecoverySellContext({ status: "FILLED" })
  createConservativeEngineRecoverySubmissionContext({ context })

  const result = await context.cancelAndReconcileRecoverySells({
    symbol: "ADAUSDT",
    marketId: "ada-market",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "lpr-position-1",
    cycleId: "lpr-cycle-1",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.filled, true)
  assert.equal(result.data.terminalReconciled, true)
  assert.equal(context.state.completedOrderTransitions.has(order.clientOrderId), true)
  assert.equal(context.state.completedRecoverySellSymbols, undefined)
})

nodeTest("does not mutate Conservative replacement state for an LPR-owned pending recovery SELL", async () => {
  const { context } = createLprRecoverySellContext({ status: "PENDING" })
  createConservativeEngineRecoverySubmissionContext({ context })

  const result = await context.cancelAndReconcileRecoverySells({
    symbol: "ADAUSDT",
    marketId: "ada-market",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "lpr-position-1",
    cycleId: "lpr-cycle-1",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.deferred, true)
  assert.equal(context.state.replacementIntents, undefined)
})

function createLegacyPositionReducerRecoveryCancellationFixture({ status } = {}) {
  const ownership = {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "lpr-position-1",
    cycleId: "lpr-cycle-1",
    purpose: "RECOVERY_SELL",
  }
  const order = {
    clientOrderId: "lpr-recovery-sell-1",
    market: {
      id: "ada-market",
      symbol: "ADAUSDT",
    },
    side: "SELL",
    status,
    originalQuantity: {
      amount: "10",
    },
    executedQuantity: {
      amount: status === "FILLED" ? "10" : "0",
    },
  }
  const registry = {
    getActiveOrders: () => [order],
    getOwnership: () => ownership,
    applyUpdate: () => ({
      registry,
      unknown: false,
      stale: false,
    }),
  }
  const state = { registry }
  const calls = {
    terminalReconciliations: [],
    pauses: [],
    cancellationFailures: [],
  }
  const context = {
    state,
    dependencies: {
      broker: {},
      logger: {},
      completeRecoveryCycle: async () => {
        throw new Error("Conservative cycle completion must not run for LPR orders")
      },
      eventPublisher: {},
    },
    ensureCancellationEligible: async () => ({ ok: true }),
    publishDurableIntent: async () => ({ ok: true }),
    cancelOrderWithOperationalState: async () => ({ ok: true, data: order }),
    markCancellationUnknown: async () => ({ ok: true }),
    markCancellationFailure: async () => ({ ok: true }),
    publishOrderCancelFailed: (input) => calls.cancellationFailures.push(input),
    publishOrderCancelled: () => undefined,
    reconcileTerminalOrderFills: async (input) => {
      calls.terminalReconciliations.push(input)
      return { ok: true }
    },
    reconcileOwnedOrderFills: async () => ({ ok: true, data: { order } }),
    assertReconciledSellExecution: () => ({ ok: true }),
    publishRecoveryCycleNotCompleted: () => undefined,
    pause: async (input) => calls.pauses.push(input),
    pairs: {
      ADAUSDT: { enabled: true },
    },
  }

  createConservativeEngineRecoverySubmissionContext({ context })
  return {
    context,
    order,
    state,
    calls,
  }
}

nodeTest("does not complete a Conservative recovery cycle for an LPR FILLED recovery SELL", async () => {
  const { context, order, state, calls } =
    createLegacyPositionReducerRecoveryCancellationFixture({ status: "FILLED" })

  const result = await context.cancelAndReconcileRecoverySells({
    symbol: "ADAUSDT",
    marketId: "ada-market",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "lpr-position-1",
    cycleId: "lpr-cycle-1",
  })

  assert.equal(result.ok, true)
  assert.deepEqual(result.data, {
    filled: true,
    canceled: false,
    terminalReconciled: true,
  })
  assert.equal(calls.terminalReconciliations.length, 1)
  assert.equal(state.completedOrderTransitions.has(order.clientOrderId), true)
  assert.equal(calls.cancellationFailures[0].outcome, "ALREADY_FILLED")
})

nodeTest("does not mark an LPR PENDING recovery SELL in the Conservative replacement workflow", async () => {
  const { context, order, state } =
    createLegacyPositionReducerRecoveryCancellationFixture({ status: "PENDING" })

  const result = await context.cancelAndReconcileRecoverySells({
    symbol: "ADAUSDT",
    marketId: "ada-market",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "lpr-position-1",
    cycleId: "lpr-cycle-1",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.deferred, true)
  assert.equal(result.data.reason, "RECOVERY_SELL_PENDING_ACKNOWLEDGEMENT")
  assert.equal(state.completedOrderTransitions, undefined)
  assert.equal(order.status, "PENDING")
})
