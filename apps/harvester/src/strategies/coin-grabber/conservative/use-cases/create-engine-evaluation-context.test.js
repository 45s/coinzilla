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
      recoverySellerPairs: { ADAUSDT: { enabled: true } },
      recoverySellerStopWorkflow: stopWorkflow,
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

function createLegacyPositionReducerRecoveryOwnership({
  strategyId = StrategyId.LEGACY_POSITION_REDUCER,
} = {}) {
  return {
    strategyId,
    positionId: "lpr-position-1",
    cycleId: "lpr-cycle-1",
  }
}

function createLegacyPositionReducerRecoveryOrder({ status } = {}) {
  return {
    clientOrderId: "lpr-recovery-sell-1",
    market: {
      id: "ada-market",
      symbol: "ADAUSDT",
    },
    side: "SELL",
    status,
  }
}

function createLegacyPositionReducerRecoveryRegistry({ order, ownership } = {}) {
  const registry = {
    getActiveOrders: () => [order],
    getOwnership: () => ownership,
    applyUpdate: () => ({
      registry,
      unknown: false,
      stale: false,
    }),
  }
  return registry
}

function createLegacyPositionReducerRecoveryContext({ state, calls } = {}) {
  return {
    state,
    dependencies: {
      broker: {},
      logger: {},
      completeRecoveryCycle: async () => {
        throw new Error("Conservative cycle completion must not run for LPR orders")
      },
      eventPublisher: {},
    },
    publishOrderCancelFailed: (input) => calls.cancellationFailures.push(input),
    reconcileTerminalOrderFills: async (input) => {
      calls.terminalReconciliations.push(input)
      return { ok: true }
    },
    pause: async (input) => calls.pauses.push(input),
    pairs: {
      ADAUSDT: { enabled: true },
    },
  }
}

function createLegacyPositionReducerRecoveryCancellationFixture({
  status,
  strategyId,
  includeOwnership = true,
} = {}) {
  const ownership = includeOwnership
    ? createLegacyPositionReducerRecoveryOwnership({ strategyId })
    : undefined
  const order = createLegacyPositionReducerRecoveryOrder({ status })
  const state = {
    registry: createLegacyPositionReducerRecoveryRegistry({
      order,
      ownership,
    }),
  }
  const calls = {
    terminalReconciliations: [],
    cancellationFailures: [],
    pauses: [],
  }
  const context = createLegacyPositionReducerRecoveryContext({
    state,
    calls,
  })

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
  assert.equal(result.data.canceled, 1)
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

function createConservativeRecoverySellCancellationFixture({ status } = {}) {
  const ownership = {
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "conservative-position-1",
    cycleId: "conservative-cycle-1",
  }
  const order = createLegacyPositionReducerRecoveryOrder({ status })
  const state = {
    registry: createLegacyPositionReducerRecoveryRegistry({
      order,
      ownership,
    }),
  }
  const calls = {
    terminalReconciliations: [],
    cancellationFailures: [],
    pauses: [],
  }
  const context = createLegacyPositionReducerRecoveryContext({
    state,
    calls,
  })

  createConservativeEngineRecoverySubmissionContext({ context })
  return {
    context,
    order,
    state,
    calls,
  }
}

nodeTest("marks a Conservative PENDING recovery SELL for replacement", async () => {
  const { context, state } =
    createConservativeRecoverySellCancellationFixture({ status: "PENDING" })

  const result = await context.cancelAndReconcileRecoverySells({
    symbol: "ADAUSDT",
    marketId: "ada-market",
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "conservative-position-1",
    cycleId: "conservative-cycle-1",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.deferred, true)
  assert.equal(state.replacementIntents.has("ADAUSDT"), true)
})


nodeTest("marks a pending Conservative recovery SELL through its explicit ownership adapter", async () => {
  const { context, state } =
    createLegacyPositionReducerRecoveryCancellationFixture({
      status: "PENDING",
      strategyId: StrategyId.COIN_GRABBER,
    })

  const result = await context.cancelAndReconcileRecoverySells({
    symbol: "ADAUSDT",
    marketId: "ada-market",
  })

  assert.equal(result.ok, true, "A pending Conservative-owned recovery SELL must remain a successful deferred reconciliation.")
  assert.equal(result.data.deferred, true, "A pending acknowledgement must defer cancellation rather than mutate the order.")
  assert.equal(
    state.replacementIntents.has("ADAUSDT"),
    true,
    "The Conservative adapter must retain its replacement intent while the broker acknowledgement is pending.",
  )
})

nodeTest("does not complete an LPR recovery SELL when the default Conservative ownership scope is requested", async () => {
  const { context, state } =
    createLegacyPositionReducerRecoveryCancellationFixture({
      status: "PENDING",
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    })

  const result = await context.cancelAndReconcileRecoverySells({
    symbol: "ADAUSDT",
    marketId: "ada-market",
  })

  assert.equal(result.ok, true, "A Recovery SELL outside the default Conservative scope must be ignored safely.")
  assert.equal(result.data.canceled, 0, "The default Conservative cancellation adapter must not select an LPR-owned order.")
  assert.equal(
    state.replacementIntents,
    undefined,
    "An LPR-owned pending SELL must not create a Conservative replacement intent.",
  )
})

nodeTest("completes a Conservative FILLED recovery SELL through the Conservative-owned completion adapter", async () => {
  const { context, order, state } =
    createLegacyPositionReducerRecoveryCancellationFixture({
      status: "FILLED",
      strategyId: StrategyId.COIN_GRABBER,
    })
  const completedEvents = []
  let completionInput
  context.dependencies.completeRecoveryCycle = async (input) => {
    completionInput = input
    return {
      ok: true,
      data: {
        eligible: true,
        freeQuantity: "0",
        realizedNetProfit: "1",
      },
    }
  }
  context.dependencies.eventPublisher = {
    publish: (event) => completedEvents.push(event),
  }
  context.assertReconciledSellExecution = () => ({ ok: true })
  context.pairs.ADAUSDT.keepQuantity = "0"
  context.pairs.ADAUSDT.minProfit = "0.1"

  const result = await context.cancelAndReconcileRecoverySells({
    symbol: "ADAUSDT",
    marketId: "ada-market",
  })

  assert.equal(result.ok, true, "A fully reconciled Conservative recovery SELL must complete through its owning adapter.")
  assert.equal(completionInput.sellOrder, order, "The Conservative completion use case must receive the exact FILLED order.")
  assert.equal(completedEvents.length, 1, "A completed Conservative recovery cycle must publish one completion event.")
  assert.equal(
    state.trailingBuy.get("ADAUSDT"),
    true,
    "A completed Conservative recovery cycle must restore the trailing-BUY lifecycle state.",
  )
})


nodeTest("defaults missing Legacy Position Reducer market configuration to an empty set", () => {
  const { context } = createEvaluatorFixture()
  const dependencies = {
    createLegacyPositionReducerActionAuthorizer: () => () => ({ ok: true }),
    legacyPositionReducerPairs: undefined,
  }

  const result = createEngineLegacyPositionReducerActionAuthorizer({
    context,
    dependencies,
  })

  assert.equal(
    result,
    undefined,
    "Missing LPR market configuration must resolve to an empty set and omit the optional authorizer.",
  )
})

nodeTest("defaults missing Aggressive market configuration to an empty set", () => {
  const { context, dependencies } = createEvaluatorFixture()
  dependencies.aggressivePairs = undefined

  const evaluatorDependencies = createLatestTransitionEvaluatorDependencies({
    context,
    dependencies,
  })

  assert.deepEqual(
    evaluatorDependencies.aggressivePairs,
    {},
    "The shared evaluator must receive an empty Aggressive market map when none is configured.",
  )
})

nodeTest("ignores active recovery SELL orders that have no strategy ownership", async () => {
  const { context } = createLegacyPositionReducerRecoveryCancellationFixture({
    status: "PENDING",
    includeOwnership: false,
  })

  const result = await context.cancelAndReconcileRecoverySells({
    symbol: "ADAUSDT",
    marketId: "ada-market",
  })

  assert.equal(result.ok, true, "Unowned active recovery SELLs must not make the Conservative cancellation workflow fail.")
  assert.equal(result.data.canceled, 0, "The strategy-scoped cancellation query must exclude orders without explicit ownership.")
  assert.equal(result.data.deferred, undefined, "An unowned PENDING order must not create a Conservative deferral.")
})


nodeTest("fails closed when evaluator dependencies are absent", () => {
  const { context } = createEvaluatorFixture()
  context.dependencies = undefined

  assert.throws(
    () => createConservativeEngineEvaluationContext({ context }),
    /Shared bootstrap must inject the public strategy transition evaluator/,
    "The evaluator composition must fail closed when its dependency container is absent.",
  )
})
