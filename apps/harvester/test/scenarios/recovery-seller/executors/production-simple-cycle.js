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
import { addDecimal, multiplyDecimal, subtractDecimal, toResult } from "@coinzilla/utils"
import { createSubmissionGate } from "../../../../src/use-cases/create-submission-gate.js"
import { allocateOrderCommitments } from "../../../../src/domain/orders/allocate-order-commitments.js"
import { createLegacyPositionReducerActionAuthorizer } from "../../../../src/use-cases/strategies/recovery-seller/create-action-authorizer.js"
import { isPostOnlyOrderCrossing } from "../../../../src/use-cases/conservative-trading-engine.js"
import { legacyPositionReducerPairs } from "../../../../legacy-position-reducer.js"
import tokenSpecification from "../../../../token-specification.json" with { type: "json" }
import { Portfolio } from "../../../../src/domain/portfolio/portfolio.js"
import { OrderRegistry } from "../../../../src/domain/orders/order-registry.js"
import { createMixedSellFillAllocation } from "../../../../src/domain/strategies/recovery-seller/mixed-sell-fill-allocation.js"
import {
  createMixedSellFillReconciliation,
  stageMixedSellFillAllocation,
} from "../../../../src/domain/strategies/recovery-seller/mixed-sell-fill-reconciliation.js"
import {
  createLegacyPosition,
  createLegacyPositionAccounting,
} from "../../../../src/domain/strategies/recovery-seller/legacy-position.js"
import { createLegacyPositionReducerRuntimeDispatch } from "../../../../src/bootstrap/create-legacy-position-reducer-runtime-dispatch.js"
import { evaluateLegacyPositionReducerBuyDecision } from "../../../../src/domain/strategies/recovery-seller/evaluate-buy-decision.js"
import { createLegacyPositionReducerAccountingWorkflow } from "../../../../src/use-cases/strategies/recovery-seller/create-accounting-workflow.js"
import { createLegacyPositionReducerOrderSubmitter } from "../../../../src/use-cases/strategies/recovery-seller/create-order-submitter.js"
import { createLegacyPositionReducerStopWorkflow } from "../../../../src/use-cases/strategies/recovery-seller/create-stop-workflow.js"
import { makeOrderEventWorkflow } from "../../../../src/use-cases/order-event-workflow.js"
import { createUserDataEventHandler } from "../../../../src/bootstrap/user-data/create-user-data-event-handler.js"
import { StrategyId } from "../../../../src/domain/strategies/strategy-ids.js"
import {
  createConservativeEngineState,
  createRecoveryManagedCancellationState,
} from "../../../../src/use-cases/strategies/coin-grabber-conservative/create-engine-state.js"
import { createConservativeExecutionFillAccounting } from "../../../../src/use-cases/strategies/coin-grabber-conservative/create-execution-fill-accounting.js"

// This offline scenario has no third-asset commissions. Supply the planner's
// required explicit zero valuation; production must not infer zero when it is missing.
const pairConfig = Object.freeze({
  ...legacyPositionReducerPairs.ARBUSDT,
  makerPercent: 0,
  takerPercent: 0,
  thirdAssetFeeQuoteValue: "0",
})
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
    stopping: false,
    shutdownRecoverySubmissionAllowed: false,
    tradingEnabled: true,
  }
}

function resolveFreeBalanceAmount({
  assetId,
  baseAssetMetadata,
  quoteAssetMetadata,
  baseQuantity,
  quoteQuantity,
}) {
  if (assetId === quoteAssetMetadata.id) {
    return quoteQuantity
  }
  if (assetId === baseAssetMetadata.id) {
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
        baseAssetMetadata: baseAsset,
        quoteAssetMetadata: quoteAsset,
        baseQuantity,
        quoteQuantity,
      }),
    }),
    getPortfolioBaseQuantityBaseline: () => "0",
    getAdditionalTrackedBaseQuantityBaseline: () => baseQuantity,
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
    submit,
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

function createMixedSellEventReconciler({ accounting, sharedState }) {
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
    return result
  }
}

function createOrderEventWorkflowAccountingCallbacks({
  accounting,
  executionState,
  sharedState,
  fillAccounting,
  failUnexpected,
}) {
  return {
    updateTradingAccounting: async ({ order }) => {
      if (order?.strategyId !== StrategyId.LEGACY_POSITION_REDUCER) {
        throw new Error("Unexpected non-LPR order entered the isolated LPR accounting scenario")
      }
      return toResult({
        data: {
          applied: false,
          delegatedToLegacyPositionReducer: true,
        },
      })
    },
    updateLegacyPositionReducerAccounting: ({ fill }) => accounting.applyBuyFill({ fill }),
    recordBuyExecutionFill: fillAccounting.recordBuyExecutionFill,
    recordSellExecutionFill: fillAccounting.recordSellExecutionFill,
    reconcileLegacyPositionReducerMixedSell: createMixedSellEventReconciler({
      accounting,
      sharedState,
    }),
    assertReconciledSellExecution: fillAccounting.assertReconciledSellExecution,
    getReconciledBuyExecutionPrice: ({ order }) => {
      const ownership = executionState.registry.getOwnership({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      })
      if (ownership?.strategyId !== StrategyId.LEGACY_POSITION_REDUCER) {
        return toResult({
          error: new Error("Reconciled BUY price requires canonical LPR order ownership"),
        })
      }
      return toResult({
        data: {
          price: accounting.getBuyExecutionVwap({ cycleId: ownership.cycleId }),
        },
      })
    },
    completeRecoveryCycle: failUnexpected("completeRecoveryCycle"),
    publishRecoveryCycleNotCompleted: failUnexpected("publishRecoveryCycleNotCompleted"),
  }
}

function createOrderEventWorkflowSafetyCallbacks({
  pauseCalls,
  stopWorkflow,
  cancellationState,
  sharedState,
  executionState,
  dispatchTransition,
  failUnexpected,
}) {
  return {
    pause: async (reason) => {
      pauseCalls.push(reason)
      throw new Error("Unexpected safety pause in the successful LPR simple-cycle scenario")
    },
    latchLegacyPositionReducerStop: stopWorkflow.latch,
    resolveRecoveryManagedCancellation: cancellationState.resolveRecoveryManagedCancellation,
    cancelAndReconcileRecoverySells: failUnexpected("cancelAndReconcileRecoverySells"),
    evaluateLatestTransition: async ({ symbol }) => dispatchTransition({
      symbol,
      source: "user-data-event",
    }),
    isStopping: () => sharedState.stopping === true,
    onUnownedExternalOrderObserved: failUnexpected("onUnownedExternalOrderObserved"),
    isCurrentProcessClientOrderId: ({ clientOrderId, brokerOrderId }) => {
      const order = executionState.registry.getOrder({ clientOrderId })
      const ownership = executionState.registry.getOwnership({
        clientOrderId,
        brokerOrderId: brokerOrderId ?? order?.brokerOrderId,
      })
      return Boolean(order && ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER)
    },
  }
}

function createOrderEventWorkflowObservability() {
  const pauseCalls = []
  const unexpectedCallbacks = []
  const publishedEvents = []
  const loggerEntries = []
  const events = []
  const eventPublisher = {
    publish: async (event) => {
      publishedEvents.push(event)
      return toResult({ data: { published: true } })
    },
    flush: async () => toResult({ data: { flushed: true } }),
  }
  const logger = Object.fromEntries(["debug", "info", "warn", "error"].map((level) => [
    level,
    (...args) => loggerEntries.push({
      level,
      args,
    }),
  ]))
  const failUnexpected = (name) => async (...args) => {
    unexpectedCallbacks.push({
      name,
      args,
    })
    throw new Error(`Unexpected ${name} callback in the production LPR simple-cycle scenario`)
  }
  return {
    pauseCalls,
    unexpectedCallbacks,
    publishedEvents,
    loggerEntries,
    events,
    eventPublisher,
    logger,
    failUnexpected,
  }
}

function createUserDataTradingEngine({ workflow, dispatchTransition }) {
  const results = {
    process: undefined,
    evaluation: undefined,
  }
  const tradingEngine = {
    processUserDataEvent: async ({ event, recoveryMode }) => {
      results.process = await workflow.processUserDataEventTransition({
        event,
        recoveryMode,
      })
      return results.process
    },
    evaluateLatest: async ({ symbol }) => {
      results.evaluation = await dispatchTransition({
        symbol,
        source: "user-data-event",
      })
      return results.evaluation
    },
  }
  return {
    tradingEngine,
    results,
  }
}

function createUserDataEventState() {
  return {
    eventQueue: Promise.resolve(),
    eventSequence: 0,
    intakeStopped: false,
    requiresReconciliation: false,
    recoveryTask: null,
    initialAccountSnapshotReady: true,
    accountingFailed: false,
    safetyHaltRequired: false,
    recoveryGeneration: 0,
    ready: true,
    status: "READY",
  }
}

function createProductionUserDataEventHandler({
  state,
  tradingEngine,
  accounting,
  stopWorkflow,
  sharedState,
  logger,
  refreshAccountSnapshot,
}) {
  return createUserDataEventHandler({
    state,
    getTradingEngine: () => tradingEngine,
    isTradingEnabled: () => true,
    isStopped: () => sharedState.stopping === true,
    refreshAccountSnapshot,
    logger,
    onUserDataEvent: async () => {},
    getPortfolio: () => accounting.getPortfolio(),
    getRecoveryLedger: () => undefined,
    updatePortfolio: async () => {},
    updateTradingAccounting: async () => {},
    cancelOwnedBuysAfterAccountingFailure: async () => {
      throw new Error("Unexpected cancelOwnedBuysAfterAccountingFailure callback in the production LPR simple-cycle scenario")
    },
    resumeDeferredStrategyEvaluations: () => {},
    onSafetyBlockerRaised: stopWorkflow.latch,
  })
}

function createOrderEventProcessor({
  events,
  state,
  results,
  handleUserDataEvent,
}) {
  return async ({ event }) => {
    events.push(event)
    results.process = undefined
    results.evaluation = undefined
    handleUserDataEvent({ event })
    await state.eventQueue
    if (!results.process) {
      return toResult({
        error: new Error("Production user-data event handler did not process the submitted event"),
      })
    }
    if (results.evaluation && !results.evaluation.ok) {
      return results.evaluation
    }
    return toResult({
      data: {
        ...results.process.data,
        postFillTransition: results.evaluation?.data ?? null,
      },
    })
  }
}

function createOrderEventWorkflow({
  accounting,
  stopWorkflow,
  sharedState,
  executionState,
  offlineBroker,
  dispatchTransition,
  refreshAccountSnapshot,
}) {
  const observability = createOrderEventWorkflowObservability()
  const fillAccounting = createConservativeExecutionFillAccounting({ state: executionState })
  const cancellationState = createRecoveryManagedCancellationState({ state: executionState })
  const workflow = makeOrderEventWorkflow({
    state: executionState,
    broker: offlineBroker.broker,
    eventPublisher: observability.eventPublisher,
    requireProviderProvenance: true,
    pairs: {
      [market.symbol]: {
        minProfit: String(pairConfig.minProfit),
        keepQuantity: String(pairConfig.keepQuantity ?? "0"),
      },
    },
    logger: observability.logger,
    ...createOrderEventWorkflowAccountingCallbacks({
      accounting,
      executionState,
      sharedState,
      fillAccounting,
      failUnexpected: observability.failUnexpected,
    }),
    ...createOrderEventWorkflowSafetyCallbacks({
      pauseCalls: observability.pauseCalls,
      stopWorkflow,
      cancellationState,
      sharedState,
      executionState,
      dispatchTransition,
      failUnexpected: observability.failUnexpected,
    }),
  })
  const userDataEventState = createUserDataEventState()
  const { tradingEngine, results } = createUserDataTradingEngine({
    workflow,
    dispatchTransition,
  })
  const handleUserDataEvent = createProductionUserDataEventHandler({
    state: userDataEventState,
    tradingEngine,
    accounting,
    stopWorkflow,
    sharedState,
    logger: observability.logger,
    refreshAccountSnapshot,
  })
  return {
    events: observability.events,
    pauseCalls: observability.pauseCalls,
    unexpectedCallbacks: observability.unexpectedCallbacks,
    publishedEvents: observability.publishedEvents,
    loggerEntries: observability.loggerEntries,
    state: executionState,
    processUserDataEvent: createOrderEventProcessor({
      events: observability.events,
      state: userDataEventState,
      results,
      handleUserDataEvent,
    }),
  }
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

function createProductionGates({
  executionState,
  accounting,
  stopWorkflow,
  accountSnapshotRef,
  sharedState,
}) {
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
    getAdditionalTrackedBaseQuantity: accounting.getAdditionalTrackedBaseQuantity,
    getAdditionalTrackedQuoteCashFlow: accounting.getAdditionalTrackedQuoteCashFlow,
    allocateOrderCommitments,
  })
  const canSubmit = createSubmissionGate({
    state: executionState,
    isLegacyPositionReducerBuyAdmissionBlocked: stopWorkflow.isBuyAdmissionBlocked,
    isLegacyPositionReducerSellAdmissionBlocked: stopWorkflow.isSellAdmissionBlocked,
    isStopping: () => sharedState.stopping === true,
    isShutdownRecoverySubmissionAllowed: () => sharedState.shutdownRecoverySubmissionAllowed === true,
    hasBlockingOpenOrdersForSymbol,
    canTrade: () => sharedState.tradingEnabled === true,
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
  })
  return {
    getAccountSnapshot,
    hasBlockingOpenOrdersForSymbol,
    authorizeLegacyPositionReducerAction,
    canSubmit,
  }
}

function createSharedOrderRegistryInitialState({ sharedState }) {
  const initialState = {}
  Object.defineProperty(initialState, "orderRegistry", {
    enumerable: true,
    get: () => sharedState.orderRegistry,
    set: (registry) => {
      sharedState.orderRegistry = registry
    },
  })
  return initialState
}

function createIntegrationRuntimeDependencies({
  store,
  accounting,
  stopWorkflow,
  sharedState,
  placeOrderFailure,
}) {
  const offlineBroker = createOfflineBroker({ placeOrderFailure })
  const executionState = createConservativeEngineState({
    initialState: createSharedOrderRegistryInitialState({ sharedState }),
    pairs: { [market.symbol]: pairConfig },
    sharedAccountState: sharedState,
  })
  const accountSnapshotRef = {
    baseQuantity: String(pairConfig.legacyPosition.quantity),
    quoteQuantity: String(pairConfig.investment),
  }
  const gates = createProductionGates({
    executionState,
    accounting,
    stopWorkflow,
    accountSnapshotRef,
    sharedState,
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
  return {
    offlineBroker,
    executionState,
    accountSnapshotRef,
    gates,
    submitter,
    dispatch,
  }
}

function createRuntimeTransitionDispatcher({
  dispatch,
  executionState,
  sharedState,
  gates,
  submitter,
  transitionDispatches,
}) {
  return async ({ symbol = market.symbol, source = "market-tick" } = {}) => {
    const result = await dispatch({
      symbol,
      state: executionState,
      isMarketPriceFresh: () => true,
      isStopping: () => sharedState.stopping === true,
      hasBlockingOpenOrdersForSymbol: gates.hasBlockingOpenOrdersForSymbol,
      authorizeLegacyPositionReducerAction: gates.authorizeLegacyPositionReducerAction,
      submitLegacyPositionReducerOrder: submitter.submit,
    })
    transitionDispatches.push({
      source,
      symbol,
      result,
    })
    return result
  }
}

function createIntegrationRuntime({
  store,
  accounting,
  stopWorkflow,
  sharedState,
  placeOrderFailure,
}) {
  const dependencies = createIntegrationRuntimeDependencies({
    store,
    accounting,
    stopWorkflow,
    sharedState,
    placeOrderFailure,
  })
  const {
    offlineBroker,
    executionState,
    accountSnapshotRef,
    gates,
    submitter,
    dispatch,
  } = dependencies
  const transitionDispatches = []
  const dispatchTransition = createRuntimeTransitionDispatcher({
    dispatch,
    executionState,
    sharedState,
    gates,
    submitter,
    transitionDispatches,
  })
  const orderEvents = createOrderEventWorkflow({
    accounting,
    stopWorkflow,
    sharedState,
    executionState,
    offlineBroker,
    dispatchTransition,
    refreshAccountSnapshot: gates.getAccountSnapshot,
  })
  return {
    offlineBroker,
    executionState,
    accountSnapshotRef,
    ...gates,
    submitter,
    dispatch,
    dispatchTransition,
    transitionDispatches,
    orderEvents,
  }
}

async function createIntegrationFixture({ placeOrderFailure = false } = {}) {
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

function updateExecutionMarketState({
    fixture,
    price,
  }) {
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
  return dispatchAtPrice({
    fixture,
    price: initialBuyPrice,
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

async function assertAppliedBuyFill({ fixture, order, ownership, initialBuyPrice, sellPrice }) {
  const fill = new Fill({
    tradeId: "offline-trade-1",
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    providerInstanceId: "binance-offline-integration",
    providerType: "binance",
    accountId: "offline-integration-account",
    market,
    side: "BUY",
    price: new Money({
      amount: initialBuyPrice,
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: String(pairConfig.orderQuantity),
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: multiplyDecimal({
        left: String(pairConfig.orderQuantity),
        right: initialBuyPrice,
      }),
      asset: quoteAsset,
    }),
    executedAt: 3,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
  const terminalOrder = createFilledOrder({
    order,
    executedQuantity: String(pairConfig.orderQuantity),
    completedAt: 4,
  })
  updateExecutionMarketState({
    fixture,
    price: sellPrice,
  })
  fixture.offlineBroker.setFills([fill])
  const applied = await fixture.orderEvents.processUserDataEvent({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: terminalOrder,
    },
  })
  assert.equal(applied.ok, true, `BUY fill event failed: ${JSON.stringify(describeResultErrors(applied))}`)
  assert.equal(applied.data?.reevaluate, true,
    "The production user-data workflow must schedule the next LPR policy evaluation after a confirmed BUY Fill.")
  assertAppliedBuyFillAccounting({
    fixture,
    order,
    ownership,
    initialBuyPrice,
  })
  return {
    fill,
    terminalOrder,
  }
}
function describeResultErrors(result) {
  return (result?.errors ?? []).map((error) => ({
    name: error?.name ?? null,
    code: error?.code ?? null,
    message: error?.message ?? String(error),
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

async function dispatchAtPrice({ fixture, price }) {
  updateExecutionMarketState({
    fixture,
    price,
  })
  return fixture.dispatchTransition({
    symbol: market.symbol,
    source: "market-tick",
  })
}

async function submitAndAssertRecoverySell({ fixture, ownership }) {
  const transition = fixture.transitionDispatches.filter(({ source }) =>
    source === "user-data-event").at(0)
  assert.equal(transition?.result?.ok, true,
    `BUY-fill event reevaluation failed: ${JSON.stringify(describeResultErrors(transition?.result))}`)
  assert.equal(transition?.result?.data?.submitted, true,
    "The BUY terminal event must automatically submit the recovery SELL through the production evaluator.")
  assert.equal(transition?.result?.data?.decision?.action, "SELL",
    "The BUY terminal event must dispatch the actual LPR SELL decision.")
  const order = fixture.offlineBroker.getAcknowledgedOrder()
  assert.equal(order.side, "SELL")
  assert.equal(order.originalQuantity.amount, addDecimal({
    left: String(pairConfig.orderQuantity),
    right: String(pairConfig.sellQuantity),
  }), "The production SELL must combine the configured recovery quantity and configured legacy slice exactly.")
  const sellOwnership = fixture.accounting.getOrderRegistry().getOwnership({
    clientOrderId: order.clientOrderId,
  })
  assert.equal(sellOwnership.strategyId, StrategyId.LEGACY_POSITION_REDUCER)
  assert.equal(sellOwnership.purpose, "RECOVERY_SELL")
  assert.equal(sellOwnership.positionId, ownership.positionId)
  assert.equal(sellOwnership.cycleId, ownership.cycleId)
  assert.equal(fixture.accounting.getReservedSellCycle({
    cycleId: ownership.cycleId,
  }).clientOrderId, order.clientOrderId)
  assert.equal(fixture.accounting.getActiveOrders().length, 1,
    "The BUY-fill event must create exactly one active recovery SELL.")
  assert.equal(fixture.submitter.unresolved.length, 0)
  return order
}

function createLegacyPositionReducerSellFill({ order, sellPrice }) {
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
      amount: sellPrice,
      asset: quoteAsset,
    }),
    quantity: order.originalQuantity,
    quoteQuantity: new Money({
      amount: multiplyDecimal({
        left: order.originalQuantity.amount,
        right: sellPrice,
      }),
      asset: quoteAsset,
    }),
    executedAt: 5,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

async function processRecoverySellTerminalEvent({ fixture, order, sellPrice }) {
  const fill = createLegacyPositionReducerSellFill({
    order,
    sellPrice,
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
  sellPrice,
  nextBuyPrice,
}) {
  updateExecutionMarketState({
    fixture,
    price: nextBuyPrice,
  })
  const result = await processRecoverySellTerminalEvent({
    fixture,
    order,
    sellPrice,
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
  const closedCycle = fixture.accounting.getCycleStateForMarket({ marketId: market.id })
  const closedPosition = fixture.accounting.getPortfolio().getPosition({
    marketId: market.id,
    positionId: closedCycle.positionId,
  })
  assert.equal(closedPosition?.baseQuantity.amount ?? "0", "0",
    "A fully recovered cycle must leave no active recovery quantity.")
  assert.equal(closedPosition?.spent.amount ?? "0", "0",
    "A profitable closed cycle must leave no outstanding recovery cost basis.")
  assert.equal(fixture.accounting.getLegacyPosition({ marketId: market.id }).remainingQuantity,
    subtractDecimal({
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

async function submitNextCycleBuy({ fixture, previousCycleId }) {
  const transition = fixture.transitionDispatches.filter(({ source }) =>
    source === "user-data-event").at(-1)
  assert.equal(transition?.result?.ok, true,
    `SELL-fill event reevaluation failed: ${JSON.stringify(describeResultErrors(transition?.result))}`)
  assert.equal(transition?.result?.data?.submitted, true,
    "The terminal SELL event must automatically submit the next BUY through the production evaluator.")
  assert.equal(transition?.result?.data?.decision?.action, "BUY",
    "The terminal SELL event must dispatch the actual next-cycle BUY decision.")
  const order = fixture.offlineBroker.getAcknowledgedOrder()
  assert.equal(order.side, "BUY")
  const ownership = fixture.accounting.getOrderRegistry().getOwnership({
    clientOrderId: order.clientOrderId,
  })
  assert.notEqual(ownership.cycleId, previousCycleId)
  assert.equal(ownership.purpose, "RECOVERY_BUY")
  assert.equal(fixture.accounting.getActiveOrders().length, 1,
    "The SELL-fill event must leave exactly one next-cycle BUY active.")
  return {
    submitted: transition.result.data.submitted,
    side: order.side,
    nextCycleIdentityDistinct: ownership.cycleId !== previousCycleId,
  }
}

async function completeInitialBuy({ fixture, initialBuyPrice, sellPrice }) {
  const initialBuy = await dispatchInitialBuy({
    fixture,
    initialBuyPrice,
  })
  assert.equal(initialBuy.ok, true, `Initial BUY dispatch failed: ${JSON.stringify(describeResultErrors(initialBuy))}`)
  assert.equal(initialBuy.data?.submitted, true, `Initial BUY was not submitted: ${JSON.stringify(describeResultErrors(initialBuy))}`)
  const buyOrder = fixture.offlineBroker.getAcknowledgedOrder()
  assert.equal(buyOrder.side, "BUY")
  assert.equal(
    fixture.executionState.registry,
    fixture.accounting.getOrderRegistry(),
    "Runtime dispatch, user-data events, and LPR accounting must share one authoritative order registry.",
  )
  const ownership = fixture.accounting.getOrderRegistry().getOwnership({
    clientOrderId: buyOrder.clientOrderId,
  })
  assert.equal(ownership.purpose, "RECOVERY_BUY")
  fixture.setInitialBuyPositionId(ownership.positionId)
  await assertAppliedBuyFill({
    fixture,
    order: buyOrder,
    ownership,
    initialBuyPrice,
    sellPrice,
  })
  const activeOrders = fixture.accounting.getActiveOrders()
  assert.equal(
    activeOrders.length,
    1,
    `Expected the production user-data transition to submit one recovery SELL after the BUY Fill. Dispatch evidence: ${JSON.stringify(
      fixture.transitionDispatches.map(({ source, symbol, result }) => ({
        source,
        symbol,
        result: {
          ok: result?.ok,
          data: result?.data,
          errors: describeResultErrors(result),
        },
      })),
    )}`,
  )
  return {
    ownership,
    initialBuySubmitted: initialBuy.data.submitted,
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

async function completeRecoverySellAndNextCycle({
  fixture,
  buyProgress,
  sellPrice,
  nextBuyPrice,
}) {
  const sellOrder = await runNamedStep({
    name: "submitAndAssertRecoverySell",
    operation: () => submitAndAssertRecoverySell({
      fixture,
      ownership: buyProgress.ownership,
    }),
  })
  const sellAccounting = await runNamedStep({
    name: "reconcileRecoverySellFill",
    operation: () => reconcileRecoverySellFill({
      fixture,
      order: sellOrder,
      cycleId: buyProgress.ownership.cycleId,
      sellPrice,
      nextBuyPrice,
    }),
  })
  const nextBuy = await runNamedStep({
    name: "submitNextCycleBuy",
    operation: () => submitNextCycleBuy({
      fixture,
      previousCycleId: buyProgress.ownership.cycleId,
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
    operation: () => createIntegrationFixture(),
  })
  const buyProgress = await runNamedStep({
    name: "completeInitialBuy",
    operation: () => completeInitialBuy({
      fixture,
      initialBuyPrice: input.initialBuyPrice,
      sellPrice: input.sellPrice,
    }),
  })
  const { sellOrder, sellAccounting, nextBuy } = await completeRecoverySellAndNextCycle({
    fixture,
    buyProgress,
    sellPrice: input.sellPrice,
    nextBuyPrice: input.initialBuyPrice,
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
    },
    evidence: {
      buyFillDurableBeforePortfolioCommit: fixture.fillAppendSnapshots[0]?.positionExists === false,
      mixedSellDurableBeforeProjectionCommit: sellAccounting.mixedSellDurableBeforeProjectionCommit,
      userDataEventCount: fixture.orderEvents.events.length,
      userDataEvents: fixture.orderEvents.events.map((event) => ({
        eventType: event.eventType,
        executionType: event.executionType,
        orderStatus: event.executedOrder.status,
      })),
      transitionDispatches: fixture.transitionDispatches.map(({ source, symbol, result }) => ({
        source,
        symbol,
        ok: result.ok === true,
        action: result.data?.decision?.action,
        submitted: result.data?.submitted === true,
      })),
      orderEventStateShared: fixture.orderEvents.state === fixture.executionState,
      sellFillRecorded: fixture.executionState.sellExecutionTotals.size === 1 &&
        [...fixture.executionState.processedFillIdsByOrder.values()].flatMap((fillIds) =>
          [...fillIds]).length === 1,
      unexpectedCallbackCount: fixture.orderEvents.unexpectedCallbacks.length,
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
})

function createScenarioAssertion({ name, passed, actual, expected }) {
  return Object.freeze({
    name,
    passed,
    actual,
    expected,
  })
}

function createScenarioOutputAssertions({ output }) {
  return Object.entries(EXPECTED_SIMPLE_CYCLE).map(([name, expected]) =>
    createScenarioAssertion({
      name,
      passed: output[name] === expected,
      actual: output[name],
      expected,
    }))
}

function createScenarioEventDispatchAssertions({ eventDispatches }) {
  return [
    createScenarioAssertion({
      name: "BUY Fill event automatically dispatches the mixed recovery SELL",
      passed: eventDispatches[0]?.ok === true && eventDispatches[0]?.submitted === true &&
        eventDispatches[0]?.action === "SELL",
      actual: eventDispatches[0] ?? null,
      expected: {
        ok: true,
        action: "SELL",
        submitted: true,
      },
    }),
    createScenarioAssertion({
      name: "terminal SELL Fill event automatically dispatches the next BUY",
      passed: eventDispatches[1]?.ok === true && eventDispatches[1]?.submitted === true &&
        eventDispatches[1]?.action === "BUY",
      actual: eventDispatches[1] ?? null,
      expected: {
        ok: true,
        action: "BUY",
        submitted: true,
      },
    }),
  ]
}

function createScenarioLifecycleAssertions({ evidence }) {
  const eventDispatches = evidence.transitionDispatches.filter(({ source }) =>
    source === "user-data-event")
  return [
    createScenarioAssertion({
      name: "BUY Fill append precedes Portfolio publication",
      passed: evidence.buyFillDurableBeforePortfolioCommit,
      actual: evidence.buyFillDurableBeforePortfolioCommit,
      expected: true,
    }),
    createScenarioAssertion({
      name: "mixed-SELL append precedes both accounting projection commits",
      passed: evidence.mixedSellDurableBeforeProjectionCommit,
      actual: evidence.mixedSellDurableBeforeProjectionCommit,
      expected: true,
    }),
    createScenarioAssertion({
      name: "BUY and SELL terminal updates enter the production user-data event workflow",
      passed: evidence.userDataEventCount === 2 && evidence.userDataEvents.every((event) =>
        event.eventType === "executionReport" && event.executionType === "TRADE" &&
        event.orderStatus === "FILLED"),
      actual: evidence.userDataEvents,
      expected: 2,
    }),
    ...createScenarioEventDispatchAssertions({ eventDispatches }),
    createScenarioAssertion({
      name: "runtime dispatch and order-event workflow share the same production state",
      passed: evidence.orderEventStateShared,
      actual: evidence.orderEventStateShared,
      expected: true,
    }),
    createScenarioAssertion({
      name: "terminal SELL Fill identity is recorded by production fill accounting",
      passed: evidence.sellFillRecorded,
      actual: evidence.sellFillRecorded,
      expected: true,
    }),
  ]
}

function createScenarioOperationalAssertions({ evidence }) {
  return [
    createScenarioAssertion({
      name: "no out-of-scope production callback is silently accepted",
      passed: evidence.unexpectedCallbackCount === 0,
      actual: evidence.unexpectedCallbackCount,
      expected: 0,
    }),
    createScenarioAssertion({
      name: "all broker interactions use the deterministic offline broker port",
      passed: evidence.offlineBrokerCalls.placeOrder === 3 &&
        evidence.offlineBrokerCalls.getFills === 2,
      actual: evidence.offlineBrokerCalls,
      expected: {
        placeOrder: 3,
        getFills: 2,
      },
    }),
    createScenarioAssertion({
      name: "the event workflow does not request an emergency pause",
      passed: evidence.pauseCount === 0,
      actual: evidence.pauseCount,
      expected: 0,
    }),
  ]
}

function createScenarioAssertions({ output, evidence }) {
  return Object.freeze([
    ...createScenarioOutputAssertions({ output }),
    ...createScenarioLifecycleAssertions({ evidence }),
    ...createScenarioOperationalAssertions({ evidence }),
  ])
}

function createScenarioTrace({ evidence }) {
  const eventDispatches = evidence.transitionDispatches.filter(({ source }) =>
    source === "user-data-event")
  return Object.freeze([
    Object.freeze({
      id: "initial-buy",
      kind: "production-application",
      label: "Dispatch the initial Legacy Position Reducer BUY",
      source: "createLegacyPositionReducerRuntimeDispatch",
      outputs: evidence.transitionDispatches[0],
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
      kind: "production-event-workflow",
      label: "Automatically dispatch the mixed SELL from the BUY-fill event",
      source: "makeOrderEventWorkflow.evaluateLatestTransition -> createLegacyPositionReducerRuntimeDispatch",
      outputs: eventDispatches[0],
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
      label: "Commit mixed SELL accounting through the terminal event callback",
      source: "createLegacyPositionReducerAccountingWorkflow.reconcileTerminalMixedSell",
      outputs: evidence.mixedSellDurableBeforeProjectionCommit,
    }),
    Object.freeze({
      id: "next-buy",
      kind: "production-event-workflow",
      label: "Automatically dispatch the next BUY from the terminal SELL event",
      source: "makeOrderEventWorkflow.evaluateLatestTransition -> createLegacyPositionReducerRuntimeDispatch",
      outputs: eventDispatches[1],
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
