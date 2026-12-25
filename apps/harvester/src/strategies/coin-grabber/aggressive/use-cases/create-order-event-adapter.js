import { toResult } from "@coinzilla/utils"

import { AggressiveStrategyError, createAggressiveStrategyError, AGGRESSIVE_STRATEGY_ERROR_CODES } from "../domain/strategy-error.js"
function createAggressiveTerminalFailureError({ order, error } = {}) {
  const detail = error instanceof Error ? error.message : String(error ?? "unknown error")
  if (error instanceof AggressiveStrategyError) {
    return error
  }
  return createAggressiveStrategyError({
    code: AGGRESSIVE_STRATEGY_ERROR_CODES.TERMINAL_RECONCILIATION_FAILED,
    message: `REASON: Aggressive terminal order reconciliation failed for ${order?.clientOrderId ?? "unknown order"}. Detail: ${detail}`,
    context: { clientOrderId: order?.clientOrderId ?? null },
    ...(error === undefined ? {} : { cause: error }),
  })
}

function pauseForAggressiveTerminalFailure({ pause, order, reason, error } = {}) {
  const reasonError = createAggressiveTerminalFailureError({
    order,
    error,
  })
  return pause({
    symbol: order.market.symbol,
    reason,
    explanation: reasonError.message,
    error: reasonError,
  }).then(() => toResult({ error: reasonError }))
}

async function reconcileAggressiveTerminalOrder({
  state,
  pause,
  order,
  ownership,
  canonicalFills,
  reconcile,
  side,
  purpose,
  reason,
} = {}) {
  if (ownership?.purpose !== purpose || order?.side !== side) {
    return undefined
  }
  if (typeof reconcile !== "function") {
    return pauseForAggressiveTerminalFailure({
      pause,
      order,
      reason,
      error: createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.TERMINAL_RECONCILIATION_CAPABILITY_UNAVAILABLE,
message: "REASON: Aggressive grid terminal reconciliation capability is unavailable" }),
    })
  }
  const result = await reconcile({
    order,
    ownership,
    canonicalFills,
  })
  if (result?.ok !== true) {
    return pauseForAggressiveTerminalFailure({
      pause,
      order,
      reason,
      error: result?.errors?.[0] ?? createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.TERMINAL_FILL_HISTORY_NOT_RECONCILED,
message: "Aggressive grid terminal fill history was not reconciled" }),
    }).then((failure) => result?.ok === false ? result : failure)
  }
  state.reconciledTerminalOrderClientIds.add(order.clientOrderId)
  return result
}

function resolveAggressiveExecutionFillAllocations({
  fill,
  ownership,
  resolveAggressiveSellFillAllocations,
}) {
  if (fill.side !== "SELL") {
    return []
  }
  if (typeof resolveAggressiveSellFillAllocations !== "function") {
    throw createAggressiveStrategyError({
      code: AGGRESSIVE_STRATEGY_ERROR_CODES.SELL_ALLOCATION_CAPABILITY_UNAVAILABLE,
      message: "REASON: Aggressive SELL accounting requires the strategy allocation capability",
    })
  }
  try {
    return resolveAggressiveSellFillAllocations({
      fill,
      inventoryLotId: ownership?.inventoryLotId,
    })
  } catch (error) {
    throw createAggressiveStrategyError({
      code: AGGRESSIVE_STRATEGY_ERROR_CODES.SELL_FILL_ALLOCATION_FAILED,
      message: `REASON: Aggressive SELL fill allocation failed for ${fill?.clientOrderId ?? "unknown fill"}. Detail: ${error?.message ?? "unknown error"}`,
      context: { clientOrderId: fill?.clientOrderId ?? null },
      cause: error,
    })
  }
}

async function applyAggressiveExecutionFill({
  updateAggressiveTradingAccounting,
  resolveAggressiveSellFillAllocations,
  recordBuyExecutionFill,
  recordSellExecutionFill,
  fill,
  order,
  ownership,
} = {}) {
  if (typeof updateAggressiveTradingAccounting !== "function") {
    return toResult({
      error: createAggressiveStrategyError({
        code: AGGRESSIVE_STRATEGY_ERROR_CODES.ACCOUNTING_WORKFLOW_UNAVAILABLE,
        message: "REASON: Aggressive accounting workflow is unavailable for an Aggressive-owned fill",
      }),
    })
  }
  let allocations
  try {
    allocations = resolveAggressiveExecutionFillAllocations({
      fill,
      ownership,
      resolveAggressiveSellFillAllocations,
    })
  } catch (error) {
    return toResult({ error })
  }
  const accounting = await updateAggressiveTradingAccounting({
    fill,
    order,
    ownership,
    allocations,
  })
  if (accounting?.ok === true) {
    if (fill.side === "BUY") {
      recordBuyExecutionFill({ fill })
    } else if (fill.side === "SELL") {
      recordSellExecutionFill({ fill })
    }
  }
  return accounting
}

export function createAggressiveOrderEventAdapter({
  updateAggressiveTradingAccounting,
  resolveAggressiveSellFillAllocations,
  reconcileAggressiveGridBuyOrderTerminal,
  reconcileAggressiveGridSellOrderTerminal,
  recordBuyExecutionFill,
  recordSellExecutionFill,
} = {}) {
  return Object.freeze({
    requiresProviderProvenance: updateAggressiveTradingAccounting?.requiresProviderProvenance === true,
    applyExecutionFill: (options = {}) => applyAggressiveExecutionFill({
      updateAggressiveTradingAccounting,
      resolveAggressiveSellFillAllocations,
      recordBuyExecutionFill,
      recordSellExecutionFill,
      ...options,
    }),
    async reconcileTerminalOrder(options = {}) {
      const buyResult = await reconcileAggressiveTerminalOrder({
        ...options,
        reconcile: reconcileAggressiveGridBuyOrderTerminal,
        side: "BUY",
        purpose: "GRID_BUY",
        reason: "AGGRESSIVE_GRID_BUY_TERMINAL_RECONCILIATION_FAILED",
      })
      if (buyResult !== undefined) {
        return buyResult
      }
      return reconcileAggressiveTerminalOrder({
        ...options,
        reconcile: reconcileAggressiveGridSellOrderTerminal,
        side: "SELL",
        purpose: "GRID_SELL",
        reason: "AGGRESSIVE_GRID_SELL_TERMINAL_RECONCILIATION_FAILED",
      })
    },
  })
}
