import { compareDecimal, toResult } from "@coinzilla/utils"
import { HARVESTER_EVENT_NAMES } from "../../../../application/events/event-names.js"
import { mapRecoveryCycleCompletedData } from "../../../../application/events/lifecycle-event-dtos.js"
import { publishLifecycleEvent } from "../../../../application/events/publish-lifecycle-event.js"
import { failureResult, withFailure } from "../../../../application/recovery/recovery-failure.js"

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

export async function handleConservativeOrderStatus({
  dependencies,
  order,
  symbol,
  recoveryMode,
} = {}) {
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
    const result = await handler({
      dependencies,
      order,
      symbol,
      recoveryMode,
    })
    if (result) {
      return result
    }
  }
  return null
}
