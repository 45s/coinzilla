import { CanonicalOrder } from "@coinzilla/entities"
import { StrategyId } from "../domain/strategies/strategy-ids.js"
import { getOrderLifecycleStatus, logOrderLifecycle } from "../application/logging/order-lifecycle-log.js"
import { compareDecimal, toResult } from "@coinzilla/utils"
import { EXTERNAL_ORDERS_POLICIES } from "../domain/external-orders-policy.js"
import { HARVESTER_EVENT_NAMES } from "../application/events/event-names.js"
import {
  mapBrokerExecutionReportData,
  mapExecutionUnownedOrderData,
  mapOrderUpdatedData,
  mapRecoveryCycleCompletedData,
} from "../application/events/lifecycle-event-dtos.js"
import { publishLifecycleEvent } from "../application/events/publish-lifecycle-event.js"
import { failureResult, withFailure } from "./recovery-failure.js"


function hasCurrentProcessOrderIdentity({
  isCurrentProcessClientOrderId,
  order,
  event,
} = {}) {
  if (typeof isCurrentProcessClientOrderId !== "function") {
    return true
  }
  return [order.clientOrderId, event.clientOrderId, event.originalClientOrderId]
    .some((clientOrderId) => typeof clientOrderId === "string" &&
      isCurrentProcessClientOrderId(clientOrderId) === true)
}

function isIgnorableExternalOrder({ hasCurrentSessionIdentity, externalOrdersPolicy } = {}) {
  return !hasCurrentSessionIdentity && externalOrdersPolicy === EXTERNAL_ORDERS_POLICIES.IGNORE
}

async function requestExternalOrderReconciliation({
  dependencies,
  order,
  symbol,
} = {}) {
  try {
    dependencies.onUnownedExternalOrderObserved({ order })
    return {
      result: toResult({
        data: {
          ignored: true,
          externalOrder: true,
          externalOrderReconciliationPending: true,
        },
      }),
    }
  } catch (error) {
    await dependencies.pause({
      symbol,
      reason: "UNKNOWN_OR_EXTERNAL_ORDER_EVENT",
      error,
    })
    return {
      result: failureResult({
        error,
        category: "OWNERSHIP_INTEGRITY",
        stage: "EXTERNAL_ORDER_RECONCILIATION_REQUEST",
        retryable: false,
      }),
    }
  }
}

async function handleBlockedExternalOrder({
  dependencies,
  order,
  symbol,
  hasCurrentSessionIdentity,
  externalOrdersPolicy,
} = {}) {
  if (isIgnorableExternalOrder({
    hasCurrentSessionIdentity,
    externalOrdersPolicy,
  })) {
    return {
      result: toResult({
        data: {
          ignored: true,
          externalOrder: true,
        },
      }),
    }
  }
  if (!hasCurrentSessionIdentity &&
      externalOrdersPolicy === EXTERNAL_ORDERS_POLICIES.BLOCK &&
      typeof dependencies.onUnownedExternalOrderObserved === "function") {
    return requestExternalOrderReconciliation({
      dependencies,
      order,
      symbol,
    })
  }
  await dependencies.pause({
    symbol,
    reason: "UNKNOWN_OR_EXTERNAL_ORDER_EVENT",
  })
  return {
    result: failureResult({
      error: new Error("Order update does not belong to a Harvester order"),
      category: "OWNERSHIP_INTEGRITY",
      stage: "ORDER_REGISTRY_MATCH",
      retryable: false,
    }),
  }
}

async function handleUnownedOrderEvent({ dependencies, event, order, symbol } = {}) {
  const { eventPublisher, pairs } = dependencies
  publishLifecycleEvent({
    eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.EXECUTION_UNOWNED_ORDER,
    dataResult: mapExecutionUnownedOrderData({ order }),
  })
  const hasCurrentSessionIdentity = hasCurrentProcessOrderIdentity({
    isCurrentProcessClientOrderId: dependencies.isCurrentProcessClientOrderId,
    order,
    event,
  })
  return handleBlockedExternalOrder({
    dependencies,
    order,
    symbol,
    hasCurrentSessionIdentity,
    externalOrdersPolicy: pairs[symbol]?.externalOrdersPolicy ?? EXTERNAL_ORDERS_POLICIES.IGNORE,
  })
}

function getRegisteredOrder({ registry, order } = {}) {
  const byBrokerOrderId = order.brokerOrderId &&
    typeof registry.getOrderByBrokerOrderId === "function"
    ? registry.getOrderByBrokerOrderId({
      brokerOrderId: order.brokerOrderId,
      marketId: order.market.id,
    })
    : undefined
  const byClientOrderId = registry.getOrder?.({
    clientOrderId: order.clientOrderId,
  })
  if (byBrokerOrderId && byClientOrderId &&
      byBrokerOrderId.clientOrderId !== byClientOrderId.clientOrderId) {
    throw new Error("Order event brokerOrderId and clientOrderId identify different registered orders")
  }
  return byBrokerOrderId ?? byClientOrderId
}

function publishOrderUpdatedEvent({ eventPublisher, registry, previousOrder, order, event } = {}) {
  const updatedOrder = getRegisteredOrder({
    registry,
    order: previousOrder ?? order,
  }) ?? previousOrder ?? order
  const ownership = registry.getOwnership({
    clientOrderId: updatedOrder.clientOrderId,
    brokerOrderId: updatedOrder.brokerOrderId,
    marketId: updatedOrder.market.id,
  })
  publishLifecycleEvent({
    eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.ORDER_UPDATED,
    dataResult: mapOrderUpdatedData({
      order: updatedOrder,
      executionType: event.executionType,
      evidence: event.brokerEvidence,
      ownership,
    }),
  })
}

async function prepareOrderEvent({ dependencies, event } = {}) {
  const { state, eventPublisher } = dependencies
  if (event?.eventType === "executionReport" && event?.brokerEvidence) {
    publishLifecycleEvent({
      eventPublisher,
      eventName: HARVESTER_EVENT_NAMES.BROKER_EXECUTION_REPORT,
      dataResult: mapBrokerExecutionReportData({ evidence: event.brokerEvidence }),
    })
  }
  const order = event?.executedOrder
  if (!(order instanceof CanonicalOrder)) {
    if (event?.eventType === "executionReport") {
      return {
        result: failureResult({
          error: new TypeError("Execution report requires canonical executedOrder"),
          category: "OWNERSHIP_INTEGRITY",
          stage: "CANONICAL_ORDER_VALIDATION",
          retryable: false,
        }),
      }
    }
    return { result: toResult({ data: { ignored: true } }) }
  }
  const { market: { symbol } } = order
  const previousOrder = getRegisteredOrder({
    registry: state.registry,
    order,
  })
  const update = state.registry.applyUpdate({ order })
  if (update.unknown) {
    return handleUnownedOrderEvent({
      dependencies,
      event,
      order,
      symbol,
    })
  }
  state.registry = update.registry
  if (update.applied === true) {
    publishOrderUpdatedEvent({
      eventPublisher,
      registry: state.registry,
      previousOrder,
      order,
      event,
    })
  }
  return {
    order,
    symbol,
    update,
    previousOrder,
  }
}

async function handlePreFillRecoveryState({ dependencies, order, symbol, recoveryMode } = {}) {
  const { state, pause, resolveRecoveryManagedCancellation } = dependencies
  if (state.reconciledTerminalOrderClientIds.delete(order.clientOrderId)) {
    return toResult({ data: { ignored: true,
      terminalStateAlreadyReconciled: true } })
  }
  if (recoveryMode && ["CANCELED", "EXPIRED", "REJECTED"].includes(order.status) &&
      state.unrequestedTerminalOrderClientIds.has(order.clientOrderId)) {
    const error = new Error(`Recovered Harvester order reached a terminal exchange state without a durable cancellation intent: ${order.clientOrderId}`)
    await pause({ symbol,
      reason: "UNREQUESTED_TERMINAL_ORDER_STATE_DURING_RECOVERY",
      error })
    return failureResult({
      error,
      category: "OWNERSHIP_INTEGRITY",
      stage: "UNREQUESTED_TERMINAL_ORDER_STATE",
      retryable: false,
    })
  }
  if (recoveryMode && order.status === "CANCELED" &&
      compareDecimal({ left: order.executedQuantity.amount,
        right: "0" }) === 0) {
    if (resolveRecoveryManagedCancellation({ order })) {
      state.deferredEvaluations.add(symbol)
    }
  }
  return null
}


async function reconcileEventFills({ dependencies, order, event, terminalFillsReconciled } = {}) {
  const { processExecutionFillTransition, reconcileTerminalOrderFills } = dependencies
  const terminalOrder = ["FILLED", "CANCELED", "EXPIRED", "REJECTED"].includes(order.status)
  if (event.executionType === "TRADE" && (!terminalOrder || terminalFillsReconciled)) {
    const fillResult = await processExecutionFillTransition({
      order,
      fill: event.fill,
    })
    if (!fillResult.ok) {
      return fillResult
    }
  }
  if (!terminalFillsReconciled && terminalOrder) {
    const terminal = await reconcileTerminalOrderFills({
      order,
      ...(event.executionType === "TRADE" ? { eventFill: event.fill } : {}),
    })
    if (!terminal?.ok) {
      return terminal
    }
  }
  return null
}

function logStaleCancellationAfterFill({ dependencies, order, state } = {}) {
  if (order.status !== "CANCELED") {
    return
  }
  const reconciledOrder = getRegisteredOrder({
    registry: state.registry,
    order,
  })
  if (reconciledOrder?.status === "FILLED") {
    logOrderLifecycle({
      logger: dependencies.logger,
      order: reconciledOrder,
      status: "STALE_CANCEL_IGNORED",
      method: "system",
    })
  }
}

async function replaceDuplicateStaleSell({ dependencies, order, symbol, recoveryMode } = {}) {
  const { state, cancelAndReconcileRecoverySells, evaluateLatestTransition } = dependencies
  const replaceable = !recoveryMode &&
    order.side === "SELL" &&
    ["OPEN", "PARTIALLY_FILLED"].includes(order.status) &&
    order.brokerOrderId &&
    state.replacementIntents.has(symbol)
  if (!replaceable) {
    return null
  }
  const cancellation = await cancelAndReconcileRecoverySells({
    symbol,
    marketId: order.market.id,
  })
  if (!cancellation.ok) {
    return withFailure(cancellation, {
      category: "ORDER_TRANSITION",
      stage: "RECOVERY_SELL_CANCELLATION",
      retryable: true,
    })
  }
  if (cancellation.data?.deferred === true) {
    return toResult({
      data: {
        ignored: true,
        replacementDeferred: true,
      },
    })
  }
  state.replacementIntents.delete(symbol)
  const replacement = await evaluateLatestTransition({ symbol })
  if (!replacement.ok) {
    return withFailure(replacement, {
      category: "ORDER_TRANSITION",
      stage: "RECOVERY_SELL_REPLACEMENT",
      retryable: true,
    })
  }
  return toResult({
    data: {
      ignored: true,
      recoverySellReplaced: true,
      ...replacement.data,
    },
  })
}

async function handleDuplicateOrStaleUpdate({
  dependencies,
  order,
  symbol,
  update,
  recoveryMode,
  event,
} = {}) {
  const { state } = dependencies
  if (!update.duplicate && !update.stale) {
    return null
  }
  if (update.stale && order.status === "CANCELED") {
    logStaleCancellationAfterFill({
      dependencies,
      order,
      state,
    })
  }
  const isUnprocessedFill = order.status === "FILLED" &&
    !state.completedOrderTransitions.has(order.clientOrderId)
  if (isUnprocessedFill) {
    return null
  }
  const registeredOrder = getRegisteredOrder({
    registry: state.registry,
    order,
  }) ?? order
  if (event.executionType === "TRADE") {
    const fillResult = await reconcileEventFills({
      dependencies,
      order: registeredOrder,
      event,
      terminalFillsReconciled: false,
    })
    if (fillResult) {
      return fillResult
    }
  }
  const replacement = await replaceDuplicateStaleSell({
    dependencies,
    order: registeredOrder,
    symbol,
    recoveryMode,
  })
  if (replacement) {
    return replacement
  }
  return toResult({
    data: {
      ignored: true,
    },
  })
}

async function handleOpenSellReplacement({ dependencies, order, symbol, recoveryMode } = {}) {
  const { state, cancelAndReconcileRecoverySells, evaluateLatestTransition } = dependencies
   if (!recoveryMode && order.side === "SELL" && ["OPEN", "PARTIALLY_FILLED"].includes(order.status) &&
          state.replacementIntents.has(symbol)) {
        const cancellation = await cancelAndReconcileRecoverySells({
          symbol,
          marketId: order.market.id,
        })
        if (!cancellation.ok) {return withFailure(cancellation, {
          category: "ORDER_TRANSITION",
          stage: "RECOVERY_SELL_CANCELLATION",
          retryable: true
        })}
        if (cancellation.data?.deferred === true) {
          return toResult({ data: {
            order,
            replacementDeferred: true
          } })
        }
        state.replacementIntents.delete(symbol)
        const replacement = await evaluateLatestTransition({ symbol })
        if (!replacement.ok) {return withFailure(replacement, {
          category: "ORDER_TRANSITION",
          stage: "RECOVERY_SELL_REPLACEMENT",
          retryable: true
        })}
        return toResult({ data: {
          order,
          recoverySellReplaced: true,
          ...replacement.data
        } })
}

  return null
}
function handlePartialBuyDuringShutdown({ dependencies, order, symbol, recoveryMode } = {}) {
  const { state, isStopping } = dependencies
   if (!recoveryMode && order.side === "BUY" && order.status === "PARTIALLY_FILLED" &&
          isStopping?.()) {
        state.shutdownRecoveryReplanSymbols.add(symbol)
        return toResult({
          data: {
            order,
            waitingForFullFill: true,
            shutdown: true,
            recoverySellReplanPending: true,
          },
        })
}

  return null
}
async function handlePartialBuyWithActiveSell({ dependencies, order, symbol, recoveryMode } = {}) {
  const { state, cancelAndReconcileRecoverySells, evaluateLatestTransition } = dependencies
   if (!recoveryMode && order.side === "BUY" && order.status === "PARTIALLY_FILLED" &&
          state.registry.getActiveOrders({ marketId: order.market.id }).some((active) => active.side === "SELL")) {
        const cancellation = await cancelAndReconcileRecoverySells({
          symbol,
          marketId: order.market.id,
        })
        if (!cancellation.ok) {return withFailure(cancellation, {
          category: "ORDER_TRANSITION",
          stage: "RECOVERY_SELL_CANCELLATION",
          retryable: true
        })}
        if (cancellation.data?.deferred === true) {
          return toResult({ data: {
            order,
            replacementDeferred: true,
            waitingForFullFill: true
          } })
        }
        state.replacementIntents.delete(symbol)
        const replacement = await evaluateLatestTransition({ symbol })
        if (!replacement.ok) {return withFailure(replacement, {
          category: "ORDER_TRANSITION",
          stage: "RECOVERY_SELL_REPLACEMENT",
          retryable: true
        })}
        return toResult({
          data: {
            ...replacement.data,
            order,
            recoverySellReplaced: true,
            waitingForFullFill: true,
          },
        })
}

  return null
}
function handlePartialBuyWaiting({ dependencies, order } = {}) {
  void dependencies
   if (order.status === "PARTIALLY_FILLED") {
        return toResult({ data: {
          order,
          waitingForFullFill: true
        } })
}

  return null
}
async function handlePartialBuyTerminal({ dependencies, order, symbol } = {}) {
  const { state, pause, isStopping } = dependencies
   if (order.side === "BUY" &&
          ["CANCELED", "EXPIRED", "REJECTED"].includes(order.status) &&
          compareDecimal({
            left: order.executedQuantity.amount,
            right: "0"
          }) > 0) {
        if (isStopping?.()) {state.shutdownRecoveryReplanSymbols.add(symbol)}
        await pause({
          symbol,
          reason: "PARTIALLY_FILLED_ORDER_CANCELED_REQUIRES_REVIEW"
        })
        return failureResult({
          error: new Error("Partially filled order canceled; pair paused for review"),
          category: "ACCOUNTING_INTEGRITY",
          stage: "PARTIAL_FILL_TERMINAL_STATE",
          retryable: false,
        })
}

  return null
}
function handleNonterminalOrder({ dependencies, order } = {}) {
  void dependencies
   if (!["FILLED", "CANCELED", "REJECTED", "EXPIRED"].includes(order.status)) {
        return toResult({ data: {
          order,
          waitingForTerminalState: true
        } })
}

  return null
}
function recordCompletedBuyExecution({ state, order, symbol, executionPrice } = {}) {
  state.trailingBuy.set(symbol, false)
  state.buyReferenceOverrides.delete(symbol)
  state.lastBuyPrices.set(symbol, executionPrice)
  state.buyExecutionTotals.delete(order.brokerOrderId)
}

async function getBuyExecutionPrice({ dependencies, order, symbol } = {}) {
  try {
    return {
      ok: true,
      executionPrice: dependencies.getReconciledBuyExecutionPrice({ order }),
    }
  } catch (error) {
    await dependencies.pause({
      symbol,
      reason: "BUY_FILL_RECONCILIATION_FAILED",
      error,
    })
    return {
      ok: false,
      result: failureResult({
        error,
        category: "ACCOUNTING_INTEGRITY",
        stage: "BUY_EXECUTION_PRICE",
        retryable: false,
      }),
    }
  }
}

async function cancelRecoverySellBeforeBuyResume({ dependencies, order, symbol, recoveryMode } = {}) {
  if (recoveryMode) {
    return undefined
  }
  const cancellation = await dependencies.cancelAndReconcileRecoverySells({
    symbol,
    marketId: order.market.id,
  })
  if (!cancellation.ok) {
    return withFailure(cancellation, {
      category: "ORDER_TRANSITION",
      stage: "RECOVERY_SELL_CANCELLATION",
      retryable: true,
    })
  }
  return undefined
}

async function handleBuyFilled({ dependencies, order, symbol, recoveryMode } = {}) {
  if (order.status !== "FILLED" || order.side !== "BUY") {
    return null
  }
  const { state, isStopping, resolveRecoveryManagedCancellation } = dependencies
  if (recoveryMode) {
    resolveRecoveryManagedCancellation({ order })
  }
  const priceResult = await getBuyExecutionPrice({
    dependencies,
    order,
    symbol,
  })
  if (!priceResult.ok) {
    return priceResult.result
  }
  if (isStopping?.()) {
    state.shutdownRecoveryReplanSymbols.add(symbol)
    recordCompletedBuyExecution({
      state,
      order,
      symbol,
      executionPrice: priceResult.executionPrice,
    })
    return toResult({
      data: {
        order,
        shutdown: true,
        recoverySellReplanPending: true,
      },
    })
  }
  const cancellation = await cancelRecoverySellBeforeBuyResume({
    dependencies,
    order,
    symbol,
    recoveryMode,
  })
  if (cancellation) {
    return cancellation
  }
  recordCompletedBuyExecution({
    state,
    order,
    symbol,
    executionPrice: priceResult.executionPrice,
  })
  return null
}

async function handleRejectedOrder({ dependencies, order, symbol } = {}) {
  const { pause } = dependencies
   if (order.status === "REJECTED") {
        await pause({
          symbol,
          reason: "ORDER_REJECTED"
        })
        return toResult({ data: {
          order,
          paused: true
        } })
}

  return null
}
async function handleSellCanceled({ dependencies, order, symbol, recoveryMode } = {}) {
  const { state, evaluateLatestTransition } = dependencies
   if (order.side === "SELL" && ["CANCELED", "EXPIRED"].includes(order.status)) {
        if (recoveryMode) {
          // Recovery reconciliation establishes exchange facts only. It must
          // not submit a replacement until startup has reconciled every
          // same-market cancellation intent and the runtime resumes trading.
          state.deferredEvaluations.add(symbol)
          return toResult({
            data: {
              order,
              terminalFillHistoryReconciled: true,
              recoveryReplacementDeferred: true,
            },
          })
        }
        state.replacementIntents.delete(symbol)
        const replacement = await evaluateLatestTransition({ symbol })
        if (!replacement.ok) {return withFailure(replacement, {
          category: "ORDER_TRANSITION",
          stage: "RECOVERY_SELL_REPLACEMENT",
          retryable: true
        })}
        return toResult({
          data: {
            ...replacement.data,
            order,
            reevaluate: true,
            terminalFillHistoryReconciled: true,
            recoverySellReplaced: true,
          },
        })
}

  return null
}
async function completeSellRecoveryCycle({ dependencies, order, symbol } = {}) {
  const {
    pause,
    assertReconciledSellExecution,
    completeRecoveryCycle,
    pairs,
  } = dependencies
  try {
    assertReconciledSellExecution({ order })
  } catch (error) {
    await pause({ symbol,
      reason: "SELL_FILL_RECONCILIATION_FAILED",
      error })
    return failureResult({
      error,
      category: "ACCOUNTING_INTEGRITY",
      stage: "SELL_FILL_RECONCILIATION",
      retryable: false,
    })
  }
  const completion = await completeRecoveryCycle({
    marketId: order.market.id,
    keepQuantity: String(pairs[symbol].keepQuantity),
    minProfit: String(pairs[symbol].minProfit),
    sellOrder: order,
  })
  if (!completion?.ok) {
    await pause({
      symbol,
      reason: completion?.data?.reason ?? "RECOVERY_CYCLE_COMPLETION_FAILED",
      error: completion?.errors?.[0],
    })
    return failureResult({
      errors: completion?.errors ?? [new Error("Recovery cycle completion evaluation failed")],
      category: "ACCOUNTING_INTEGRITY",
      stage: "RECOVERY_CYCLE_COMPLETION",
      retryable: false,
    })
  }
  return { ok: true,
    completion }
}

async function handleIncompleteSellRecoveryCycle({ dependencies, order, symbol, completion } = {}) {
  const { state, pause, publishRecoveryCycleNotCompleted } = dependencies
  if (completion.data?.eligible) {return null}
  publishRecoveryCycleNotCompleted({ order,
    completion })
  if (["RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH", "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY"].includes(completion.data?.reason) &&
      completion.data?.pause === false) {
    state.sellExecutionTotals.delete(order.brokerOrderId)
    return toResult({
      data: {
        order,
        reevaluate: true,
        residualSellThrough: true,
        realizedNetProfit: completion.data.realizedNetProfit,
      },
    })
  }
  await pause({
    symbol,
    reason: completion.data?.reason ?? "RECOVERY_CYCLE_COMPLETION_FAILED",
  })
  return failureResult({
    error: new Error("Recovery cycle did not meet completion conditions"),
    category: "ACCOUNTING_INTEGRITY",
    stage: "RECOVERY_CYCLE_COMPLETION",
    retryable: false,
  })
}

function publishCompletedSellRecoveryCycle({ dependencies, order, symbol, completion } = {}) {
  const { state, eventPublisher, pairs } = dependencies
  publishLifecycleEvent({
    eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_COMPLETED,
    dataResult: mapRecoveryCycleCompletedData({
      symbol,
      marketId: order.market.id,
      freeQuantity: completion.data.freeQuantity,
      keepQuantity: String(pairs[symbol].keepQuantity),
      minProfit: String(pairs[symbol].minProfit),
      realizedNetProfit: completion.data.realizedNetProfit,
      ...(completion.data.dust === undefined ? {} : { dust: completion.data.dust }),
    }),
  })
  state.sellExecutionTotals.delete(order.brokerOrderId)
  state.completedRecoverySellSymbols.delete(symbol)
  state.completedRecoverySellOrdersBySymbol.delete(symbol)
  state.trailingBuy.set(symbol, true)
}

async function handleSellFilled({ dependencies, order, symbol, recoveryMode } = {}) {
  const { state, resolveRecoveryManagedCancellation } = dependencies
  if (order.status !== "FILLED" || order.side !== "SELL") {return null}
  state.completedRecoverySellSymbols.add(symbol)
  state.completedRecoverySellOrdersBySymbol.set(symbol, order)
  if (recoveryMode) {
    resolveRecoveryManagedCancellation({ order })
  } else {
    state.replacementIntents.delete(symbol)
  }
  const result = await completeSellRecoveryCycle({ dependencies,
    order,
    symbol })
  if (!result.ok) {return result}
  const incomplete = await handleIncompleteSellRecoveryCycle({ dependencies,
    order,
    symbol,
    completion: result.completion,
  })
  if (incomplete) {return incomplete}
  publishCompletedSellRecoveryCycle({
    dependencies,
    order,
    symbol,
    completion: result.completion,
  })
  return null
}

function isTerminalRecoverySellerOrderStatus(status) {
  return ["FILLED", "CANCELED", "EXPIRED", "REJECTED"].includes(status)
}

function handleRecoverySellerFilledBuy({ state, order, symbol, recoveryMode } = {}) {
  if (order.side !== "BUY" || order.status !== "FILLED") {
    return null
  }
  if (recoveryMode) {
    state.deferredEvaluations.add(symbol)
    return toResult({
      data: {
        order,
        recoverySellerOrder: true,
        waitingForTerminalState: false,
        terminalFillHistoryReconciled: true,
        recoveryReplacementDeferred: true,
      },
    })
  }
  return toResult({
    data: {
      order,
      recoverySellerOrder: true,
      waitingForTerminalState: false,
      terminalFillHistoryReconciled: true,
      reevaluate: true,
    },
  })
}

async function handleUnreconciledRecoverySellerSell({ state, pause, order, symbol } = {}) {
  const terminalSell = order.side === "SELL" && isTerminalRecoverySellerOrderStatus(order.status)
  if (!terminalSell || state.reconciledTerminalOrderClientIds.has(order.clientOrderId)) {
    return null
  }
  const error = new Error("Recovery Seller terminal SELL has no committed mixed-SELL reconciliation")
  await pause({
    symbol,
    reason: "RS_TERMINAL_SELL_RECONCILIATION_MISSING",
    error,
  })
  return failureResult({
    error,
    category: "ACCOUNTING_INTEGRITY",
    stage: "RS_TERMINAL_SELL_RECONCILIATION",
    retryable: false,
  })
}

async function handlePartiallyFilledRecoverySellerBuyTerminal({ pause, order, symbol } = {}) {
  const terminalNonFilledBuy = order.side === "BUY" &&
    ["CANCELED", "EXPIRED", "REJECTED"].includes(order.status)
  const hasExecutedQuantity = compareDecimal({
    left: order.executedQuantity.amount,
    right: "0",
  }) > 0
  if (!terminalNonFilledBuy || !hasExecutedQuantity) {
    return null
  }
  const error = new Error("Partially filled Recovery Seller BUY reached a terminal non-FILLED state")
  await pause({
    symbol,
    reason: "RS_PARTIALLY_FILLED_BUY_TERMINAL",
    error,
  })
  return failureResult({
    error,
    category: "ACCOUNTING_INTEGRITY",
    stage: "RS_PARTIAL_BUY_TERMINAL",
    retryable: false,
  })
}

async function handleRecoverySellerOrderStatus({ dependencies, order, symbol, recoveryMode } = {}) {
  const { state, pause } = dependencies
  const ownership = state.registry.getOwnership?.({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  if (ownership?.strategyId !== StrategyId.RECOVERY_SELLER) {
    return null
  }

  const unreconciledSellResult = await handleUnreconciledRecoverySellerSell({
    state,
    pause,
    order,
    symbol,
  })
  if (unreconciledSellResult) {
    return unreconciledSellResult
  }
  const partialBuyTerminalResult = await handlePartiallyFilledRecoverySellerBuyTerminal({
    pause,
    order,
    symbol,
  })
  if (partialBuyTerminalResult) {
    return partialBuyTerminalResult
  }

  const filledBuyResult = handleRecoverySellerFilledBuy({
    state,
    order,
    symbol,
    recoveryMode,
  })
  if (filledBuyResult) {
    return filledBuyResult
  }
  const terminalOrder = isTerminalRecoverySellerOrderStatus(order.status)
  return toResult({
    data: {
      order,
      recoverySellerOrder: true,
      waitingForTerminalState: !terminalOrder,
      terminalFillHistoryReconciled: terminalOrder,
    },
  })
}

async function handleOrderStatus({ dependencies, order, symbol, recoveryMode } = {}) {
  const recoverySellerResult = await handleRecoverySellerOrderStatus({
    dependencies,
    order,
    symbol,
    recoveryMode,
  })
  if (recoverySellerResult) {
    return recoverySellerResult
  }
  const handlers = [
    handleOpenSellReplacement,
    handlePartialBuyDuringShutdown,
    handlePartialBuyWithActiveSell,
    handlePartialBuyWaiting,
    handlePartialBuyTerminal,
    handleNonterminalOrder,
    handleBuyFilled,
    handleRejectedOrder,
    handleSellCanceled,
    handleSellFilled,
  ]
  for (const handler of handlers) {
    const result = await handler({ dependencies,
      order,
      symbol,
      recoveryMode })
    if (result) {return result}
  }
  return null
}
async function prepareUserDataEventTransition({
  dependencies,
  event,
  recoveryMode,
  terminalFillsReconciled,
} = {}) {
  const prepared = await prepareOrderEvent({
    dependencies,
    event,
  })
  if (prepared.result) {
    return {
      result: prepared.result,
    }
  }
  const { order, symbol, update, previousOrder } = prepared
  const recoveryGuard = await handlePreFillRecoveryState({
    dependencies,
    order,
    symbol,
    recoveryMode,
  })
  if (recoveryGuard) {
    return {
      result: recoveryGuard,
    }
  }
  const duplicateResult = await handleDuplicateOrStaleUpdate({
    dependencies,
    order,
    symbol,
    update,
    recoveryMode,
    event,
  })
  if (duplicateResult) {
    return {
      result: duplicateResult,
    }
  }
  const fillResult = await reconcileEventFills({
    dependencies,
    order,
    event,
    terminalFillsReconciled,
  })
  if (fillResult) {
    return {
      result: fillResult,
    }
  }
  return {
    order,
    symbol,
    update,
    previousOrder,
  }
}

function markCompletedOrderTransition({ state, order } = {}) {
  if (order.status !== "FILLED") {
    return null
  }
  if (state.completedOrderTransitions.has(order.clientOrderId)) {
    return toResult({
      data: {
        ignored: true,
      },
    })
  }
  state.completedOrderTransitions.add(order.clientOrderId)
  return null
}

function publishOrderLifecycleUpdate({ dependencies, order, previousOrder, update } = {}) {
  if (update.applied !== true) {
    return
  }
  const reconciledOrder = getRegisteredOrder({
    registry: dependencies.state.registry,
    order,
  }) ?? order
  const lifecycleStatus = getOrderLifecycleStatus({
    order: reconciledOrder,
    previousOrder,
  })
  if (!lifecycleStatus) {
    return
  }
  const ownership = dependencies.state.registry.getOwnership?.({
    clientOrderId: reconciledOrder.clientOrderId,
    brokerOrderId: reconciledOrder.brokerOrderId,
  })
  logOrderLifecycle({
    logger: dependencies.logger,
    order: reconciledOrder,
    ownership,
    status: lifecycleStatus,
  })
}

async function processUserDataEventTransition({
  dependencies,
  event,
  recoveryMode = false,
  terminalFillsReconciled = false,
} = {}) {
  const { state } = dependencies
  try {
    const prepared = await prepareUserDataEventTransition({
      dependencies,
      event,
      recoveryMode,
      terminalFillsReconciled,
    })
    if (prepared.result) {
      return prepared.result
    }
    const { order, symbol, update, previousOrder } = prepared
    publishOrderLifecycleUpdate({
      dependencies,
      order,
      previousOrder,
      update,
    })
    const completedTransition = markCompletedOrderTransition({
      state,
      order,
    })
    if (completedTransition) {
      return completedTransition
    }
    const statusResult = await handleOrderStatus({
      dependencies,
      order,
      symbol,
      recoveryMode,
    })
    if (statusResult) {
      return statusResult
    }
    if (recoveryMode) {
      state.deferredEvaluations.add(symbol)
    }
    return toResult({
      data: {
        order,
        reevaluate: true,
      },
    })
  } catch (error) {
    return failureResult({
      error,
      category: "ACCOUNTING_INTEGRITY",
      stage: "UNCLASSIFIED_ORDER_EVENT_TRANSITION",
      retryable: false,
    })
  }
}

export function createUserDataEventTransition(dependencies = {}) {
  return (options = {}) => processUserDataEventTransition({ dependencies,
    ...options })
}
