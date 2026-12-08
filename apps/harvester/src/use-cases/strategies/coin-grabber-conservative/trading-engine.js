import { StrategyId } from "../../../domain/strategies/strategy-ids.js"
import { createMarketVolatilityProtectionEligibility } from "../../../domain/market/create-market-volatility-protection-eligibility.js"
import { createMarketComponentLogger } from "../../../application/logging/create-market-component-logger.js"
import { createStrategyLogger } from "../../../application/logging/create-strategy-logger.js"
import { assertDecimalString, compareDecimal, subtractDecimal, toResult } from "@coinzilla/utils"
import { isCanonicalNonNegativeSafeInteger } from "../../../domain/time/is-canonical-non-negative-safe-integer.js"
import { EXTERNAL_ORDERS_POLICIES } from "../../../domain/external-orders-policy.js"
import { makeExecuteStrategyDecision } from "../../execute-strategy-decision.js"
import { createRecoverySellerOrderSubmitter } from "../../create-recovery-seller-order-submitter.js"
import { createRecoverySellerActionAuthorizer } from "../../create-recovery-seller-action-authorizer.js"
import { makeCollectOwnedOrderSnapshots } from "../../collect-owned-order-snapshots.js"
import { applyOwnedOrderSnapshots, reconcileOwnedOrdersTransition } from "../../reconcile-owned-orders.js"
import { makeOrderEventWorkflow } from "../../order-event-workflow.js"
import { makeVolatilityProtectionWorkflow } from "../../volatility-protection-workflow.js"
import { createSubmissionGate } from "../../create-submission-gate.js"
import { createPauseHandler, getConservativeOwnedActiveOrders } from "./create-strategy-safety-pause-workflow.js"
import { createRecoverySellCancellationWorkflow } from "./create-recovery-sell-cancellation-workflow.js"
import { createTrailingBuyCancellationWorkflow } from "./create-trailing-buy-cancellation-workflow.js"
import { createAcknowledgedFillReconciliationWorkflow } from "./create-acknowledged-fill-reconciliation-workflow.js"
import { createConservativeOperatorMarketSnapshotsGetter } from "./create-conservative-operator-market-snapshots.js"
import { createConservativeOperatorControlHandlers } from "./create-conservative-operator-control-handlers.js"
import { createConservativeOrderSubmissionLifecycle } from "./create-conservative-order-submission-lifecycle.js"
import { createConservativeEngineBaseContext, createConservativeEngineCancellationContext, createConservativeEnginePublishingContext, createConservativeEngineSubmissionContext } from "./create-conservative-engine-runtime-context.js"
import { createConservativeEnginePublicApi } from "./create-conservative-engine-public-api.js"
import { createConservativeEngineRuntimeOperations } from "./create-conservative-engine-runtime-operations.js"
import { createConservativeEngineEvaluationContext, createConservativeEngineMarketEventContext, createConservativeEngineRecoverySubmissionContext } from "./create-conservative-engine-evaluation-context.js"
import { createConservativeEngineOrderEventContext, createConservativeEngineProtectionContext, latchRecoverySellerSubmissionFailure } from "./create-conservative-engine-order-event-context.js"
import { createMarketEventOperations } from "./create-conservative-market-event-operations.js"
import { createDurableIntentPublisher, createRecoveryCycleNotCompletedPublisher } from "./create-conservative-durable-lifecycle-publishers.js"
import { createCancellationFailureHandlers, createOrderCancellationEventPublishers } from "./create-conservative-cancellation-event-handlers.js"
import { createConservativeEngineState, createRecoveryManagedCancellationState } from "./create-conservative-engine-state.js"
import { createConservativeExecutionFillAccounting } from "./create-conservative-execution-fill-accounting.js"
import { createConservativeOrderCancellationCommand, createConservativeOwnedBuyCancellationWorkflow, matchesOwnedBuyExecutionIdentity } from "./create-conservative-owned-buy-cancellation-workflow.js"
import { createConservativeTrailingBuyReplacementWorkflow } from "./create-conservative-trailing-buy-replacement-workflow.js"
import { createShutdownRecoveryWorkflow } from "./create-shutdown-recovery-workflow.js"
import { createConservativeShutdownSafety } from "./create-conservative-shutdown-safety.js"
import { createAggressiveStopWorkflow } from "../../create-aggressive-stop-workflow.js"
import { createLatestTransitionEvaluator } from "../../create-latest-transition-evaluator.js"
import { createMarketMetadataCache } from "../../create-market-metadata-cache.js"
import { createFreshMarketPriceWaiter, createMarketPriceTransitionHandler } from "../../create-market-price-transition-handler.js"
import { validateConservativeTradingEngineOptions } from "./validate-conservative-trading-engine-options.js"
import { HARVESTER_EVENT_NAMES } from "../../../application/events/event-names.js"
import {
  mapStrategyPausedData,
} from "../../../application/events/lifecycle-event-dtos.js"
import { validateCancellationEligibility } from "../../../domain/orders/validate-cancellation-eligibility.js"
import { allocateOrderCommitments } from "../../../domain/orders/allocate-order-commitments.js"
import { validateMarketTradingReadiness } from "../../../domain/market/validate-market-trading-readiness.js"

export function createMarketBook({ bookTicker } = {}) {
  if (!bookTicker || typeof bookTicker !== "object" || Array.isArray(bookTicker)) {
    throw new TypeError("createMarketBook requires a normalized bookTicker object")
  }
  const { symbol, timestamp } = bookTicker
  if (typeof symbol !== "string" || !/^[A-Z0-9]+$/.test(symbol)) {
    throw new TypeError("Market book symbol must be a non-empty uppercase symbol")
  }
  if (!isCanonicalNonNegativeSafeInteger(timestamp)) {
    throw new TypeError("Market book timestamp must be a non-negative safe integer other than negative zero")
  }
  const positive = ({ value, field }) => {
    assertDecimalString({ value,
field })
    if (compareDecimal({ left: value,
right: "0" }) <= 0) {throw new RangeError(`${field  } must be positive`)}
    return value
  }
  const bestBidPrice = positive({ value: bookTicker.bestBidPrice, 
    
    field: "bestBidPrice" })
  
  const bestBidQuantity = positive({ value: bookTicker.bestBidQuantity, 
    field: "bestBidQuantity" })
  
  const bestAskPrice = positive({ value: bookTicker.bestAskPrice, 
    field: "bestAskPrice" })
  const bestAskQuantity = positive({ value: bookTicker.bestAskQuantity, 
    field: "bestAskQuantity" })
  if (compareDecimal({ left: bestBidPrice,
right: bestAskPrice }) >= 0) {
    throw new RangeError("Market book best bid must be below best ask")
  }
  return Object.freeze({ symbol,
bestBidPrice,
bestBidQuantity,
bestAskPrice,
bestAskQuantity,
timestamp })
}

export function isPostOnlyOrderCrossing({ order, marketBook } = {}) {
  if (order?.type !== "LIMIT_MAKER") {return false}
  if (!marketBook || order.market?.symbol !== marketBook.symbol) {
    throw new TypeError("Post-only order and market book must refer to the same symbol")
  }
  const price = order.limitPrice?.amount
  assertDecimalString({ value: price,
field: "post-only limit price" })
  if (order.side === "BUY") {return compareDecimal({ left: price,
right: marketBook.bestAskPrice }) >= 0}
  if (order.side === "SELL") {return compareDecimal({ left: price,
right: marketBook.bestBidPrice }) <= 0}
  throw new TypeError("Post-only order side must be BUY or SELL")
}

/** Coordinate an injected strategy policy, in-process order ownership, and actual fills. */
function createMarketBookTransitionHandler({ state, isMarketBookFresh, evaluateLatestTransition } = {}) {
  return async ({ symbol, bookTicker } = {}) => {
    try {
      const marketBook = createMarketBook({ bookTicker })
      if (marketBook.symbol !== symbol) {
        throw new Error("Market book symbol does not match subscription")
      }
      if (!isMarketBookFresh(marketBook)) {
        return toResult({ data: { skipped: true,
reason: "STALE_MARKET_BOOK" } })
      }
      state.books.set(symbol, marketBook)
      if (state.deferredEvaluations.has(symbol) && !state.paused.has(symbol)) {
        return evaluateLatestTransition({ symbol })
      }
      return toResult({ data: { updated: true } })
    } catch (error) {
      state.books.delete(symbol)
      return toResult({ error })
    }
  }
}


function createOwnedOrderSnapshotHandlers({
  state,
  broker,
  processExecutionFillTransition,
  processUserDataEventTransition,
  pause,
} = {}) {
  const collectOwnedOrderSnapshots = makeCollectOwnedOrderSnapshots({
    broker,
    journalFillsById: state.journalFillsById,
  })
  const applyOwnedOrderSnapshotsTransition = (options = {}) => applyOwnedOrderSnapshots({
    context: {
      state,
      processExecutionFillTransition,
      processUserDataEventTransition,
      pause,
      affectedSymbol: undefined,
    },
    ...options,
  })
  return {
    collectOwnedOrderSnapshots,
    applyOwnedOrderSnapshotsTransition,
  }
}

function createOwnedOrderCancellationHandlers({
  state, broker, processExecutionFillTransition, pause, ensureCancellationEligible,
  publishDurableIntent, cancelOrderWithOperationalState, markCancellationUnknown,
  markCancellationFailure, publishOrderCancelled, publishOrderCancelFailed, runTransition,
} = {}) {
  const cancellationContext = {
    state,
    ensureCancellationEligible,
    publishDurableIntent,
    cancelOrderWithOperationalState,
    markCancellationUnknown,
    markCancellationFailure,
    broker,
    pause,
    processExecutionFillTransition,
    publishOrderCancelled,
    publishOrderCancelFailed,
  }
  const cancelOwnedBuyOrdersTransition = createConservativeOwnedBuyCancellationWorkflow({
    context: cancellationContext,
  })
  const cancelOwnedBuyOrdersWithinTransition = async (options = {}) => {
    const scope = options.symbol ?? "*"
    const alreadyInProgress = scope === "*"
      ? state.ownedBuyCancellationInProgress.size > 0
      : state.ownedBuyCancellationInProgress.has("*") ||
        state.ownedBuyCancellationInProgress.has(scope)
    if (alreadyInProgress) {
      return toResult({
        data: {
          canceled: 0,
          reconciled: 0,
          skipped: true,
          reason: "CANCELLATION_ALREADY_IN_PROGRESS",
        },
      })
    }
    state.ownedBuyCancellationInProgress.add(scope)
    try {
      return await cancelOwnedBuyOrdersTransition(options)
    } finally {
      state.ownedBuyCancellationInProgress.delete(scope)
    }
  }
  const cancelOwnedBuyOrders = (options = {}) => runTransition({
    task: () => cancelOwnedBuyOrdersWithinTransition(options),
  })
  return {
    cancelOwnedBuyOrdersWithinTransition,
    cancelOwnedBuyOrders,
    cancelOwnedBuyOrdersForShutdown: (options = {}) => cancelOwnedBuyOrders(options),
    cancelOwnedBuyOrdersForSafetyHalt: () => cancelOwnedBuyOrders({
      reason: "ACCOUNT_INTEGRITY_FAILURE",
    }),
  }
}

function createOwnedOrderReconciliationHandler({
  state,
  broker,
  runTransition,
  pause,
  collectOwnedOrderSnapshots,
  applyOwnedOrderSnapshotsTransition,
} = {}) {
  return (options = {}) => reconcileOwnedOrdersTransition({
    context: {
      state,
      broker,
      runTransition,
      pause,
      collectOwnedOrderSnapshots,
      applyOwnedOrderSnapshotsTransition,
    },
    options,
  })
}

function createOwnedOrderManagementHandlers(options = {}) {
  const snapshotHandlers = createOwnedOrderSnapshotHandlers(options)
  const cancellationHandlers = createOwnedOrderCancellationHandlers(options)
  const reconcileOwnedOrders = createOwnedOrderReconciliationHandler({
    ...options,
    ...snapshotHandlers,
  })
  return {
    ...snapshotHandlers,
    ...cancellationHandlers,
    reconcileOwnedOrders,
  }
}




function createConservativeTradingEngineDependencies({ options = {} } = {}) {
  const {
    getAdditionalTrackedBaseQuantity = () => [],
    getAdditionalTrackedQuoteCashFlow = () => [],
    hasUnownedOpenOrdersForSymbol = () => false,
    isMarketBookFresh = () => false,
    now = Date.now,
    logger,
    volatilityLogger = logger,
    initialState = {},
  } = options
  return {
    ...options,
    getAdditionalTrackedBaseQuantity,
    getAdditionalTrackedQuoteCashFlow,
    hasUnownedOpenOrdersForSymbol,
    isMarketBookFresh,
    now,
    volatilityLogger,
    logger: logger
      ? createStrategyLogger({
        logger,
        strategyId: StrategyId.COIN_GRABBER,
      })
      : logger,
    recoverySellerLogger: logger
      ? createStrategyLogger({
        logger,
        strategyId: StrategyId.RECOVERY_SELLER,
      })
      : logger,
    initialState,
  }
}


export function makeConservativeTradingEngine(options = {}) {
  const dependencies = createConservativeTradingEngineDependencies({ options })
  validateConservativeTradingEngineOptions(dependencies)
  const context = createConservativeEngineBaseContext({ dependencies })
  createConservativeEnginePublishingContext({ context })
  createConservativeEngineCancellationContext({ context })
  createConservativeEngineSubmissionContext({ context, isPostOnlyOrderCrossing, latchRecoverySellerSubmissionFailure })
  createConservativeEngineRecoverySubmissionContext({ context })
  createConservativeEngineEvaluationContext({ context })
  createConservativeEngineMarketEventContext({ context, createMarketBookTransitionHandler })
  createConservativeEngineOrderEventContext({ context, createOwnedOrderManagementHandlers })
  createConservativeEngineProtectionContext({ context })
  createConservativeEngineRuntimeOperations({ context })
  return createConservativeEnginePublicApi({ context })
}
