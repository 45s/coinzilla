/* eslint-disable max-lines -- Canonical scenario executors are kept together for deterministic HSR composition. */
import assert from "node:assert/strict"
import { isDeepStrictEqual } from "node:util"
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
import { addDecimal, compareDecimal, multiplyDecimal, subtractDecimal, toResult } from "@coinzilla/utils"
import { createSubmissionGate } from "../../../../src/shared/application/create-submission-gate.js"
import { allocateOrderCommitments } from "../../../../src/domain/orders/allocate-order-commitments.js"
import { createLegacyPositionReducerActionAuthorizer } from "../../../../src/strategies/legacy-position-reducer/use-cases/create-action-authorizer.js"
import { isPostOnlyOrderCrossing } from "../../../../src/strategies/coin-grabber/conservative/index.js"
import { createLegacyPositionReducerSubmissionPolicy } from "../../../../src/strategies/legacy-position-reducer/index.js"
import { createHarvesterOrderEventAdapters } from "../../../../src/bootstrap/create-harvester-order-event-adapters.js"
import { StrategyId } from "../../../../src/shared/domain/strategy-ids.js"
import { simpleCyclePairConfig } from "../buy-sell-buy/production-simple-cycle/fixture.js"
import tokenSpecification from "../../../../token-specification.json" with { type: "json" }
import { Portfolio } from "../../../../src/domain/portfolio/portfolio.js"
import { OrderRegistry } from "../../../../src/domain/orders/order-registry.js"
import { createMixedSellFillAllocation } from "../../../../src/strategies/legacy-position-reducer/domain/mixed-sell-fill-allocation.js"
import {
  createMixedSellFillReconciliation,
  stageMixedSellFillAllocation,
} from "../../../../src/strategies/legacy-position-reducer/domain/mixed-sell-fill-reconciliation.js"
import {
  createLegacyPosition,
  createLegacyPositionAccounting,
} from "../../../../src/strategies/legacy-position-reducer/domain/legacy-position.js"
import { createLegacyPositionReducerRuntimeDispatch } from "../../../../src/strategies/legacy-position-reducer/bootstrap/runtime-dispatch.js"
import { createUserDataEventHandler } from "../../../../src/bootstrap/user-data/create-user-data-event-handler.js"
import { evaluateLegacyPositionReducerBuyDecision } from "../../../../src/strategies/legacy-position-reducer/domain/evaluate-buy-decision.js"
import { createLegacyPositionReducerAccountingWorkflow } from "../../../../src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js"
import { createLegacyPositionReducerOrderSubmitter } from "../../../../src/strategies/legacy-position-reducer/use-cases/create-order-submitter.js"
import { createLegacyPositionReducerStopWorkflow } from "../../../../src/strategies/legacy-position-reducer/use-cases/create-stop-workflow.js"
import { makeOrderEventWorkflow } from "../../../../src/use-cases/order-event-workflow.js"
import { calculateSimpleCycleSellOracle } from "../buy-sell-buy/production-simple-cycle/financial-oracle.js"

const pairConfig = simpleCyclePairConfig
const marketSpecification = tokenSpecification.ARB.markets.ARBUSDT
const priceIncrement = `0.${"0".repeat(marketSpecification.pricePrecision - 1)}1`
const quantityIncrement = `0.${"0".repeat(marketSpecification.quantityPrecision - 1)}1`
const baseAsset = new Asset({
  id: "ARB",
  code: "ARB",
})
const quoteAsset = new Asset({
  id: marketSpecification.quoteAsset,
  code: marketSpecification.quoteAsset,
})
const market = new Market({
  venue: "binance",
  symbol: "ARBUSDT",
  baseAsset,
  quoteAsset,
})
const marketMetadata = {
  market,
  orderType: "LIMIT_MAKER",
  supportedOrderTypes: [
    "LIMIT_MAKER",
    "LIMIT",
  ],
  tradingRules: new TradingRules({
    market,
    constraints: [
      {
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: new Money({
          amount: priceIncrement,
          asset: quoteAsset,
        }),
      },
      {
        type: "QUANTITY_INCREMENT",
        status: "SUPPORTED",
        value: new Quantity({
          amount: quantityIncrement,
          asset: baseAsset,
        }),
      },
      {
        type: "MIN_QUANTITY",
        status: "SUPPORTED",
        value: new Quantity({
          amount: quantityIncrement,
          asset: baseAsset,
        }),
      },
      {
        type: "MIN_NOTIONAL",
        status: "SUPPORTED",
        value: new Money({
          amount: "5",
          asset: quoteAsset,
        }),
      },
    ],
  }),
}

function createStore() {
  const records = []
  return {
    records,
    append: async (fact) => {
      records.push(fact)
      return {
        ok: true,
        data: {
          durable: true,
          record: fact,
        },
      }
    },
    readAll: async () => ({
      ok: true,
      data: {
        records: [...records],
      },
    }),
  }
}

function createSharedState() {
  return {
    portfolio: new Portfolio(),
    recoveryLedgers: new Map(),
    orderRegistry: OrderRegistry.empty(),
    legacyPositions: new Map(),
    legacyPositionReducerBuyExecutionByCycle: new Map(),
    legacyPositionReducerSellReservations: new Map(),
    legacyPositionReducerCycleStates: new Map(),
    legacyPositionReducerCycleOutcomes: new Map(),
    updateQueue: Promise.resolve(),
  }
}

function resolveFreeBalanceAmount({
  assetId,
  baseAssetId,
  quoteAssetId,
  baseQuantity,
  quoteQuantity,
}) {
  if (assetId === quoteAssetId.id) {
    return quoteQuantity
  }
  if (assetId === baseAssetId.id) {
    return baseQuantity
  }
  return "0"
}

function createAccountSnapshot({
  baseQuantity = String(pairConfig.legacyPosition.quantity),
  quoteQuantity = String(pairConfig.investment),
} = {}) {
  return {
    balances: [
      new Balance({
        free: new Quantity({
          amount: baseQuantity,
          asset: baseAsset,
        }),
        locked: new Quantity({
          amount: "0",
          asset: baseAsset,
        }),
      }),
      new Balance({
        free: new Quantity({
          amount: quoteQuantity,
          asset: quoteAsset,
        }),
        locked: new Quantity({
          amount: "0",
          asset: quoteAsset,
        }),
      }),
    ],
    getFreeBalance: ({ assetId }) => ({
      amount: resolveFreeBalanceAmount({
        assetId,
        baseAssetId: baseAsset,
        quoteAssetId: quoteAsset,
        baseQuantity,
        quoteQuantity,
      }),
    }),
    getPortfolioBaseQuantityBaseline: () => "0",
    getAdditionalTrackedBaseQuantityBaseline: () => "0",
    getQuoteCashFlowBaseline: () => "0",
    getCommittedQuoteBalanceBaseline: () => "0",
    getCommittedBaseBalanceBaseline: () => "0",
  }
}

function createOfflineAcknowledgedOrder({ order, brokerOrderId }) {
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId,
    providerInstanceId: "binance-offline-integration",
    providerType: "binance",
    accountId: "offline-integration-account",
    market,
    side: order.side,
    type: order.type,
    limitPrice: new Money({
      amount: order.price,
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: order.quantity,
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "OPEN",
    createdAt: 1,
    acknowledgedAt: 2,
    updatedAt: 2,
  })
}

function createOfflineBroker({ placeOrderFailure = false } = {}) {
  let acknowledgedOrder
  let nextBrokerOrderId = 0
  let fills = []
  const calls = {
    placeOrder: 0,
    getFills: 0,
  }
  const broker = {
    providerInstanceId: "binance-offline-integration",
    providerType: "binance",
    accountId: "offline-integration-account",
    getFills: async () => {
      calls.getFills += 1
      return toResult({ data: fills })
    },
    placeOrder: async ({ order }) => {
      calls.placeOrder += 1
      acknowledgedOrder = createOfflineAcknowledgedOrder({
        order,
        brokerOrderId: `offline-broker-order-${++nextBrokerOrderId}`,
      })
      if (placeOrderFailure) {
        throw new Error("offline simulated acknowledgement timeout")
      }
      return {
        ok: true,
        data: acknowledgedOrder,
      }
    },
  }
  return {
    calls,
    broker,
    getAcknowledgedOrder: () => acknowledgedOrder,
    setFills: (nextFills) => {
      fills = nextFills
    },
  }
}
function createSubmitterFixture({ store, accounting, stopWorkflow, broker, canSubmit }) {
  const unresolved = []
  const submittedActions = []
  const submit = createLegacyPositionReducerOrderSubmitter({
    broker,
    legacyPositionReducerAccountingWorkflow: accounting,
    onDurableSubmissionIntent: async (fact) => store.append({
      factType: "ORDER_SUBMISSION_INTENT",
      data: fact,
    }),
    onDurableSubmissionOutcome: async (fact) => store.append({
      factType: "ORDER_SUBMISSION_OUTCOME",
      data: fact,
    }),
    onUnresolvedSubmission: async (fact) => {
      unresolved.push(fact)
      return stopWorkflow.latch({
        explanation: "Offline integration observed an unresolved submission",
        orderIdentity: {
          clientOrderId: fact.order?.clientOrderId,
        },
      })
    },
    onOrderValidationFailure: async ({ order, error }) => stopWorkflow.latch({
      explanation: `Offline integration rejected invalid order before broker placement: ${error?.message ?? "unknown validation failure"}`,
      orderIdentity: {
        clientOrderId: order?.clientOrderId,
      },
    }),
    onSellReserved: async ({
      order,
      ownership,
      durableIntent,
    }) =>
      accounting.reserveSellCycle({
        order,
        ownership,
        durableIntent,
      }),
    canSubmit,
  })
  return {
    submit: async (input) => {
      submittedActions.push(input.action)
      return submit(input)
    },
    submittedActions,
    unresolved,
  }
}

function createDispatchFixture({
  accounting,
  stopWorkflow,
  getAccountSnapshot,
}) {
  return createLegacyPositionReducerRuntimeDispatch({
    legacyPositionReducerWorkflow: accounting,
    legacyPositionReducerStopWorkflow: stopWorkflow,
    legacyPositionReducerPairs: {
      [market.symbol]: pairConfig,
    },
    getLegacyPositionReducerMarketMetadata: async () => marketMetadata,
    getAccountSnapshot,
    getPortfolio: () => accounting.getPortfolio(),
    evaluateBuyDecision: evaluateLegacyPositionReducerBuyDecision,
  })
}

function createOrderEventState({ sharedState }) {
  return {
    get registry() {
      return sharedState.orderRegistry
    },
    set registry(registry) {
      sharedState.orderRegistry = registry
    },
    reconciledTerminalOrderClientIds: new Set(),
    unrequestedTerminalOrderClientIds: new Set(),
    completedOrderTransitions: new Set(),
    shutdownRecoveryReplanSymbols: new Set(),
    completedRecoverySellSymbols: new Set(),
    completedRecoverySellOrdersBySymbol: new Map(),
    replacementIntents: new Map(),
    deferredEvaluations: new Map(),
    trailingBuy: new Map(),
    buyReferenceOverrides: new Map(),
    lastBuyPrices: new Map(),
    buyExecutionTotals: new Map(),
    sellExecutionTotals: new Map(),
    processedFillsByOrder: new Map(),
    prices: new Map(),
    books: new Map(),
    paused: new Set(),
    durablePausedMarkets: new Set(),
    operatorPausedMarkets: new Set(),
    operatorBuyPausedMarkets: new Set(),
    operatorAllBuysPaused: false,
    volatilityProtection: new Map(),
    shutdownBuyGate: false,
  }
}

function createMixedSellEventReconciler({ accounting, sharedState, accountSnapshotRef }) {
  return async ({ order, canonicalFills }) => {
    const reconciliation = createMixedSellFillReconciliation({
      order,
      orderRegistry: sharedState.orderRegistry,
    })
    const allocations = canonicalFills.map((fill) =>
      createMixedSellFillAllocation({
        fill,
        orderRegistry: sharedState.orderRegistry,
        recoveryQuantity: String(pairConfig.orderQuantity),
        legacyQuantity: String(pairConfig.sellQuantity),
      }))
    let staged = reconciliation
    for (const allocation of allocations) {
      staged = stageMixedSellFillAllocation({
        reconciliation: staged,
        allocation,
      }).reconciliation
    }
    const result = await accounting.reconcileTerminalMixedSell({
      reconciliation: staged,
      terminalOrder: order,
      canonicalFills,
      canonicalFillAllocations: allocations,
      minProfit: String(pairConfig.minProfit),
    })
    if (result?.ok === true) {
      let soldBaseQuantity = "0"
      let receivedQuoteQuantity = "0"
      for (const fill of canonicalFills) {
        soldBaseQuantity = addDecimal({
          left: soldBaseQuantity,
          right: fill.quantity.amount,
        })
        receivedQuoteQuantity = addDecimal({
          left: receivedQuoteQuantity,
          right: fill.quoteQuantity.amount,
        })
      }
      accountSnapshotRef.baseQuantity = subtractDecimal({
        left: accountSnapshotRef.baseQuantity,
        right: soldBaseQuantity,
      })
      accountSnapshotRef.quoteQuantity = addDecimal({
        left: accountSnapshotRef.quoteQuantity,
        right: receivedQuoteQuantity,
      })
    }
    return result
  }
}

function createOrderEventCallbacks({
  accounting,
  stopWorkflow,
  sharedState,
  pauseCalls,
  initialBuyPrice,
  accountSnapshotRef,
}) {
  return {
    updateTradingAccounting: async () => toResult({ data: { applied: true } }),
    updateLegacyPositionReducerAccounting: async ({ fill }) => {
      const result = await accounting.applyBuyFill({ fill })
      if (result?.ok === true) {
        accountSnapshotRef.baseQuantity = addDecimal({
          left: accountSnapshotRef.baseQuantity,
          right: fill.quantity.amount,
        })
        accountSnapshotRef.quoteQuantity = subtractDecimal({
          left: accountSnapshotRef.quoteQuantity,
          right: fill.quoteQuantity.amount,
        })
      }
      return result
    },
    recordBuyExecutionFill: async () => {},
    recordSellExecutionFill: async () => {},
    pause: async (reason) => {
      pauseCalls.push(reason)
      return toResult({ data: { paused: true } })
    },
    reconcileLegacyPositionReducerMixedSell: createMixedSellEventReconciler({
      accounting,
      sharedState,
      accountSnapshotRef,
    }),
    latchLegacyPositionReducerStop: stopWorkflow.latch,
    resolveRecoveryManagedCancellation: () => false,
    cancelAndReconcileRecoverySells: async () =>
      toResult({ data: { reconciled: true } }),
    getReconciledBuyExecutionPrice: () => accounting.getBuyExecutionVwap({
      cycleId: "integration-cycle-1",
    }) ?? initialBuyPrice,
    assertReconciledSellExecution() {},
    completeRecoveryCycle: async () =>
      toResult({ data: { completed: true } }),
    publishRecoveryCycleNotCompleted: async () => {},
    isStopping: () => false,
    onUnownedExternalOrderObserved: async () => {},
    isCurrentProcessClientOrderId: () => true,
  }
}

function createWorkflowStrategyAdapters({ state, dependencies } = {}) {
  return createHarvesterOrderEventAdapters({
    state,
    dependencies,
    recordBuyExecutionFill: dependencies.recordBuyExecutionFill,
    recordSellExecutionFill: dependencies.recordSellExecutionFill,
    latchLegacyPositionReducerStop: dependencies.latchLegacyPositionReducerStop,
  })
}

function createWorkflowEventPublisher() {
  return {
    publish: async () => toResult({ data: { published: true } }),
    flush: async () => toResult({ data: { flushed: true } }),
  }
}

function createOfflineScenarioLogger() {
  return {
    info() {},
    warn() {},
    error() {},
  }
}

function createScenarioUserDataEventState() {
  return {
    ready: false,
    initialAccountSnapshotReady: true,
    requiresReconciliation: false,
    accountingFailed: false,
    safetyHaltRequired: false,
    retryableRecoveryFailure: null,
    recoveryGeneration: 0,
    recoveryTask: null,
    status: "INITIAL_ACCOUNT_SNAPSHOT_PENDING",
    eventQueue: Promise.resolve(),
    eventSequence: 0,
    lastProcessedEvent: null,
    lastProcessedFillEvent: null,
    intakeStopped: false,
  }
}

function createScenarioUserDataEventRuntime({
  workflow,
  accounting,
  evaluateLatestTransition,
  getAccountSnapshot,
}) {
  const state = createScenarioUserDataEventState()
  const eventLifecycleCalls = []
  let evaluationCount = 0
  let lastEvaluation
  const tradingEngine = {
    processUserDataEvent: ({ event, recoveryMode }) =>
      workflow.processUserDataEventTransition({
        event,
        recoveryMode,
      }),
    evaluateLatest: async ({ symbol }) => {
      eventLifecycleCalls.push("evaluate")
      evaluationCount += 1
      lastEvaluation = await evaluateLatestTransition({ symbol })
      return lastEvaluation
    },
    getOrders: () => accounting.getOrderRegistry().orders,
  }
  const handler = createUserDataEventHandler({
    state,
    getTradingEngine: () => tradingEngine,
    isTradingEnabled: () => true,
    isStopped: () => false,
    refreshAccountSnapshot: async () => {
      eventLifecycleCalls.push("refresh")
      return getAccountSnapshot()
    },
    logger: createOfflineScenarioLogger(),
    onUserDataEvent: async () => {},
    getPortfolio: () => accounting.getPortfolio(),
    getRecoveryLedger: () => undefined,
    updatePortfolio: () => toResult({ data: { updated: true } }),
    updateTradingAccounting: () => toResult({ data: { updated: true } }),
    cancelOwnedBuysAfterAccountingFailure: async () => {},
    resumeDeferredStrategyEvaluations: () => {},
  })
  return {
    state,
    handler,
    eventLifecycleCalls,
    resetEvaluation: () => {
      lastEvaluation = undefined
    },
    getEvaluation: () => ({
      evaluationCount,
      lastEvaluation,
    }),
  }
}

function getScenarioUserDataEventFailure({ state, lastEvaluation } = {}) {
  if (lastEvaluation?.ok === false) {
    return lastEvaluation
  }
  if (state.lastProcessedEvent?.ok !== true) {
    return {
      ok: false,
      errors: [],
      failure: {
        category: state.lastProcessedEvent?.failureCategory ?? "ORDER_TRANSITION",
        stage: state.lastProcessedEvent?.failureStage ?? "USER_DATA_EVENT_FAILED",
        retryable: true,
      },
    }
  }
  if (state.requiresReconciliation || state.ready !== true) {
    return {
      ok: false,
      errors: [],
      failure: state.retryableRecoveryFailure ?? {
        category: "REST_RECONCILIATION",
        stage: "POST_FILL_REEVALUATION_INCOMPLETE",
        retryable: true,
      },
    }
  }
  return undefined
}

function createScenarioUserDataEventAdapter({
  workflow,
  accounting,
  evaluateLatestTransition,
  getAccountSnapshot,
  events,
  pauseCalls,
}) {
  const runtime = createScenarioUserDataEventRuntime({
    workflow,
    accounting,
    evaluateLatestTransition,
    getAccountSnapshot,
  })
  return {
    events,
    pauseCalls,
    eventLifecycleCalls: runtime.eventLifecycleCalls,
    processUserDataEvent: async ({ event }) => {
      events.push(event)
      const previousEvaluationCount = runtime.getEvaluation().evaluationCount
      runtime.resetEvaluation()
      runtime.handler({ event })
      await runtime.state.eventQueue
      const { evaluationCount, lastEvaluation } = runtime.getEvaluation()
      const failure = getScenarioUserDataEventFailure({
        state: runtime.state,
        lastEvaluation,
      })
      if (failure) {
        return failure
      }
      return {
        ok: true,
        data: {
          ...runtime.state.lastProcessedEvent,
          reevaluationTriggered: evaluationCount > previousEvaluationCount,
          ...(lastEvaluation?.data ?? {}),
        },
      }
    },
  }
}

function createWorkflowOrderEventPorts({
  state,
  dependencies,
  strategyAdapters,
  dispatch,
  getAccountSnapshot,
} = {}) {
  return {
    strategyOrderEventAdapters: strategyAdapters.byStrategyId,
    defaultOrderEventAdapter: strategyAdapters.defaultOrderEventAdapter,
    refreshAccountSnapshot: async () => toResult({
      data: { accountSnapshot: getAccountSnapshot() },
    }),
    getLegacyPositionReducerSellPlan: ({ symbol }) => dispatch.getSellPlan({
      state,
      symbol,
    }),
    reconcileMixedSell: dependencies.reconcileLegacyPositionReducerMixedSell,
    latchStrategyStop: dependencies.latchLegacyPositionReducerStop,
  }
}

function createOrderEventWorkflow({
  accounting,
  stopWorkflow,
  sharedState,
  state: runtimeState,
  offlineBroker,
  initialBuyPrice,
  accountSnapshotRef,
  dispatch,
  getAccountSnapshot,
  evaluateLatestTransition,
}) {
  const pauseCalls = []
  const state = runtimeState ?? createOrderEventState({ sharedState })
  const dependencies = createOrderEventCallbacks({
    accounting,
    stopWorkflow,
    sharedState,
    pauseCalls,
    initialBuyPrice,
    accountSnapshotRef,
  })
  const strategyAdapters = createWorkflowStrategyAdapters({
    state,
    dependencies,
  })
  const workflow = makeOrderEventWorkflow({
    state,
    broker: offlineBroker.broker,
    eventPublisher: createWorkflowEventPublisher(),
    requireProviderProvenance: true,
    pairs: {
      [market.symbol]: {
        minProfit: String(pairConfig.minProfit),
        keepQuantity: "0",
      },
    },
    logger: createOfflineScenarioLogger(),
    ...dependencies,
    ...createWorkflowOrderEventPorts({
      state,
      dependencies,
      strategyAdapters,
      dispatch,
      getAccountSnapshot,
    }),
  })
  return createScenarioUserDataEventAdapter({
    workflow,
    accounting,
    evaluateLatestTransition,
    getAccountSnapshot,
    events: [],
    pauseCalls,
  })
}

function createAccountingFixture({
  store,
  sharedState,
  market: scenarioMarket,
  fillAppendSnapshots,
  mixedSellAppendSnapshots,
  initialBuyPositionIdRef,
}) {
  const accountingRef = { current: null }
  let cycleSequence = 0
  const accounting = createLegacyPositionReducerAccountingWorkflow({
    sharedState,
    createCycleId: () => `integration-cycle-${++cycleSequence}`,
    onOperationalStateExecutionFill: async (fact) => {
      const position = accountingRef.current.getPortfolio().getPosition({
        marketId: scenarioMarket.id,
        positionId: initialBuyPositionIdRef.current ?? fact.positionId,
      })
      fillAppendSnapshots.push({
        positionExists: Boolean(position),
        baseQuantity: position?.baseQuantity.amount ?? "0",
      })
      return store.append({
        factType: "EXECUTION_FILL",
        data: fact,
      })
    },
    onOperationalStateLegacyPositionReducerMixedSellReconciled: async (fact) => {
      const { current } = accountingRef
      const cycle = current.getCycleStateForMarket({ marketId: scenarioMarket.id })
      const recoveryPosition = current.getPortfolio().getPosition({
        marketId: scenarioMarket.id,
        positionId: cycle.positionId,
      })
      const legacyPosition = current.getLegacyPosition({ marketId: scenarioMarket.id })
      mixedSellAppendSnapshots.push({
        recoveryBaseQuantity: recoveryPosition?.baseQuantity.amount ?? "0",
        legacyRemainingQuantity: legacyPosition?.remainingQuantity ?? "0",
        cycleStatus: cycle.status,
      })
      return store.append({
        factType: "MIXED_SELL_RECONCILED",
        data: fact,
      })
    },
  })
  accountingRef.current = accounting
  return accounting
}

async function initializeLegacyInventory({ accounting }) {
  const result = await accounting.initializeLegacyPositions({
    records: [{
      market,
      position: createLegacyPosition({
        invested: String(pairConfig.legacyPosition.invested),
        quantity: String(pairConfig.legacyPosition.quantity),
      }),
      accounting: createLegacyPositionAccounting(),
    }],
  })
  assert.equal(result.ok, true, `SELL fill reconciliation failed: ${JSON.stringify(describeResultErrors(result))}`)
}

function createProductionGates({ executionState, accounting, stopWorkflow, accountSnapshotRef }) {
  const getAccountSnapshot = () => createAccountSnapshot(accountSnapshotRef)
  const hasBlockingOpenOrdersForSymbol = () =>
    executionState.registry.getActiveOrders({ marketId: market.id }).some((order) =>
      !executionState.registry.getOwnership({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      }))
  const authorizeLegacyPositionReducerAction = createLegacyPositionReducerActionAuthorizer({
    state: executionState,
    legacyPositionReducerPairs: { [market.symbol]: pairConfig },
    legacyPositionReducerStopWorkflow: stopWorkflow,
    getPortfolio: () => accounting.getPortfolio(),
    getAccountSnapshot,
    getAdditionalTrackedBaseQuantity: (options) => accounting.getAdditionalTrackedBaseQuantity(options),
    getAdditionalTrackedQuoteCashFlow: (options) => accounting.getAdditionalTrackedQuoteCashFlow(options),
    allocateOrderCommitments,
  })
  const canSubmit = createSubmissionGate({
    state: executionState,
    isLegacyPositionReducerBuyAdmissionBlocked: stopWorkflow.isBuyAdmissionBlocked,
    isLegacyPositionReducerSellAdmissionBlocked: stopWorkflow.isSellAdmissionBlocked,
    isStopping: () => false,
    isShutdownRecoverySubmissionAllowed: () => false,
    hasBlockingOpenOrdersForSymbol,
    canTrade: () => true,
    isMarketPriceFresh: () => true,
    getVolatilityData: () => toResult({
      data: {
        status: { isReady: true },
        metrics: { volatilityRatio: "0" },
      },
    }),
    isVolatilityProtectionEnabledForSymbol: () => pairConfig.enableVolatilityProtection === true,
    isMarketBookFresh: () => true,
    isPostOnlyOrderCrossing,
    strategySubmissionPolicies: {
      [StrategyId.LEGACY_POSITION_REDUCER]: createLegacyPositionReducerSubmissionPolicy(),
    },
  })
  return {
    getAccountSnapshot,
    hasBlockingOpenOrdersForSymbol,
    authorizeLegacyPositionReducerAction,
    canSubmit,
  }
}

function createIntegrationTransitionEvaluator({
  dispatch,
  state,
  gates,
  submitter,
} = {}) {
  return ({ symbol }) => dispatch({
    symbol,
    state,
    isMarketPriceFresh: () => true,
    isStopping: () => false,
    hasBlockingOpenOrdersForSymbol: gates.hasBlockingOpenOrdersForSymbol,
    authorizeLegacyPositionReducerAction: gates.authorizeLegacyPositionReducerAction,
    submitLegacyPositionReducerOrder: submitter.submit,
  })
}

function createIntegrationRuntime({
  store,
  accounting,
  stopWorkflow,
  sharedState,
  placeOrderFailure,
  initialBuyPrice,
}) {
  const offlineBroker = createOfflineBroker({ placeOrderFailure })
  const executionState = createOrderEventState({ sharedState })
  const accountSnapshotRef = {
    baseQuantity: String(pairConfig.legacyPosition.quantity),
    quoteQuantity: String(pairConfig.investment),
  }
  const gates = createProductionGates({
    executionState,
    accounting,
    stopWorkflow,
    accountSnapshotRef,
  })
  const submitter = createSubmitterFixture({
    store,
    accounting,
    stopWorkflow,
    broker: offlineBroker.broker,
    canSubmit: gates.canSubmit,
  })
  const dispatch = createDispatchFixture({
    accounting,
    stopWorkflow,
    getAccountSnapshot: gates.getAccountSnapshot,
  })
  const orderEvents = createOrderEventWorkflow({
    accounting,
    stopWorkflow,
    sharedState,
    state: executionState,
    offlineBroker,
    initialBuyPrice,
    accountSnapshotRef,
    dispatch,
    getAccountSnapshot: gates.getAccountSnapshot,
    evaluateLatestTransition: createIntegrationTransitionEvaluator({
      dispatch,
      state: executionState,
      gates,
      submitter,
    }),
  })
  return {
    offlineBroker,
    executionState,
    accountSnapshotRef,
    ...gates,
    submitter,
    dispatch,
    orderEvents,
  }
}

async function createIntegrationFixture({ placeOrderFailure = false, initialBuyPrice } = {}) {
  const store = createStore()
  const stopResult = await createLegacyPositionReducerStopWorkflow({
    operationalStateStore: store,
  })
  assert.equal(stopResult.ok, true, `Stop workflow initialization failed: ${JSON.stringify(describeResultErrors(stopResult))}`)
  const stopWorkflow = stopResult.data
  const sharedState = createSharedState()
  const fillAppendSnapshots = []
  const mixedSellAppendSnapshots = []
  const initialBuyPositionIdRef = { current: undefined }
  const accounting = createAccountingFixture({
    store,
    sharedState,
    market,
    fillAppendSnapshots,
    mixedSellAppendSnapshots,
    initialBuyPositionIdRef,
  })
  await initializeLegacyInventory({ accounting })
  const runtime = createIntegrationRuntime({
    store,
    accounting,
    stopWorkflow,
    sharedState,
    placeOrderFailure,
    initialBuyPrice,
  })
  return {
    store,
    stopWorkflow,
    accounting,
    sharedState,
    ...runtime,
    fillAppendSnapshots,
    mixedSellAppendSnapshots,
    setInitialBuyPositionId: (positionId) => {
      initialBuyPositionIdRef.current = positionId
    },
  }
}

function updateExecutionMarketState({ fixture, price }) {
  fixture.executionState.prices.set(market.symbol, {
    symbol: market.symbol,
    price,
    timestamp: 1,
  })
  fixture.executionState.books.set(market.symbol, {
    symbol: market.symbol,
    bestBidPrice: subtractDecimal({
      left: price,
      right: "0.01",
    }),
    bestAskPrice: addDecimal({
      left: price,
      right: "0.01",
    }),
    timestamp: 1,
  })
}

async function dispatchInitialBuy({ fixture, initialBuyPrice }) {
  updateExecutionMarketState({
    fixture,
    price: initialBuyPrice,
  })
  return fixture.dispatch({
    symbol: market.symbol,
    state: fixture.executionState,
    isMarketPriceFresh: () => true,
    isStopping: () => false,
    hasBlockingOpenOrdersForSymbol: fixture.hasBlockingOpenOrdersForSymbol,
    authorizeLegacyPositionReducerAction: fixture.authorizeLegacyPositionReducerAction,
    submitLegacyPositionReducerOrder: fixture.submitter.submit,
  })
}

function assertAppliedBuyFillAccounting({ fixture, order, ownership, initialBuyPrice }) {
  assertLegacyPositionReducerOrderOwnership({
    accounting: fixture.accounting,
    order,
  })
  assert.equal(fixture.accounting.getBuyExecutionQuantity({
    cycleId: "integration-cycle-1",
  }), String(pairConfig.orderQuantity))
  assert.equal(fixture.accounting.getBuyExecutionVwap({
    cycleId: "integration-cycle-1",
  }), initialBuyPrice)
  assert.equal(fixture.accounting.getPortfolio().getPosition({
    marketId: market.id,
    positionId: ownership.positionId,
  }).baseQuantity.amount, String(pairConfig.orderQuantity))
  assert.ok(fixture.store.records.some(({ factType }) =>
    factType === "EXECUTION_FILL"))
  assert.equal(fixture.fillAppendSnapshots.at(-1).positionExists, false,
    "The BUY Fill must be durably appended before Portfolio publication.")
}

function createLegacyPositionReducerBuyFill({ order }) {
  return new Fill({
    tradeId: "offline-trade-1",
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    providerInstanceId: "binance-offline-integration",
    providerType: "binance",
    accountId: "offline-integration-account",
    market,
    side: "BUY",
    price: new Money({
      amount: order.limitPrice.amount,
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: String(pairConfig.orderQuantity),
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: multiplyDecimal({
        left: String(pairConfig.orderQuantity),
        right: order.limitPrice.amount,
      }),
      asset: quoteAsset,
    }),
    executedAt: 3,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

function assertRestingSellMatchesPlan({ fixture, sellMarketPrice, recoveryBuyPrice }) {
  const sellOrder = fixture.offlineBroker.getAcknowledgedOrder()
  const sellAction = fixture.submitter.submittedActions.at(-1)
  assert.equal(sellOrder.side, "SELL",
    "The recovery SELL must be the order submitted by the BUY-fill event's automatic policy evaluation.")
  assert.ok(sellAction,
    "The real LPR order submitter must receive the SELL action produced by the profitable SELL policy.")
  assert.equal(compareDecimal({
    left: sellMarketPrice,
    right: sellAction.plan.price,
  }) < 0, true,
  "The deterministic market price must be strictly below the real profitable SELL plan target.")
  const expected = calculateSimpleCycleSellOracle({
    pairConfig,
    initialBuyPrice: recoveryBuyPrice,
    priceTickSize: priceIncrement,
  })
  assert.equal(sellOrder.originalQuantity.amount, expected.totalSellQuantity,
    "The SELL quantity must equal the configured recovery quantity plus the currently eligible legacy slice.")
  assert.equal(sellAction.plan.price, expected.minimumPrice,
    `The production SELL floor must independently cover recovery cost ${expected.recoveryCostBasis}, legacy cost ${expected.legacyCostBasis}, and configured minProfit ${pairConfig.minProfit} across ${expected.totalSellQuantity} units.`)
  assert.equal(sellAction.price, sellAction.plan.price,
    "Below the profitable target, the submitted resting SELL limit must remain exactly at the planned minimum.")
  assert.equal(sellOrder.limitPrice.amount, sellAction.plan.price,
    "The offline broker acknowledgement must preserve the profitable SELL plan price.")
  return {
    sellOrder,
    sellAction,
  }
}

async function assertAppliedBuyFill({ fixture, order, ownership, sellMarketPrice }) {
  const fill = createLegacyPositionReducerBuyFill({
    order,
  })
  const terminalOrder = createFilledOrder({
    order,
    executedQuantity: String(pairConfig.orderQuantity),
    completedAt: 4,
  })
  fixture.offlineBroker.setFills([fill])
  updateExecutionMarketState({
    fixture,
    price: sellMarketPrice,
  })
  const applied = await fixture.orderEvents.processUserDataEvent({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: terminalOrder,
    },
  })
  assert.equal(applied.ok, true, `BUY fill event failed: ${JSON.stringify(describeResultErrors(applied))}`)
  assert.equal(applied.data?.reevaluationTriggered, true,
    "The production user-data handler must invoke the LPR evaluator without a manual follow-up dispatch.")
  assert.deepEqual(fixture.orderEvents.eventLifecycleCalls, ["refresh", "evaluate"],
    "The outer user-data handler must refresh account custody before invoking the production evaluator.")
  assert.equal(applied.data?.submitted, true,
    "The BUY-fill event must submit the eligible profitable resting SELL even while market price is below its limit target.")
  assert.equal(fixture.accountSnapshotRef.baseQuantity, addDecimal({
    left: String(pairConfig.legacyPosition.quantity),
    right: String(pairConfig.orderQuantity),
  }), "Account Spot custody must include the durably applied BUY Fill before the automatic SELL evaluation.")
  const { sellOrder, sellAction } = assertRestingSellMatchesPlan({
    fixture,
    sellMarketPrice,
    recoveryBuyPrice: order.limitPrice.amount,
  })
  assertAppliedBuyFillAccounting({
    fixture,
    order,
    ownership,
    initialBuyPrice: order.limitPrice.amount,
  })
  return {
    fill,
    terminalOrder,
    sellOrder,
    marketBelowProfitableTarget: true,
    sellLimitPriceMatchesPlan: true,
    sellLimitPrice: sellOrder.limitPrice.amount,
    profitableSellTarget: sellAction.plan.price,
    reevaluationTriggered: applied.data?.reevaluationTriggered === true,
    sellSubmittedByBuyFillEvent: applied.data?.submitted === true,
  }
}
function describeResultErrors(result) {
  return (result?.errors ?? []).map((error) => ({
    name: error?.name ?? null,
    code: error?.code ?? null,
    message: error?.message ?? String(error),
    stack: error?.stack ?? null,
    cause: error?.cause?.message ?? null,
    nested: error?.errors?.map((cause) => cause?.message ?? String(cause)) ?? [],
  }))
}

function assertLegacyPositionReducerOrderOwnership({ accounting, order }) {
  const ownership = accounting.getOrderRegistry().getOwnership({
    clientOrderId: order.clientOrderId,
  })
  assert.equal(ownership?.strategyId, "legacy-position-reducer",
    "The order must retain canonical Legacy Position Reducer ownership.")
}

function createFilledOrder({
  order,
  executedQuantity,
  completedAt,
}) {
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
    market: order.market,
    side: order.side,
    type: order.type,
    limitPrice: order.limitPrice,
    originalQuantity: order.originalQuantity,
    executedQuantity: new Quantity({
      amount: executedQuantity,
      asset: order.market.baseAsset,
    }),
    status: "FILLED",
    createdAt: order.createdAt,
    acknowledgedAt: order.acknowledgedAt,
    updatedAt: completedAt,
    completedAt,
  })
}

async function dispatchAtPrice({
  fixture,
  price,
}) {
  updateExecutionMarketState({
    fixture,
    price,
  })
  return fixture.dispatch({
    symbol: market.symbol,
    state: fixture.executionState,
    isMarketPriceFresh: () => true,
    isStopping: () => false,
    hasBlockingOpenOrdersForSymbol: fixture.hasBlockingOpenOrdersForSymbol,
    authorizeLegacyPositionReducerAction: fixture.authorizeLegacyPositionReducerAction,
    submitLegacyPositionReducerOrder: fixture.submitter.submit,
  })
}

async function submitAndAssertRecoverySell({
  fixture,
  ownership,
  sellOrder,
}) {
  const order = sellOrder
  assert.ok(order,
    "The BUY-fill event must already have submitted a recovery SELL before this assertion runs.")
  assert.equal(order.side, "SELL")
  assert.equal(order.originalQuantity.amount, addDecimal({
    left: String(pairConfig.orderQuantity),
    right: String(pairConfig.sellQuantity),
  }), "The production SELL must combine the configured recovery quantity and configured legacy slice exactly.")
  const sellOwnership = fixture.accounting.getOrderRegistry().getOwnership({
    clientOrderId: order.clientOrderId,
  })
  assert.equal(sellOwnership.strategyId, "legacy-position-reducer")
  assert.equal(sellOwnership.purpose, "RECOVERY_SELL")
  assert.equal(sellOwnership.positionId, ownership.positionId)
  assert.equal(sellOwnership.cycleId, ownership.cycleId)
  assert.equal(fixture.accounting.getReservedSellCycle({
    cycleId: ownership.cycleId,
  }).clientOrderId, order.clientOrderId)
  assert.equal(fixture.submitter.unresolved.length, 0)
  return order
}

function createLegacyPositionReducerSellFill({ order, sellExecutionPrice }) {
  return new Fill({
    tradeId: "offline-sell-trade-1",
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
    market,
    side: "SELL",
    price: new Money({
      amount: sellExecutionPrice,
      asset: quoteAsset,
    }),
    quantity: order.originalQuantity,
    quoteQuantity: new Money({
      amount: multiplyDecimal({
        left: order.originalQuantity.amount,
        right: sellExecutionPrice,
      }),
      asset: quoteAsset,
    }),
    executedAt: 5,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

async function processRecoverySellTerminalEvent({ fixture, order, sellExecutionPrice }) {
  const fill = createLegacyPositionReducerSellFill({
    order,
    sellExecutionPrice,
  })
  const terminalOrder = createFilledOrder({
    order,
    executedQuantity: order.originalQuantity.amount,
    completedAt: 6,
  })
  fixture.offlineBroker.setFills([fill])
  return fixture.orderEvents.processUserDataEvent({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: terminalOrder,
    },
  })
}

async function reconcileRecoverySellFill({
  fixture,
  order,
  cycleId,
  sellExecutionPrice,
}) {
  const result = await processRecoverySellTerminalEvent({
    fixture,
    order,
    sellExecutionPrice,
  })
  assert.equal(result.ok, true, `SELL terminal reconciliation failed: ${JSON.stringify(describeResultErrors(result))}`)
  assert.equal(result.data?.terminalFillHistoryReconciled, true,
    "The production user-data workflow must confirm terminal SELL Fill reconciliation.")
  assertLegacyPositionReducerOrderOwnership({
    accounting: fixture.accounting,
    order,
  })
  const cycleOutcome = fixture.accounting.getCycleOutcome({ cycleId })
  const reservation = fixture.accounting.getReservedSellCycle({ cycleId })
  const durableMixedSellRecorded = fixture.store.records.some(({ factType }) =>
    factType === "MIXED_SELL_RECONCILED")
  assert.equal(cycleOutcome.status, "CLOSED")
  assert.equal(reservation, undefined)
  assert.equal(fixture.accounting.getActiveOrders().length, 0)
  const closedCycle = fixture.accounting.getCycleStateForMarket({
    marketId: market.id,
  })
  const closedPosition = fixture.accounting.getPortfolio().getPosition({
    marketId: market.id,
    positionId: closedCycle.positionId,
  })
  assert.equal(closedPosition?.baseQuantity.amount ?? "0", "0",
    "A fully recovered cycle must leave no active recovery quantity.")
  assert.equal(closedPosition?.spent.amount ?? "0", "0",
    "A profitable closed cycle must leave no outstanding recovery cost basis.")
  assert.equal(fixture.accounting.getLegacyPosition({
    marketId: market.id,
  }).remainingQuantity, subtractDecimal({
    left: String(pairConfig.legacyPosition.quantity),
    right: String(pairConfig.sellQuantity),
  }))
  assert.equal(durableMixedSellRecorded, true,
    "The mixed-SELL accounting result must be durably recorded.")
  const appendSnapshot = fixture.mixedSellAppendSnapshots.at(-1)
  const mixedSellDurableBeforeProjectionCommit =
    appendSnapshot?.recoveryBaseQuantity === String(pairConfig.orderQuantity) &&
    appendSnapshot?.legacyRemainingQuantity === String(pairConfig.legacyPosition.quantity) &&
    appendSnapshot?.cycleStatus !== "CLOSED"
  return {
    applied: cycleOutcome.status === "CLOSED" && durableMixedSellRecorded,
    mixedSellDurableBeforeProjectionCommit,
    cycleClosed: cycleOutcome.status === "CLOSED",
    reservationReleased: reservation === undefined,
    durableMixedSellRecorded,
  }
}

async function submitNextCycleBuy({
  fixture,
  previousCycleId,
  sellExecutionPrice,
}) {
  const result = await dispatchAtPrice({
    fixture,
    price: sellExecutionPrice,
  })
  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(result.data.submitted, true,
    `A closed prior cycle must allow the real BUY policy to submit the next cycle's initial BUY. Actual transition: ${JSON.stringify(describeResultErrors(result))}`)
  const order = fixture.offlineBroker.getAcknowledgedOrder()
  assert.equal(order.side, "BUY")
  const ownership = fixture.accounting.getOrderRegistry().getOwnership({
    clientOrderId: order.clientOrderId,
  })
  assert.notEqual(ownership.cycleId, previousCycleId)
  assert.equal(ownership.purpose, "RECOVERY_BUY")
  return {
    submitted: result.data.submitted,
    side: order.side,
    nextCycleIdentityDistinct: ownership.cycleId !== previousCycleId,
  }
}

async function completeInitialBuy({ fixture, initialBuyPrice, sellMarketPrice }) {
  const initialBuy = await dispatchInitialBuy({
    fixture,
    initialBuyPrice,
  })
  assert.equal(initialBuy.ok, true, `Initial BUY dispatch failed: ${JSON.stringify(describeResultErrors(initialBuy))}`)
  assert.equal(initialBuy.data?.submitted, true, `Initial BUY was not submitted: ${JSON.stringify(describeResultErrors(initialBuy))}`)
  const buyOrder = fixture.offlineBroker.getAcknowledgedOrder()
  assert.equal(buyOrder.side, "BUY")
  const ownership = fixture.accounting.getOrderRegistry().getOwnership({
    clientOrderId: buyOrder.clientOrderId,
  })
  assert.equal(ownership.purpose, "RECOVERY_BUY")
  fixture.setInitialBuyPositionId(ownership.positionId)
  const buyFillProgress = await assertAppliedBuyFill({
    fixture,
    order: buyOrder,
    ownership,
    sellMarketPrice,
  })
  assert.equal(fixture.accounting.getActiveOrders().length, 1,
    "The confirmed BUY-fill event must leave exactly one active recovery SELL in the shared order registry.")
  assert.equal(fixture.accounting.getActiveOrders()[0].side, "SELL",
    "The only active order after the BUY-fill event must be the automatically submitted recovery SELL.")
  return {
    ownership,
    initialBuySubmitted: initialBuy.data.submitted,
    sellOrder: buyFillProgress.sellOrder,
    buyFillReevaluationTriggered: buyFillProgress.reevaluationTriggered,
    sellSubmittedByBuyFillEvent: buyFillProgress.sellSubmittedByBuyFillEvent,
    marketBelowProfitableTarget: buyFillProgress.marketBelowProfitableTarget,
    sellLimitPriceMatchesPlan: buyFillProgress.sellLimitPriceMatchesPlan,
    sellLimitPrice: buyFillProgress.sellLimitPrice,
    profitableSellTarget: buyFillProgress.profitableSellTarget,
  }
}
function assertThreeOrderSubmissionsWereDurable({ fixture }) {
  assert.deepEqual(fixture.store.records
    .filter(({ factType }) => ["ORDER_SUBMISSION_INTENT", "ORDER_SUBMISSION_OUTCOME"].includes(factType))
    .map(({ factType }) => factType), [
    "ORDER_SUBMISSION_INTENT",
    "ORDER_SUBMISSION_OUTCOME",
    "ORDER_SUBMISSION_INTENT",
    "ORDER_SUBMISSION_OUTCOME",
    "ORDER_SUBMISSION_INTENT",
    "ORDER_SUBMISSION_OUTCOME",
  ])
}

async function runNamedStep({ name, operation } = {}) {
  try {
    return await operation()
  } catch (error) {
    throw new Error(`RS-005-016 step ${name} failed: ${error.message}`, {
      cause: error,
    })
  }
}

async function completeRecoverySellAndNextCycle({ fixture, buyProgress, sellExecutionPrice }) {
  const sellOrder = await runNamedStep({
    name: "submitAndAssertRecoverySell",
    operation: () => submitAndAssertRecoverySell({
      fixture,
      ownership: buyProgress.ownership,
      sellOrder: buyProgress.sellOrder,
    }),
  })
  const sellAccounting = await runNamedStep({
    name: "reconcileRecoverySellFill",
    operation: () => reconcileRecoverySellFill({
      fixture,
      order: sellOrder,
      cycleId: buyProgress.ownership.cycleId,
      sellExecutionPrice,
    }),
  })
  const nextBuy = await runNamedStep({
    name: "submitNextCycleBuy",
    operation: () => submitNextCycleBuy({
      fixture,
      previousCycleId: buyProgress.ownership.cycleId,
      sellExecutionPrice,
    }),
  })
  await runNamedStep({
    name: "assertThreeOrderSubmissionsWereDurable",
    operation: async () => assertThreeOrderSubmissionsWereDurable({ fixture }),
  })
  return {
    sellOrder,
    sellAccounting,
    nextBuy,
  }
}

async function runRealPolicyRecoverySellScenario({ input }) {
  const fixture = await runNamedStep({
    name: "createIntegrationFixture",
    operation: () => createIntegrationFixture({
      initialBuyPrice: input.initialBuyPrice,
    }),
  })
  const buyProgress = await runNamedStep({
    name: "completeInitialBuy",
    operation: () => completeInitialBuy({
      fixture,
      initialBuyPrice: input.initialBuyPrice,
      sellMarketPrice: input.sellMarketPrice,
    }),
  })
  const { sellOrder, sellAccounting, nextBuy } = await completeRecoverySellAndNextCycle({
    fixture,
    buyProgress,
    sellExecutionPrice: input.sellExecutionPrice,
  })
  return {
    output: {
      initialBuySubmitted: buyProgress.initialBuySubmitted,
      buyFillApplied: true,
      mixedSellSubmitted: sellOrder.side === "SELL",
      sellReservationCreated: true,
      terminalSellFillReconciled: sellAccounting.applied,
      durableMixedAccountingRecorded: sellAccounting.durableMixedSellRecorded,
      priorCycleClosed: sellAccounting.cycleClosed,
      sellReservationReleased: sellAccounting.reservationReleased,
      nextBuySubmitted: nextBuy.submitted,
      nextCycleIdentityDistinct: nextBuy.nextCycleIdentityDistinct,
      restingSellSubmittedBelowMarket: buyProgress.marketBelowProfitableTarget,
      sellLimitPriceMatchesProfitablePlan: buyProgress.sellLimitPriceMatchesPlan,
    },
    evidence: {
      sellMarketPrice: input.sellMarketPrice,
      profitableSellTarget: buyProgress.profitableSellTarget,
      sellLimitPrice: buyProgress.sellLimitPrice,
      marketBelowProfitableTarget: buyProgress.marketBelowProfitableTarget,
      sellLimitPriceMatchesPlan: buyProgress.sellLimitPriceMatchesPlan,
      buyFillDurableBeforePortfolioCommit:
        fixture.fillAppendSnapshots[0]?.positionExists === false,
      mixedSellDurableBeforeProjectionCommit:
        sellAccounting.mixedSellDurableBeforeProjectionCommit,
      buyFillReevaluationTriggered: buyProgress.buyFillReevaluationTriggered,
      sellSubmittedByBuyFillEvent: buyProgress.sellSubmittedByBuyFillEvent,
      postFillEvaluationSequence: fixture.orderEvents.eventLifecycleCalls,
      userDataEventCount: fixture.orderEvents.events.length,
      userDataEvents: fixture.orderEvents.events.map((event) => ({
        eventType: event.eventType,
        executionType: event.executionType,
        orderStatus: event.executedOrder.status,
      })),
      pauseCount: fixture.orderEvents.pauseCalls.length,
      offlineBrokerCalls: fixture.offlineBroker.calls,
    },
  }
}

const EXPECTED_SIMPLE_CYCLE = Object.freeze({
  initialBuySubmitted: true,
  buyFillApplied: true,
  mixedSellSubmitted: true,
  sellReservationCreated: true,
  terminalSellFillReconciled: true,
  durableMixedAccountingRecorded: true,
  priorCycleClosed: true,
  sellReservationReleased: true,
  nextBuySubmitted: true,
  nextCycleIdentityDistinct: true,
  restingSellSubmittedBelowMarket: true,
  sellLimitPriceMatchesProfitablePlan: true,
})

function createPostFillEventAssertion({ evidence }) {
  return Object.freeze({
    name: "outer user-data handler refreshes account custody and submits recovery SELL",
    passed: evidence.buyFillReevaluationTriggered &&
      evidence.sellSubmittedByBuyFillEvent &&
      evidence.postFillEvaluationSequence.join(",") === "refresh,evaluate",
    actual: {
      reevaluationTriggered: evidence.buyFillReevaluationTriggered,
      sellSubmittedByBuyFillEvent: evidence.sellSubmittedByBuyFillEvent,
      postFillEvaluationSequence: evidence.postFillEvaluationSequence,
    },
    expected: {
      reevaluationTriggered: true,
      sellSubmittedByBuyFillEvent: true,
      postFillEvaluationSequence: ["refresh", "evaluate"],
    },
  })
}

function createRestingSellPlanAssertion({ evidence }) {
  return Object.freeze({
    name: "BUY-fill event submits the profitable resting SELL while market is below its target",
    passed: evidence.marketBelowProfitableTarget &&
      evidence.sellLimitPriceMatchesPlan &&
      compareDecimal({
        left: evidence.sellMarketPrice,
        right: evidence.profitableSellTarget,
      }) < 0,
    actual: {
      sellMarketPrice: evidence.sellMarketPrice,
      profitableSellTarget: evidence.profitableSellTarget,
      sellLimitPrice: evidence.sellLimitPrice,
      marketBelowProfitableTarget: evidence.marketBelowProfitableTarget,
      sellLimitPriceMatchesPlan: evidence.sellLimitPriceMatchesPlan,
    },
    expected: {
      marketBelowProfitableTarget: true,
      sellLimitPriceMatchesPlan: true,
    },
  })
}

function createScenarioAssertions({ output, evidence }) {
  const assertions = Object.entries(EXPECTED_SIMPLE_CYCLE).map(([name, expected]) =>
    Object.freeze({
      name,
      passed: output[name] === expected,
      actual: output[name],
      expected,
    }))
  assertions.push(createPostFillEventAssertion({ evidence }))
  assertions.push(createRestingSellPlanAssertion({ evidence }))
  assertions.push(Object.freeze({
    name: "BUY Fill append precedes Portfolio publication",
    passed: evidence.buyFillDurableBeforePortfolioCommit,
    actual: evidence.buyFillDurableBeforePortfolioCommit,
    expected: true,
  }))
  assertions.push(Object.freeze({
    name: "mixed-SELL append precedes both accounting projection commits",
    passed: evidence.mixedSellDurableBeforeProjectionCommit,
    actual: evidence.mixedSellDurableBeforeProjectionCommit,
    expected: true,
  }))
  assertions.push(Object.freeze({
    name: "BUY and SELL terminal updates enter the production user-data event workflow",
    passed: evidence.userDataEventCount === 2 &&
      evidence.userDataEvents.every((event) =>
        event.eventType === "executionReport" &&
        event.executionType === "TRADE" &&
        event.orderStatus === "FILLED"),
    actual: evidence.userDataEvents,
    expected: 2,
  }))
  assertions.push(Object.freeze({
    name: "all broker interactions use the deterministic offline broker port",
    passed: evidence.offlineBrokerCalls.placeOrder === 3 &&
      evidence.offlineBrokerCalls.getFills === 2,
    actual: evidence.offlineBrokerCalls,
    expected: {
      placeOrder: 3,
      getFills: 2,
    },
  }))
  assertions.push(Object.freeze({
    name: "the event workflow does not request an emergency pause",
    passed: evidence.pauseCount === 0,
    actual: evidence.pauseCount,
    expected: 0,
  }))
  return Object.freeze(assertions)
}

function createScenarioTrace({ evidence }) {
  return Object.freeze([
    Object.freeze({
      id: "initial-buy",
      kind: "production-application",
      label: "Dispatch the initial Legacy Position Reducer BUY",
      source: "createLegacyPositionReducerRuntimeDispatch",
    }),
    Object.freeze({
      id: "buy-terminal-event",
      kind: "production-event-workflow",
      label: "Reconcile the canonical BUY Fill from the terminal user-data event",
      source: "makeOrderEventWorkflow.processUserDataEventTransition",
      outputs: evidence.userDataEvents[0],
    }),
    Object.freeze({
      id: "recovery-sell",
      kind: "production-application",
      label: "Submit the profitable resting mixed SELL during BUY-fill event reevaluation",
      source: "createUserDataEventHandler → tradingEngine.evaluateLatest → createLegacyPositionReducerRuntimeDispatch",
    }),
    Object.freeze({
      id: "sell-terminal-event",
      kind: "production-event-workflow",
      label: "Reconcile the terminal SELL through the user-data event workflow",
      source: "makeOrderEventWorkflow.processUserDataEventTransition",
      outputs: evidence.userDataEvents[1],
    }),
    Object.freeze({
      id: "mixed-sell-accounting",
      kind: "production-application",
      label: "Commit the mixed SELL accounting through the terminal event callback",
      source: "createLegacyPositionReducerAccountingWorkflow.reconcileTerminalMixedSell",
    }),
    Object.freeze({
      id: "next-buy",
      kind: "production-application",
      label: "Submit the next BUY after the previous cycle closes",
      source: "createLegacyPositionReducerRuntimeDispatch",
    }),
  ])
}

export async function executeProductionSimpleCycleScenario({
  definition,
  runId,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  if (!isDeepStrictEqual(input, definition.input)) {
    throw new Error("Scenario input must match the canonical deterministic cycle case")
  }
  const result = await runRealPolicyRecoverySellScenario({ input })
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const assertions = createScenarioAssertions(result)
  return Object.freeze({
    runId,
    strategyId: "legacy-position-reducer",
    scenarioId: definition.id,
    scenarioName: definition.name,
    input,
    output: result.output,
    expected: EXPECTED_SIMPLE_CYCLE,
    assertions,
    passed: assertions.every((assertion) => assertion.passed),
    trace: createScenarioTrace({ evidence: result.evidence }),
    diagnostics: Object.freeze([]),
    source: "production-application-event-workflow",
  })
}
