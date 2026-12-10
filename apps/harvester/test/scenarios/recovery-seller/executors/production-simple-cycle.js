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
  failUnexpected,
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
    cancelOwnedBuysAfterAccountingFailure: failUnexpected(
      "cancelOwnedBuysAfterAccountingFailure",
    ),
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

function createProductionOrderEventWorkflow({
  accounting,
  stopWorkflow,
  sharedState,
  executionState,
  offlineBroker,
  dispatchTransition,
  observability,
  fillAccounting,
  cancellationState,
}) {
  return makeOrderEventWorkflow({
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
  })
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
  const workflow = createProductionOrderEventWorkflow({
    accounting,
    stopWorkflow,
    sharedState,
    executionState,
    offlineBroker,
    dispatchTransition,
    observability,
    fillAccounting,
    cancellationState,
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
    failUnexpected: observability.failUnexpected,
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
