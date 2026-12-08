import { StrategyId } from "../../../domain/strategies/strategy-ids.js"
import { createMarketVolatilityProtectionEligibility } from "../../../domain/market/create-market-volatility-protection-eligibility.js"
import { createMarketComponentLogger } from "../../../application/logging/create-market-component-logger.js"
import { linkSharedAccountOrderRegistry } from "../../../application/providers/account-runtime-registry.js"
import { createStrategyLogger } from "../../../application/logging/create-strategy-logger.js"
import { Fill } from "@coinzilla/entities"
import { addDecimal, assertDecimalString, compareDecimal, divideDecimal, subtractDecimal, toResult } from "@coinzilla/utils"
import { isCanonicalNonNegativeSafeInteger } from "../../../domain/time/is-canonical-non-negative-safe-integer.js"
import { EXTERNAL_ORDERS_POLICIES } from "../../../domain/external-orders-policy.js"
import { OrderRegistry } from "../../../domain/orders/order-registry.js"
import { makeExecuteStrategyDecision } from "../../execute-strategy-decision.js"
import { createRecoverySellerOrderSubmitter } from "../../create-recovery-seller-order-submitter.js"
import { createRecoverySellerActionAuthorizer } from "../../create-recovery-seller-action-authorizer.js"
import { makeCollectOwnedOrderSnapshots } from "../../collect-owned-order-snapshots.js"
import { applyOwnedOrderSnapshots, reconcileOwnedOrdersTransition } from "../../reconcile-owned-orders.js"
import { makeOrderEventWorkflow } from "../../order-event-workflow.js"
import { makeVolatilityProtectionWorkflow } from "../../volatility-protection-workflow.js"
import { createSubmissionGate } from "../../create-submission-gate.js"
import { createPauseHandler } from "./create-strategy-safety-pause-workflow.js"
import { createRecoverySellCancellationWorkflow } from "./create-recovery-sell-cancellation-workflow.js"
import { createTrailingBuyCancellationWorkflow } from "./create-trailing-buy-cancellation-workflow.js"
import { createAcknowledgedFillReconciliationWorkflow } from "./create-acknowledged-fill-reconciliation-workflow.js"
import { createConservativeOperatorMarketSnapshotsGetter } from "./create-conservative-operator-market-snapshots.js"
import { createConservativeOperatorControlHandlers } from "./create-conservative-operator-control-handlers.js"
import { createConservativeOrderSubmissionLifecycle } from "./create-conservative-order-submission-lifecycle.js"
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
  mapOrderCancelFailedData,
  mapOrderCancelledData,
  mapRecoveryCycleNotCompletedData,
  mapStrategyPausedData,
} from "../../../application/events/lifecycle-event-dtos.js"
import { publishLifecycleEvent } from "../../../application/events/publish-lifecycle-event.js"
import { logOrderLifecycle } from "../../../application/logging/order-lifecycle-log.js"
import { validateCancellationEligibility } from "../../../domain/orders/validate-cancellation-eligibility.js"
import { allocateOrderCommitments } from "../../../domain/orders/allocate-order-commitments.js"
import { validateMarketTradingReadiness } from "../../../domain/market/validate-market-trading-readiness.js"
import {
  createVolatilityProtectionState,
  VOLATILITY_PROTECTION_MODES,
} from "../../../domain/market/volatility-protection-state.js"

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
function createRecoveryManagedCancellationState({ state } = {}) {
  const hasPendingRecoveryManagedCancellation = ({ symbol, side } = {}) =>
    [...state.recoveryManagedCancellationClientOrderIds].some((clientOrderId) => {
      const order = state.registry.getOrder({ clientOrderId })
      return order?.market.symbol === symbol && (side === undefined || order.side === side)
    })
  const releaseRecoveryManagedPause = ({ symbol } = {}) => {
    if (
      !state.recoveryManagedPausedMarkets.has(symbol) ||
      hasPendingRecoveryManagedCancellation({ symbol }) ||
      state.durablePausedMarkets.has(symbol) ||
      state.replacementIntents.has(symbol) ||
      state.trailingBuyRepriceIntents.has(symbol)
    ) {
      return false
    }
    state.recoveryManagedPausedMarkets.delete(symbol)
    state.paused.delete(symbol)
    return true
  }
  const resolveRecoveryManagedCancellation = ({ order } = {}) => {
    if (!state.recoveryManagedCancellationClientOrderIds.delete(order.clientOrderId)) {
      return false
    }
    const { market: { symbol } } = order
    if (order.side === "SELL" &&
        !hasPendingRecoveryManagedCancellation({ symbol,
side: "SELL" })) {
      state.replacementIntents.delete(symbol)
    }
    if (order.side === "BUY" &&
        !hasPendingRecoveryManagedCancellation({ symbol,
side: "BUY" })) {
      state.trailingBuyRepriceIntents.delete(symbol)
    }
    releaseRecoveryManagedPause({ symbol })
    return true
  }
  return {
    hasPendingRecoveryManagedCancellation,
    releaseRecoveryManagedPause,
    resolveRecoveryManagedCancellation,
  }
}

function createProcessedFillTracker({ state } = {}) {
  return ({ fill }) => {
    const fillIds = state.processedFillIdsByOrder.get(fill.brokerOrderId) ?? new Set()
    if (fillIds.has(fill.id)) {
      return false
    }
    fillIds.add(fill.id)
    state.processedFillIdsByOrder.set(fill.brokerOrderId, fillIds)
    const fills = state.processedFillsByOrder.get(fill.brokerOrderId) ?? new Map()
    fills.set(fill.id, fill)
    state.processedFillsByOrder.set(fill.brokerOrderId, fills)
    return true
  }
}

function createExecutionFillRecorder({
  rememberProcessedFill,
  totalsByOrder,
  includeQuoteQuantity = false,
} = {}) {
  return ({ fill }) => {
    if (!rememberProcessedFill({ fill })) {
      return
    }
    const current = totalsByOrder.get(fill.brokerOrderId) ?? {
      quantity: "0",
      ...(includeQuoteQuantity ? { quoteQuantity: "0" } : {}),
      fillIds: new Set(),
    }
    current.quantity = addDecimal({ left: current.quantity,
right: fill.quantity.amount })
    if (includeQuoteQuantity) {
      current.quoteQuantity = addDecimal({ left: current.quoteQuantity,
right: fill.quoteQuantity.amount })
    }
    current.fillIds.add(fill.id)
    totalsByOrder.set(fill.brokerOrderId, current)
  }
}

function createExecutionFillAccounting({ state, rememberProcessedFill } = {}) {
  const recordBuyExecutionFill = createExecutionFillRecorder({
    rememberProcessedFill,
    totalsByOrder: state.buyExecutionTotals,
    includeQuoteQuantity: true,
  })
  const recordSellExecutionFill = createExecutionFillRecorder({
    rememberProcessedFill,
    totalsByOrder: state.sellExecutionTotals,
  })
  const getReconciledBuyExecutionPrice = ({ order }) => {
    const totals = state.buyExecutionTotals.get(order.brokerOrderId)
    if (!totals ||
        compareDecimal({ left: totals.quantity,
right: order.executedQuantity.amount }) !== 0 ||
        compareDecimal({ left: order.executedQuantity.amount,
right: order.originalQuantity.amount }) !== 0) {
      throw new Error("Completed BUY execution history does not reconcile with the filled order quantity")
    }
    return divideDecimal({
      left: totals.quoteQuantity,
      right: totals.quantity,
      scale: 18,
      rounding: "half-up",
    })
  }
  const assertReconciledSellExecution = ({ order }) => {
    const totals = state.sellExecutionTotals.get(order.brokerOrderId)
    if (!totals ||
        compareDecimal({ left: totals.quantity,
right: order.executedQuantity.amount }) !== 0 ||
        compareDecimal({ left: order.executedQuantity.amount,
right: order.originalQuantity.amount }) !== 0) {
      throw new Error("Completed recovery SELL execution history does not reconcile with the filled order quantity")
    }
  }
  return {
    recordBuyExecutionFill,
    getReconciledBuyExecutionPrice,
    recordSellExecutionFill,
    assertReconciledSellExecution,
  }
}

function observeDurableIntentPublication({ published, eventName, dataResult } = {}) {
  if (published?.pending === true ||
      (published && typeof published.then === "function")) {
    // A custom asynchronous EventBus observer is optional for an initial BUY:
    // do not await it or turn an otherwise durable operational submission into
    // a failure. Recovery SELL and cancellation intents remain fail-closed,
    // because their Journal evidence must exist before changing exchange state.
    if (eventName === HARVESTER_EVENT_NAMES.ORDER_SUBMISSION_REQUESTED &&
        dataResult?.data?.side === "BUY") {
      return toResult({ data: { skipped: true } })
    }
    return toResult({
      error: new TypeError("Durable recovery lifecycle intent publication must complete synchronously before Journal flush"),
    })
  }
  if (published?.ok === false) {
    return published
  }
  if (published?.skipped === true) {
    return toResult({ data: { skipped: true } })
  }
  return undefined
}

async function flushDurableIntent({ eventPublisher }) {
  if (typeof eventPublisher?.flushWrites !== "function") {
    return toResult({
      error: new TypeError("Trading intent requires a durable Journal write-only flush capability"),
    })
  }
  try {
    const flushed = await eventPublisher.flushWrites()
    if (flushed?.ok !== true || flushed?.durable !== true) {
      return flushed?.ok === false
        ? flushed
        : toResult({ error: new Error("Trading intent was published but not durably journaled") })
    }
    return toResult({ data: { durable: true } })
  } catch (error) {
    return toResult({ error })
  }
}

function createDurableIntentPublisher({ eventPublisher } = {}) {
  return async ({ eventName, dataResult } = {}) => {
    const published = publishLifecycleEvent({
      eventPublisher,
      eventName,
      dataResult,
    })
    const publicationResult = observeDurableIntentPublication({
      published,
      eventName,
      dataResult,
    })
    if (publicationResult) {
      return publicationResult
    }
    return flushDurableIntent({ eventPublisher })
  }
}


function createRecoveryCycleNotCompletedFacts({
  data,
  order,
  getPortfolio,
  getRecoveryLedger,
  pairs,
}) {
  const marketId = order.market.id
  const portfolio = typeof getPortfolio === "function" ? getPortfolio() : undefined
  const position = portfolio?.getPosition({
    strategyId: StrategyId.COIN_GRABBER,
    marketId,
  })
  const recoveryLedger = typeof getRecoveryLedger === "function"
    ? getRecoveryLedger({ marketId })
    : undefined
  const realizedNetProfit = data.realizedNetProfit ?? (
    position && recoveryLedger
      ? subtractDecimal({
        left: recoveryLedger.netSellProceeds,
        right: position.spent.amount,
      })
      : undefined
  )
  return {
    marketId,
    realizedNetProfit,
    activeQuantity: data.activeQuantity ?? position?.baseQuantity.amount,
    keepQuantity: data.keepQuantity ?? String(pairs[order.market.symbol].keepQuantity),
    minProfit: data.minProfit ?? String(pairs[order.market.symbol].minProfit),
  }
}

function getRecoveryCycleNotCompletedOutcome({ data }) {
  const continueReasons = [
    "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH",
    "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY",
  ]
  return data.pause === false && continueReasons.includes(data.reason)
    ? "CONTINUE_SELL_THROUGH"
    : "BLOCKED"
}

function createRecoveryCycleNotCompletedData({
  order,
  completion,
  getPortfolio,
  getRecoveryLedger,
  pairs,
}) {
  const data = completion?.data
  if (!data) {
    return undefined
  }
  const facts = createRecoveryCycleNotCompletedFacts({
    data,
    order,
    getPortfolio,
    getRecoveryLedger,
    pairs,
  })
  if ([facts.realizedNetProfit, facts.activeQuantity, facts.keepQuantity, facts.minProfit]
    .some((value) => value === undefined)) {
    return undefined
  }
  return mapRecoveryCycleNotCompletedData({
    symbol: order.market.symbol,
    marketId: facts.marketId,
    sellOrderClientId: order.clientOrderId,
    sellOrderBrokerOrderId: order.brokerOrderId,
    outcome: getRecoveryCycleNotCompletedOutcome({ data }),
    reason: data.reason ?? "RECOVERY_CYCLE_COMPLETION_BLOCKED",
    realizedNetProfit: facts.realizedNetProfit,
    activeQuantity: facts.activeQuantity,
    keepQuantity: facts.keepQuantity,
    minProfit: facts.minProfit,
  })
}


function createRecoveryCycleNotCompletedPublisher({
  eventPublisher,
  getPortfolio,
  getRecoveryLedger,
  pairs,
} = {}) {
  return ({ order, completion }) => {
    const dataResult = createRecoveryCycleNotCompletedData({
      order,
      completion,
      getPortfolio,
      getRecoveryLedger,
      pairs,
    })
    if (!dataResult) {
      return undefined
    }
    return publishLifecycleEvent({
      eventPublisher,
      eventName: HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_NOT_COMPLETED,
      dataResult,
    })
  }
}


function getConservativeStrategyActiveOrders({ state, marketId, symbol } = {}) {
  return state.registry.getActiveOrders({ marketId })
    .filter((order) => symbol === undefined || order.market?.symbol === symbol)
    .filter((order) => {
      const ownership = state.registry.getOwnership({
        clientOrderId: order.clientOrderId,
      })
      return !ownership || ownership.strategyId === StrategyId.COIN_GRABBER
    })
}

function createOrderCancellationEventPublishers({ eventPublisher, logger, state } = {}) {
  return {
    publishOrderCancelled: ({ order }) => {
      const ownership = state?.registry?.getOwnership?.({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
        marketId: order.market.id,
      })
      logOrderLifecycle({
        logger,
        order,
        ownership,
        status: "CANCELLED",
      })
      return publishLifecycleEvent({
        eventPublisher,
        eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLED,
        dataResult: mapOrderCancelledData({
          order,
          ownership,
        }),
      })
    },
    publishOrderCancelFailed: ({ order, outcome, error }) => {
      let lifecycleStatus = "CANCEL_FAILED"
      if (outcome === "NOT_SENT") {
        lifecycleStatus = "CANCEL_NOT_SENT"
      } else if (["UNCONFIRMED", "OUTCOME_UNKNOWN", "UNKNOWN"].includes(outcome)) {
        lifecycleStatus = "CANCEL_UNKNOWN"
      }
      const ownership = state?.registry?.getOwnership?.({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
        marketId: order.market.id,
      })
      logOrderLifecycle({
        logger,
        order,
        ownership,
        status: lifecycleStatus,
      })
      return publishLifecycleEvent({
        eventPublisher,
        eventName: HARVESTER_EVENT_NAMES.ORDER_CANCEL_FAILED,
        dataResult: mapOrderCancelFailedData({
          order,
          ownership,
          outcome,
          error,
        }),
      })
    },
  }
}

function createMarkCancellationUnknownHandler({ state, pause, publishOrderCancelFailed } = {}) {
  return async ({ symbol, order, reason, error, pauseOnFailure = true } = {}) => {
    const result = state.registry.markCancellationUnknown({ clientOrderId: order.clientOrderId })
    if (!result.ok) {
      const registryError = result.errors?.[0] ?? new Error("Unable to retain an unconfirmed cancellation as UNKNOWN")
      await pause({ symbol,
reason: `${reason  }_REGISTRY_FAILED`,
error: registryError })
      return toResult({ errors: result.errors ?? [registryError] })
    }
    state.registry = result.data.registry
    publishOrderCancelFailed({ order: result.data.order,
outcome: "UNCONFIRMED",
error })
    if (pauseOnFailure) {
      await pause({ symbol,
reason,
error })
    }
    return toResult({ error: error ?? new Error("Broker cancellation outcome is unconfirmed") })
  }
}

function createMarkCancellationNotSentHandler({ pause, publishOrderCancelFailed } = {}) {
  return async ({ symbol, order, reason, error, pauseOnFailure = true } = {}) => {
    publishOrderCancelFailed({ order,
outcome: "NOT_SENT",
error })
    const notSentReason = reason.replace(/_UNCONFIRMED$/, "_NOT_SENT")
    if (pauseOnFailure) {
      await pause({ symbol,
reason: notSentReason,
error })
    }
    return toResult({ error: error ?? new Error("Broker cancellation request was not sent") })
  }
}

function createMarkCancellationFailureHandler({ markCancellationUnknown, markCancellationNotSent } = {}) {
  return async ({
    symbol,
    order,
    reason,
    error,
    cancellationResultOk,
    cancellationOutcome,
    pauseOnFailure = true,
  } = {}) => {
    if (cancellationResultOk === false && cancellationOutcome === "NOT_SENT") {
      return markCancellationNotSent({ symbol,
order,
reason,
error,
pauseOnFailure })
    }
    return markCancellationUnknown({ symbol,
order,
reason,
error,
pauseOnFailure })
  }
}

function createCancellationFailureHandlers({ state, pause, publishOrderCancelFailed } = {}) {
  const markCancellationUnknown = createMarkCancellationUnknownHandler({
    state,
    pause,
    publishOrderCancelFailed,
  })
  const markCancellationNotSent = createMarkCancellationNotSentHandler({
    pause,
    publishOrderCancelFailed,
  })
  return {
    markCancellationUnknown,
    markCancellationNotSent,
    markCancellationFailure: createMarkCancellationFailureHandler({
      markCancellationUnknown,
      markCancellationNotSent,
    }),
  }
}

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

function validateInitialEngineState({ initialState, pairs } = {}) {
  const initialRegistry = initialState.orderRegistry ?? OrderRegistry.empty()
  if (!(initialRegistry instanceof OrderRegistry)) {
    throw new TypeError("initialState.orderRegistry must be an OrderRegistry")
  }
  for (const field of ["pausedMarkets", "operatorPausedMarkets", "durablePausedMarkets", "recoveryManagedPausedMarkets", "recoveryManagedCancellationClientOrderIds", "unrequestedTerminalOrderClientIds", "replacementIntents", "trailingBuyRepriceIntents", "completedOrderClientIds", "reconciledTerminalOrderClientIds", "trailingBuySymbols"]) {
    const values = initialState[field]
    if (values !== undefined && (
      !(Array.isArray(values) || values instanceof Set) ||
      [...values].some((value) => typeof value !== "string" || !value.trim())
    )) {
      throw new TypeError(`initialState.${  field  } must contain non-empty strings`)
    }
  }
  for (const symbol of initialState.operatorPausedMarkets ?? []) {
    if (!Object.hasOwn(pairs, symbol)) {
      throw new TypeError(`initialState.operatorPausedMarkets contains an unconfigured market: ${  symbol}`)
    }
  }
  if (initialState.journalFills !== undefined && !Array.isArray(initialState.journalFills)) {
    throw new TypeError("initialState.journalFills must be an array")
  }
  return initialRegistry
}

function createInitialJournalFillIndex({ journalFills } = {}) {
  const journalFillsById = new Map()
  for (const journalFill of journalFills ?? []) {
    if (typeof journalFill?.fillId !== "string" || !journalFill.fillId.trim() ||
        journalFillsById.has(journalFill.fillId)) {
      throw new TypeError("initialState.journalFills must contain unique canonical fill IDs")
    }
    journalFillsById.set(journalFill.fillId, journalFill)
  }
  return journalFillsById
}

function getInitialStateArray({ initialState, key }) {
  return initialState[key] ?? []
}

function createInitialVolatilityProtection({ markets }) {
  return new Map(Object.entries(markets)
    .filter(([, marketConfig]) => marketConfig?.enabled === true && marketConfig?.enableVolatilityProtection !== false)
    .map(([symbol]) => [symbol, createVolatilityProtectionState({ symbol })]))
}

function createInitialEngineStateCore({ initialRegistry, journalFillsById }) {
  return {
    registry: initialRegistry,
    journalFillsById,
    prices: new Map(),
    books: new Map(),
    lastBuyPrices: new Map(),
    buyExecutionTotals: new Map(),
    sellExecutionTotals: new Map(),
    processedFillIdsByOrder: new Map(),
    processedFillsByOrder: new Map(),
    lastAdjustmentPrices: new Map(),
    buyReferenceOverrides: new Map(),
    deferredEvaluations: new Set(),
    operatorAllBuysPaused: false,
    operatorBuyPausedMarkets: new Set(),
    completedRecoverySellSymbols: new Set(),
    completedRecoverySellOrdersBySymbol: new Map(),
    shutdownRecoveryReplanSymbols: new Set(),
    marketPriceEventIds: new Map(),
    volatilityCancellationAttemptBySymbol: new Map(),
    volatilitySnapshotSignatureBySymbol: new Map(),
  }
}

function createInitialEngineTrackingState({ initialState }) {
  return {
    strategySafetyPauseStatuses: new Map(),
    strategySafetyPauseCancellationInProgress: new Set(),
    ownedBuyCancellationInProgress: new Set(),
    trailingBuy: new Map([...getInitialStateArray({
      initialState,
      key: "trailingBuySymbols",
    })].map((symbol) => [symbol, true])),
    paused: new Set(getInitialStateArray({
      initialState,
      key: "pausedMarkets",
    })),
    operatorPausedMarkets: new Set(getInitialStateArray({
      initialState,
      key: "operatorPausedMarkets",
    })),
    durablePausedMarkets: new Set(getInitialStateArray({
      initialState,
      key: "durablePausedMarkets",
    })),
    recoveryManagedPausedMarkets: new Set(getInitialStateArray({
      initialState,
      key: "recoveryManagedPausedMarkets",
    })),
    recoveryManagedCancellationClientOrderIds: new Set(getInitialStateArray({
      initialState,
      key: "recoveryManagedCancellationClientOrderIds",
    })),
    unrequestedTerminalOrderClientIds: new Set(getInitialStateArray({
      initialState,
      key: "unrequestedTerminalOrderClientIds",
    })),
    replacementIntents: new Set(getInitialStateArray({
      initialState,
      key: "replacementIntents",
    })),
    trailingBuyRepriceIntents: new Set(getInitialStateArray({
      initialState,
      key: "trailingBuyRepriceIntents",
    })),
    completedOrderTransitions: new Set(getInitialStateArray({
      initialState,
      key: "completedOrderClientIds",
    })),
    reconciledTerminalOrderClientIds: new Set(getInitialStateArray({
      initialState,
      key: "reconciledTerminalOrderClientIds",
    })),
  }
}

function createInitialEngineState({ initialState = {}, pairs, volatilityPairs = pairs, initialRegistry } = {}) {
  const journalFillsById = createInitialJournalFillIndex({
    journalFills: initialState.journalFills,
  })
  const state = {
    ...createInitialEngineStateCore({
      initialRegistry,
      journalFillsById,
    }),
    ...createInitialEngineTrackingState({ initialState }),
    volatilityProtection: createInitialVolatilityProtection({ markets: volatilityPairs }),
  }
  linkSharedAccountOrderRegistry({
    state,
    initialState,
  })
  return { journalFillsById,
state }
}

function createSerializedTransitionQueue() {
  let transitionTail = Promise.resolve()
  return ({ task } = {}) => {
    const current = transitionTail.then(task)
    transitionTail = current.catch(() => undefined)
    return current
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

function bindSharedAccountOrderRegistry({ state, sharedAccountState } = {}) {
  if (sharedAccountState === undefined) {
    return
  }
  if (!sharedAccountState ||
      typeof sharedAccountState !== "object" ||
      !(sharedAccountState.orderRegistry instanceof OrderRegistry)) {
    throw new TypeError("sharedAccountState must expose an OrderRegistry")
  }
  if (state.registry !== sharedAccountState.orderRegistry) {
    throw new TypeError("initialState.orderRegistry must match sharedAccountState.orderRegistry")
  }
  Object.defineProperty(state, "registry", {
    enumerable: true,
    get: () => sharedAccountState.orderRegistry,
    set: (registry) => {
      if (!(registry instanceof OrderRegistry)) {
        throw new TypeError("sharedAccountState.orderRegistry must remain an OrderRegistry")
      }
      sharedAccountState.orderRegistry = registry
    },
  })
}

function createConservativeMarketMetadataCache({ dependencies, getMarketMetadata } = {}) {
  return createMarketMetadataCache({
    getMarketMetadata,
    now: dependencies.now,
    getSymbolFilters: ({ symbol }) => dependencies.broker.getSymbolFilters({ symbol }),
    validateMarketMetadata: validateMarketTradingReadiness,
  })
}

function createMarketVolatilityRuntime({ dependencies, pairs } = {}) {
  const volatilityPairs = dependencies.volatilityPairs ?? pairs
  const volatilityProtectionEnabled = typeof dependencies.getVolatilityData === "function"
  const isVolatilityProtectionEnabledForSymbol = createMarketVolatilityProtectionEligibility({
    markets: volatilityPairs,
    volatilityProtectionEnabled,
  })
  return {
    volatilityPairs,
    volatilityProtectionEnabled,
    isVolatilityProtectionEnabledForSymbol,
  }
}

function createConservativeEngineState({ initialState, pairs, volatilityPairs = pairs, sharedAccountState } = {}) {
  const initialRegistry = validateInitialEngineState({
    initialState,
    pairs,
  })
  const { state } = createInitialEngineState({
    initialState,
    pairs,
    volatilityPairs,
    initialRegistry,
  })
  bindSharedAccountOrderRegistry({
    state,
    sharedAccountState,
  })
  return state
}

function createConservativeEngineBaseContext({ dependencies } = {}) {
  const {
    appConfig,
    getMarketMetadata,
    initialState,
    hasUnownedOpenOrdersForSymbol,
    sharedAccountState,
  } = dependencies
  const { settings, pairs } = appConfig.strategies[StrategyId.COIN_GRABBER]
  const volatilityRuntime = createMarketVolatilityRuntime({
    dependencies,
    pairs,
  })
  const hasBlockingOpenOrdersForSymbol = ({ symbol } = {}) =>
    pairs[symbol]?.externalOrdersPolicy === EXTERNAL_ORDERS_POLICIES.BLOCK &&
    hasUnownedOpenOrdersForSymbol({ symbol })
  const state = createConservativeEngineState({
    initialState,
    pairs,
    volatilityPairs: volatilityRuntime.volatilityPairs,
    sharedAccountState,
  })
  const marketMetadataCache = createConservativeMarketMetadataCache({
    dependencies,
    getMarketMetadata,
  })
  const runTransition = sharedAccountState?.runTransition ?? createSerializedTransitionQueue()
  const shutdownSafety = createConservativeShutdownSafety({
    state,
    pairs,
    runTransition,
  })
  let strategyEvaluationSequence = 0
  let marketPriceEventSequence = 0
  const recoveryCancellationState = createRecoveryManagedCancellationState({ state })
  const rememberProcessedFill = createProcessedFillTracker({ state })
  const executionFillAccounting = createExecutionFillAccounting({
    state,
    rememberProcessedFill,
  })
  return {
    dependencies,
    settings,
    pairs,
    ...volatilityRuntime,
    hasBlockingOpenOrdersForSymbol,
    marketMetadataCache,
    ...marketMetadataCache,
    state,
    aggressiveStoppedMarkets: new Set(),
    runTransition,
    nextEvaluationId: () => ++strategyEvaluationSequence,
    nextMarketPriceEventId: () => ++marketPriceEventSequence,
    ...recoveryCancellationState,
    ...executionFillAccounting,
    ...shutdownSafety,
  }
}

function createConservativeEnginePublishingContext({ context } = {}) {
  const {
    eventPublisher, getPortfolio, getRecoveryLedger, logger, onPause,
    onOperationalStateStrategyMarketPaused, onSafetyBlockerRaised,
  } = context.dependencies
  context.publishDurableIntent = createDurableIntentPublisher({
    eventPublisher,
  })
  context.publishRecoveryCycleNotCompleted = createRecoveryCycleNotCompletedPublisher({
    eventPublisher,
    getPortfolio,
    getRecoveryLedger,
    pairs: context.pairs,
  })
  const publishStrategyPaused = ({ symbol, reason, error } = {}) => publishLifecycleEvent({
    eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.STRATEGY_PAUSED,
    dataResult: mapStrategyPausedData({
      symbol,
      reason,
      error,
    }),
  })
  context.pause = createPauseHandler({
    state: context.state,
    onOperationalStateStrategyMarketPaused,
    onSafetyBlockerRaised,
    logger,
    eventPublisher,
    publishStrategyPaused,
    onPause,
    cancelOwnedBuyOrdersWithinTransition: (options = {}) =>
      context.cancelOwnedBuyOrdersWithinTransition(options),
  })
}

function createConservativeEngineCancellationContext({ context } = {}) {
  const { broker, eventPublisher, logger } = context.dependencies
  const reconcileFilledAcknowledgement = createAcknowledgedFillReconciliationWorkflow({
    broker,
    pause: context.pause,
    getProcessUserDataEventTransition: () => context.processUserDataEventTransition,
  })
  context.reconcileFilledAcknowledgement = (options = {}) => reconcileFilledAcknowledgement(options)
  const cancellationEventPublishers = createOrderCancellationEventPublishers({
    eventPublisher,
    logger,
    state: context.state,
  })
  context.publishOrderCancelled = cancellationEventPublishers.publishOrderCancelled
  context.publishOrderCancelFailed = cancellationEventPublishers.publishOrderCancelFailed
  const cancellationFailureHandlers = createCancellationFailureHandlers({
    state: context.state,
    pause: context.pause,
    publishOrderCancelFailed: context.publishOrderCancelFailed,
  })
  context.markCancellationUnknown = cancellationFailureHandlers.markCancellationUnknown
  context.markCancellationFailure = cancellationFailureHandlers.markCancellationFailure
  context.ensureCancellationEligible = async ({
    symbol,
    order,
    reason,
    pauseOnFailure = true,
  }) => {
    const result = validateCancellationEligibility({ order })
    if (result.ok) {return result}
    const [error] = result.errors
    context.publishOrderCancelFailed({
      order,
      outcome: "INVALID_CANCELLATION_REQUEST",
      error,
    })
    if (pauseOnFailure) {await context.pause({ symbol,
reason,
error })}
    return result
  }
  context.cancelOrderWithOperationalState = createConservativeOrderCancellationCommand({
    dependencies: context.dependencies,
    state: context.state,
  })
}

function createRecoverySellerStopAdmissionCallbacks({ dependencies } = {}) {
  return {
    isRecoverySellerBuyAdmissionBlocked: () =>
      dependencies.recoverySellerStopWorkflow?.isBuyAdmissionBlocked?.() === true,
    isRecoverySellerSellAdmissionBlocked: () =>
      dependencies.recoverySellerStopWorkflow?.isSellAdmissionBlocked?.() === true,
  }
}

function createConservativeEngineSubmissionContext({ context } = {}) {
  const { dependencies } = context
  context.shutdownRecoverySubmission = { allowed: false }
  context.canSubmit = createSubmissionGate({
    state: context.state,
    getPortfolio: dependencies.getPortfolio,
    getRecoveryLedger: dependencies.getRecoveryLedger,
    canTrade: dependencies.canTrade,
    isStopping: dependencies.isStopping,
    isMarketPriceFresh: dependencies.isMarketPriceFresh,
    isMarketBookFresh: dependencies.isMarketBookFresh,
    getVolatilityData: dependencies.getVolatilityData,
    isVolatilityProtectionEnabledForSymbol: context.isVolatilityProtectionEnabledForSymbol,
    hasBlockingOpenOrdersForSymbol: context.hasBlockingOpenOrdersForSymbol,
    getAccountSafetyBlocker: dependencies.getAccountSafetyBlocker,
    ...createRecoverySellerStopAdmissionCallbacks({ dependencies }),
    isPostOnlyOrderCrossing,
    isShutdownRecoverySubmissionAllowed: () => context.shutdownRecoverySubmission.allowed,
  })
  if (Object.keys(dependencies.recoverySellerPairs ?? {}).length > 0) {
    const latchSubmissionFailure = (input = {}) => latchRecoverySellerSubmissionFailure({
      recoverySellerStopWorkflow: dependencies.recoverySellerStopWorkflow,
      ...input,
    })
    context.submitRecoverySellerOrder = createRecoverySellerOrderSubmitter({
      broker: dependencies.broker,
      recoverySellerAccountingWorkflow: dependencies.recoverySellerWorkflow,
      onDurableSubmissionIntent: dependencies.onOperationalStateSubmissionIntent,
      onDurableSubmissionOutcome: dependencies.onOperationalStateSubmissionOutcome,
      onUnresolvedSubmission: latchSubmissionFailure,
      onOrderValidationFailure: latchSubmissionFailure,
      canSubmit: context.canSubmit,
      onSellReserved: dependencies.onRecoverySellerSellReserved ??
        dependencies.recoverySellerWorkflow?.reserveSellCycle,
    })
  }
  context.submit = makeExecuteStrategyDecision({
    broker: dependencies.broker,
    onDurableSubmissionIntent: dependencies.onOperationalStateSubmissionIntent,
    onDurableSubmissionOutcome: dependencies.onOperationalStateSubmissionOutcome,
    requireDurableSubmission: dependencies.requireOperationalStateSubmissionDurability,
    canSubmit: context.canSubmit,
    ...createConservativeOrderSubmissionLifecycle({
      state: context.state,
      publishDurableIntent: context.publishDurableIntent,
      pause: context.pause,
      eventPublisher: dependencies.eventPublisher,
      reconcileFilledAcknowledgement: context.reconcileFilledAcknowledgement,
      logger: dependencies.logger,
      pairs: context.pairs,
      getCurrentMarketMetadata: context.getCurrentMarketMetadata,
      refreshMarketMetadata: context.refreshMarketMetadata,
    }),
  })
}

function createRecoverySellCancellationHandler({ context, dependencies } = {}) {
  const workflow = createRecoverySellCancellationWorkflow({
    getOwnedActiveOrders: ({ state, marketId }) => getConservativeOwnedActiveOrders({
      state,
      marketId,
    }),
  })
  return (options = {}) => workflow({
    context: {
      state: context.state,
      logger: dependencies.logger,
      ensureCancellationEligible: context.ensureCancellationEligible,
      publishDurableIntent: context.publishDurableIntent,
      cancelOrderWithOperationalState: context.cancelOrderWithOperationalState,
      markCancellationUnknown: context.markCancellationUnknown,
      markCancellationFailure: context.markCancellationFailure,
      publishOrderCancelFailed: context.publishOrderCancelFailed,
      publishOrderCancelled: context.publishOrderCancelled,
      reconcileTerminalOrderFills: context.reconcileTerminalOrderFills,
      assertReconciledSellExecution: context.assertReconciledSellExecution,
      completeRecoveryCycle: dependencies.completeRecoveryCycle,
      publishRecoveryCycleNotCompleted: context.publishRecoveryCycleNotCompleted,
      pause: context.pause,
      pairs: context.pairs,
      eventPublisher: dependencies.eventPublisher,
    },
    ...options,
  })
}

function createConservativeEngineRecoverySubmissionContext({ context } = {}) {
  const { dependencies } = context
  context.cancelAndReconcileRecoverySells = createRecoverySellCancellationHandler({
    context,
    dependencies,
  })
  const trailingBuyCancellation = createTrailingBuyCancellationWorkflow({
    matchesOwnedBuyExecutionIdentity,
  })
  context.cancelAndReconcileTrailingBuy = (options = {}) => trailingBuyCancellation({
    context: {
      ensureCancellationEligible: context.ensureCancellationEligible,
      publishDurableIntent: context.publishDurableIntent,
      cancelOrderWithOperationalState: context.cancelOrderWithOperationalState,
      markCancellationUnknown: context.markCancellationUnknown,
      markCancellationFailure: context.markCancellationFailure,
      publishOrderCancelFailed: context.publishOrderCancelFailed,
      publishOrderCancelled: context.publishOrderCancelled,
      state: context.state,
      broker: dependencies.broker,
      updateTradingAccounting: dependencies.updateTradingAccounting,
      pause: context.pause,
    },
    ...options,
  })
  context.maybeReplaceTrailingBuy = createConservativeTrailingBuyReplacementWorkflow({
    context,
    dependencies,
  })
}

function createEngineRecoverySellerActionAuthorizer({ context, dependencies } = {}) {
  if (Object.keys(dependencies.recoverySellerPairs ?? {}).length === 0) {
    return undefined
  }
  return createRecoverySellerActionAuthorizer({
    state: context.state,
    recoverySellerPairs: dependencies.recoverySellerPairs,
    recoverySellerStopWorkflow: dependencies.recoverySellerStopWorkflow,
    getPortfolio: dependencies.getPortfolio,
    getAccountSnapshot: dependencies.getAccountSnapshot,
    getAdditionalTrackedBaseQuantity: dependencies.getAdditionalTrackedBaseQuantity,
    getAdditionalTrackedQuoteCashFlow: dependencies.getAdditionalTrackedQuoteCashFlow,
    allocateOrderCommitments,
  })
}

function createLatestTransitionEvaluatorDependencies({ context, dependencies, authorizeRecoverySellerAction } = {}) {
  return {
    state: context.state,
    getCurrentMarketMetadata: context.getCurrentMarketMetadata,
    hasBlockingOpenOrdersForSymbol: context.hasBlockingOpenOrdersForSymbol,
    isStopping: dependencies.isStopping,
    canTrade: dependencies.canTrade,
    isMarketPriceFresh: dependencies.isMarketPriceFresh,
    isMarketBookFresh: dependencies.isMarketBookFresh,
    getVolatilityData: dependencies.getVolatilityData,
    isVolatilityProtectionEnabledForSymbol: context.isVolatilityProtectionEnabledForSymbol,
    nextEvaluationId: context.nextEvaluationId,
    getPortfolio: dependencies.getPortfolio,
    getRecoveryLedger: dependencies.getRecoveryLedger,
    pairs: context.pairs,
    settings: context.settings,
    logger: dependencies.logger,
    recoverySellerLogger: dependencies.recoverySellerLogger,
    strategyPolicy: dependencies.strategyPolicy,
    evaluateRecoverySellerTransition: dependencies.evaluateRecoverySellerTransition,
    authorizeRecoverySellerAction,
    recoverySellerPairs: dependencies.recoverySellerPairs,
    aggressivePairs: dependencies.aggressivePairs ?? {},
    getAggressiveGridState: dependencies.getAggressiveGridState,
    transitionAggressiveGridState: dependencies.transitionAggressiveGridState,
    getAggressiveInventoryBasisLedger: dependencies.getAggressiveInventoryBasisLedger,
    isAggressiveMarketStopped: ({ marketId } = {}) =>
      context.aggressiveStoppedMarkets.has(marketId),
    evaluateAggressiveStrategy: dependencies.evaluateAggressiveStrategy,
    recoverySellerWorkflow: dependencies.recoverySellerWorkflow,
    recoverySellerStopWorkflow: dependencies.recoverySellerStopWorkflow,
    submitRecoverySellerOrder: context.submitRecoverySellerOrder,
    getRecoverySellerMarketMetadata: dependencies.getRecoverySellerMarketMetadata,
    pause: context.pause,
    completeRecoveryCycle: dependencies.completeRecoveryCycle,
    eventPublisher: dependencies.eventPublisher,
    publishRecoveryCycleNotCompleted: context.publishRecoveryCycleNotCompleted,
    getAccountSnapshot: dependencies.getAccountSnapshot,
    getAdditionalTrackedBaseQuantity: dependencies.getAdditionalTrackedBaseQuantity,
    getAdditionalTrackedQuoteCashFlow: dependencies.getAdditionalTrackedQuoteCashFlow,
    allocateOrderCommitments,
    submit: context.submit,
    setShutdownRecoverySubmissionAllowed: (value) => { context.shutdownRecoverySubmission.allowed = value },
    evaluateLatestTransition: (options) => context.evaluateLatestTransition(options),
  }
}

function createConservativeEngineEvaluationContext({ context } = {}) {
  const { dependencies } = context
  const authorizeRecoverySellerAction = createEngineRecoverySellerActionAuthorizer({
    context,
    dependencies,
  })
  context.evaluateLatestTransition = createLatestTransitionEvaluator(
    createLatestTransitionEvaluatorDependencies({
      context,
      dependencies,
      authorizeRecoverySellerAction,
    }),
  )
  const workflow = createShutdownRecoveryWorkflow({
    state: context.state,
    getCurrentMarketMetadata: context.getCurrentMarketMetadata,
    getPortfolio: dependencies.getPortfolio,
    getRecoveryLedger: dependencies.getRecoveryLedger,
    pairs: context.pairs,
    strategyPolicy: dependencies.strategyPolicy,
    settings: context.settings,
    isMarketPriceFresh: dependencies.isMarketPriceFresh,
    cancelAndReconcileRecoverySells: context.cancelAndReconcileRecoverySells,
    hasBlockingOpenOrdersForSymbol: context.hasBlockingOpenOrdersForSymbol,
    evaluateLatestTransition: context.evaluateLatestTransition,
    isStopping: dependencies.isStopping,
    runTransition: context.runTransition,
  })
  context.reconcileRecoverySellsForShutdown = workflow.reconcileRecoverySellsForShutdown
  context.auditShutdownRecoverySellCoverage = workflow.auditShutdownRecoverySellCoverage
}

function createConservativeEngineMarketEventContext({ context } = {}) {
  const { dependencies } = context
  const freshMarketPriceWaiter = createFreshMarketPriceWaiter({
    state: context.state,
    isMarketPriceFresh: dependencies.isMarketPriceFresh,
    setTimeoutFn: dependencies.setTimeoutFn,
    clearTimeoutFn: dependencies.clearTimeoutFn,
  })
  context.waitForFreshMarketPrice = freshMarketPriceWaiter.waitForFreshMarketPrice
  context.processMarketBookTransition = createMarketBookTransitionHandler({
    state: context.state,
    isMarketBookFresh: dependencies.isMarketBookFresh,
    evaluateLatestTransition: context.evaluateLatestTransition,
  })
  context.processMarketPriceTransition = createMarketPriceTransitionHandler({
    state: context.state,
    isMarketPriceFresh: dependencies.isMarketPriceFresh,
    getCurrentMarketMetadata: context.getCurrentMarketMetadata,
    logger: dependencies.logger,
    getPortfolio: dependencies.getPortfolio,
    getRecoveryLedger: dependencies.getRecoveryLedger,
    canTrade: dependencies.canTrade,
    maybeReplaceTrailingBuy: context.maybeReplaceTrailingBuy,
    evaluateLatestTransition: context.evaluateLatestTransition,
    nextMarketPriceEventId: context.nextMarketPriceEventId,
    notifyFreshMarketPrice: freshMarketPriceWaiter.notifyFreshMarketPrice,
  })
}

async function latchRecoverySellerSubmissionFailure({
  recoverySellerStopWorkflow,
  order,
  reason,
  outcome,
  error,
} = {}) {
  if (typeof recoverySellerStopWorkflow?.latch !== "function") {
    return toResult({
      error: new Error("Recovery Seller submission failure requires the durable global STOP workflow"),
    })
  }
  let detail = "no additional error details"
  if (error instanceof Error) {
    detail = error.message
  } else if (error !== undefined) {
    detail = String(error)
  }
  const orderIdentity = typeof order?.clientOrderId === "string" && order.clientOrderId.trim()
    ? {
        clientOrderId: order.clientOrderId,
        ...(typeof order.brokerOrderId === "string" && order.brokerOrderId.trim()
          ? { brokerOrderId: order.brokerOrderId }
          : {}),
      }
    : undefined
  return recoverySellerStopWorkflow.latch({
    explanation: `Recovery Seller submission requires operator reconciliation (${reason ?? outcome ?? "UNRESOLVED"}): ${detail}`,
    ...(orderIdentity === undefined ? {} : { orderIdentity }),
  })
}

async function latchRecoverySellerTerminalFailure({
  recoverySellerStopWorkflow,
  order,
  reason,
  error,
} = {}) {
  if (typeof recoverySellerStopWorkflow?.latch !== "function") {
    return toResult({
      error: new Error("Recovery Seller terminal failure requires the durable global STOP workflow"),
    })
  }
  return recoverySellerStopWorkflow.latch({
    explanation: `Recovery Seller terminal SELL reconciliation failed (${reason}): ${error?.message ?? String(error)}`,
    orderIdentity: {
      clientOrderId: order.clientOrderId,
      ...(typeof order.brokerOrderId === "string" && order.brokerOrderId.trim()
        ? { brokerOrderId: order.brokerOrderId }
        : {}),
    },
  })
}

export function createConservativeEngineOrderEventContext({ context } = {}) {
  const { dependencies } = context
  const orderEventWorkflow = makeOrderEventWorkflow({
    state: context.state,
    broker: dependencies.broker,
    eventPublisher: dependencies.eventPublisher,
    logger: dependencies.logger,
    pairs: context.pairs,
    updateTradingAccounting: dependencies.updateTradingAccounting,
    updateAggressiveTradingAccounting: dependencies.updateAggressiveTradingAccounting,
    reconcileAggressiveGridBuyOrderTerminal: dependencies.reconcileAggressiveGridBuyOrderTerminal,
    reconcileAggressiveGridSellOrderTerminal: dependencies.reconcileAggressiveGridSellOrderTerminal,
    updateRecoverySellerAccounting: dependencies.updateRecoverySellerAccounting,
    recordBuyExecutionFill: context.recordBuyExecutionFill,
    recordSellExecutionFill: context.recordSellExecutionFill,
    pause: context.pause,
    resolveRecoveryManagedCancellation: context.resolveRecoveryManagedCancellation,
    cancelAndReconcileRecoverySells: context.cancelAndReconcileRecoverySells,
    evaluateLatestTransition: context.evaluateLatestTransition,
    getReconciledBuyExecutionPrice: context.getReconciledBuyExecutionPrice,
    assertReconciledSellExecution: context.assertReconciledSellExecution,
    completeRecoveryCycle: dependencies.completeRecoveryCycle,
    publishRecoveryCycleNotCompleted: context.publishRecoveryCycleNotCompleted,
    isStopping: dependencies.isStopping,
    onUnownedExternalOrderObserved: dependencies.onUnownedExternalOrderObserved,
    isCurrentProcessClientOrderId: context.submit?.isCurrentProcessClientOrderId,
    reconcileRecoverySellerMixedSell: dependencies.recoverySellerWorkflow?.reconcileTerminalMixedSell,
    latchRecoverySellerStop: ({ order, reason, error } = {}) =>
      latchRecoverySellerTerminalFailure({
        recoverySellerStopWorkflow: dependencies.recoverySellerStopWorkflow,
        order,
        reason,
        error,
      }),
  })
  Object.assign(context, orderEventWorkflow)
  const ownedOrderManagement = createOwnedOrderManagementHandlers({
    state: context.state,
    broker: dependencies.broker,
    processExecutionFillTransition: context.processExecutionFillTransition,
    processUserDataEventTransition: context.processUserDataEventTransition,
    pause: context.pause,
    ensureCancellationEligible: context.ensureCancellationEligible,
    publishDurableIntent: context.publishDurableIntent,
    cancelOrderWithOperationalState: context.cancelOrderWithOperationalState,
    markCancellationUnknown: context.markCancellationUnknown,
    markCancellationFailure: context.markCancellationFailure,
    publishOrderCancelled: context.publishOrderCancelled,
    publishOrderCancelFailed: context.publishOrderCancelFailed,
    runTransition: context.runTransition,
  })
  Object.assign(context, ownedOrderManagement)
}


function createConservativeEngineProtectionContext({ context } = {}) {
  const { dependencies } = context
  const volatilityWorkflow = makeVolatilityProtectionWorkflow({
    state: context.state,
    isStopping: dependencies.isStopping,
    isVolatilityProtectionEnabledForSymbol: context.isVolatilityProtectionEnabledForSymbol,
    getVolatilityData: dependencies.getVolatilityData,
    runTransition: context.runTransition,
    cancelOwnedBuyOrders: context.cancelOwnedBuyOrders,
    evaluateLatest: ({ symbol }) => context.evaluateLatestTransition({ symbol }),
    logger: createMarketComponentLogger({
      logger: dependencies.volatilityLogger ?? dependencies.logger,
      component: "market-volatility-protection",
    }),
  })
  Object.assign(context, volatilityWorkflow)
  Object.assign(context, createConservativeOperatorControlHandlers({
    state: context.state,
    pairs: context.pairs,
    runTransition: context.runTransition,
    volatilityProtectionEnabled: context.volatilityProtectionEnabled,
    hasPendingRecoveryManagedCancellation: context.hasPendingRecoveryManagedCancellation,
    cancelOwnedBuyOrders: context.cancelOwnedBuyOrders,
  }))
}

function getEventRecordMarketSymbol({ record }) {
  return record?.market?.symbol
}

function getUserDataEventSymbolCandidates({ event = {} } = {}) {
  const { executedOrder, order, fill, market, symbol, s } = event ?? {}
  return [
    getEventRecordMarketSymbol({ record: executedOrder }),
    getEventRecordMarketSymbol({ record: order }),
    getEventRecordMarketSymbol({ record: fill }),
    market?.symbol,
    symbol,
    s,
  ]
}

function getUserDataEventSymbol(event) {
  return getUserDataEventSymbolCandidates({ event })
    .find((symbol) => symbol !== undefined && symbol !== null)
}

function createMarketEventOperations({ context } = {}) {
  context.processMarketPrice = async ({ symbol, priceEvent } = {}) => {
    if (context.state.shutdownBuyGate !== true) {
      const protection = await context.refreshVolatilityProtectionIfNeeded({ symbol })
      if (!protection?.ok) {return protection}
    }
    return context.runTransition({ task: () => context.processMarketPriceTransition({
      symbol,
      priceEvent,
    }) })
  }
  context.processBookTicker = async ({ symbol, bookTicker } = {}) => {
    if (context.state.shutdownBuyGate !== true) {
      const protection = await context.refreshVolatilityProtectionIfNeeded({ symbol })
      if (!protection?.ok) {return protection}
    }
    return context.runTransition({ task: () => context.processMarketBookTransition({
      symbol,
      bookTicker,
    }) })
  }
  context.processUserDataEvent = ({ event, recoveryMode = false } = {}) =>
    context.runTransition({ task: async () => {
      const symbol = getUserDataEventSymbol(event)
      if (context.state.shutdownBuyGate === true) {
        context.invalidateShutdownSafety({
          ...(typeof symbol === "string" ? { symbol } : {}),
          reason: "LATE_ORDER_EXECUTION_EVIDENCE",
        })
      }
      return context.processUserDataEventTransition({
        event,
        recoveryMode,
      })
    } })
  context.evaluateLatest = ({ symbol, shutdownRecoveryOnly = false } = {}) =>
    context.runTransition({
      task: () => context.evaluateLatestTransition({
        symbol,
        shutdownRecoveryOnly,
      }),
    })
}

function createShutdownSafetyOperations({ context } = {}) {
  const {
    reconcileOwnedOrders,
    cancelOwnedBuyOrdersForShutdown,
    reconcileRecoverySellsForShutdown,
  } = context
  context.reconcileOwnedOrders = (options = {}) => {
    context.invalidateShutdownSafety({
      ...(typeof options.symbol === "string" ? { symbol: options.symbol } : {}),
      ...(Array.isArray(options.symbols) ? { symbols: options.symbols } : {}),
      reason: "OWNED_ORDER_RECONCILIATION",
    })
    return reconcileOwnedOrders(options)
  }
  context.cancelOwnedBuyOrdersForShutdown = (options = {}) => {
    context.invalidateShutdownSafety({
      ...(typeof options.symbol === "string" ? { symbol: options.symbol } : {}),
      reason: "OWNED_BUY_CANCELLATION",
    })
    return cancelOwnedBuyOrdersForShutdown(options)
  }
  context.reconcileRecoverySellsForShutdown = (options = {}) => {
    context.invalidateShutdownSafety({
      ...(Array.isArray(options.symbols) ? { symbols: options.symbols } : {}),
      reason: "RECOVERY_SELL_RECONCILIATION",
    })
    return reconcileRecoverySellsForShutdown(options)
  }
  context.resumeDeferredEvaluations = () => context.runTransition({
    task: async () => {
      if (context.state.shutdownBuyGate === true) {
        return toResult({
          data: {
            results: [],
            skipped: true,
            reason: "CONSERVATIVE_SHUTDOWN_BUY_GATE_ACTIVE",
          },
        })
      }
      const results = []
      for (const symbol of [...context.state.deferredEvaluations]) {
        const result = await context.evaluateLatestTransition({ symbol })
        results.push({ symbol,
result })
      }
      return toResult({ data: { results } })
    },
  })
}

function createAggressiveStopOperations({ context } = {}) {
  const { dependencies } = context
  const workflow = createAggressiveStopWorkflow({
    aggressivePairs: dependencies.aggressivePairs ?? {},
    stoppedMarkets: context.aggressiveStoppedMarkets,
    getCurrentMarketMetadata: context.getCurrentMarketMetadata,
    getOrders: () => context.state.registry.orders,
    getOwnership: (identity) => context.state.registry.getOwnership(identity),
    getAggressiveGridState: dependencies.getAggressiveGridState ?? (() => undefined),
    getAggressiveInventoryBasisLedger: dependencies.getAggressiveInventoryBasisLedger ?? (() => undefined),
    runTransition: context.runTransition,
    cancelOwnedBuyOrdersForShutdown: context.cancelOwnedBuyOrdersForShutdown,
    reconcileOwnedOrders: context.reconcileOwnedOrders,
    evaluateLatest: context.evaluateLatest,
  })
  context.stopAggressiveMarket = workflow.stopAggressiveMarket
  context.resumeAggressiveMarket = workflow.resumeAggressiveMarket
  context.isAggressiveMarketStopped = workflow.isAggressiveMarketStopped
}

function createConservativeEngineRuntimeOperations({ context } = {}) {
  createMarketEventOperations({ context })
  createShutdownSafetyOperations({ context })
  createAggressiveStopOperations({ context })
  const { dependencies } = context
  context.getOperatorMarketSnapshots = createConservativeOperatorMarketSnapshotsGetter({
    state: context.state,
    pairs: context.pairs,
    runTransition: context.runTransition,
    getCurrentMarketMetadata: context.getCurrentMarketMetadata,
    isMarketPriceFresh: dependencies.isMarketPriceFresh,
    isMarketBookFresh: dependencies.isMarketBookFresh,
    hasBlockingOpenOrdersForSymbol: context.hasBlockingOpenOrdersForSymbol,
    isVolatilityProtectionEnabledForSymbol: context.isVolatilityProtectionEnabledForSymbol,
  })
}

function createConservativeEnginePublicApi({ context } = {}) {
  return Object.freeze({
    processMarketPrice: context.processMarketPrice,
    waitForFreshMarketPrice: context.waitForFreshMarketPrice,
    processBookTicker: context.processBookTicker,
    beginShutdown: context.beginShutdown,
    waitForShutdownGate: context.waitForShutdownGate,
    auditShutdownSafety: context.auditShutdownSafety,
    getShutdownSafetySnapshot: context.getShutdownSafetySnapshot,
    processUserDataEvent: context.processUserDataEvent,
    reconcileOwnedOrders: context.reconcileOwnedOrders,
    reconcileRecoverySellsForShutdown: context.reconcileRecoverySellsForShutdown,
    auditShutdownRecoverySellCoverage: context.auditShutdownRecoverySellCoverage,
    cancelOwnedBuyOrdersForShutdown: context.cancelOwnedBuyOrdersForShutdown,
    cancelOwnedBuyOrdersForSafetyHalt: context.cancelOwnedBuyOrdersForSafetyHalt,
    stopAggressiveMarket: context.stopAggressiveMarket,
    resumeAggressiveMarket: context.resumeAggressiveMarket,
    isAggressiveMarketStopped: context.isAggressiveMarketStopped,
    processVolatilitySnapshot: context.processVolatilitySnapshot,
    getVolatilityProtectionState: ({ symbol } = {}) => context.state.volatilityProtection.get(symbol),
    getOperatorMarketSnapshots: context.getOperatorMarketSnapshots,
    evaluateLatest: context.evaluateLatest,
    resumeDeferredEvaluations: context.resumeDeferredEvaluations,
    getOrders: () => context.state.registry.orders,
    getActiveOrders: () => getConservativeStrategyActiveOrders({ state: context.state }),
    getOrderOwnership: ({ clientOrderId, brokerOrderId } = {}) =>
      context.state.registry.getOwnership({
        clientOrderId,
        brokerOrderId,
      }),
    getRecoveryIntents: () => Object.freeze({
      pausedMarkets: Object.freeze([...context.state.paused]),
      operatorPausedMarkets: Object.freeze([...context.state.operatorPausedMarkets]),
      replacementIntents: Object.freeze([...context.state.replacementIntents]),
      trailingBuyRepriceIntents: Object.freeze([...context.state.trailingBuyRepriceIntents]),
      deferredEvaluations: Object.freeze([...context.state.deferredEvaluations]),
    }),
    getPausedMarkets: () => [...context.state.paused],
    getOperatorPausedMarkets: () => [...context.state.operatorPausedMarkets],
    getOperatorBuyPauseState: () => Object.freeze({
      allBuysPaused: context.state.operatorAllBuysPaused,
      pausedMarkets: Object.freeze([...context.state.operatorBuyPausedMarkets]),
    }),
    pauseMarket: context.pauseMarket,
    resumeMarket: context.resumeMarket,
    pauseBuys: context.pauseBuys,
    resumeBuys: context.resumeBuys,
    getLastBuyPrice: ({ symbol } = {}) => context.state.lastBuyPrices.get(symbol),
  })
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
  createConservativeEngineSubmissionContext({ context })
  createConservativeEngineRecoverySubmissionContext({ context })
  createConservativeEngineEvaluationContext({ context })
  createConservativeEngineMarketEventContext({ context })
  createConservativeEngineOrderEventContext({ context })
  createConservativeEngineProtectionContext({ context })
  createConservativeEngineRuntimeOperations({ context })
  return createConservativeEnginePublicApi({ context })
}
