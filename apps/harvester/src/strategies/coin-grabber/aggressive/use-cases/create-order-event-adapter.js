import { toResult } from "@coinzilla/utils"

function createAggressiveTerminalFailureError({ order, error } = {}) {
  const detail = error instanceof Error ? error.message : String(error ?? "unknown error")
  if (detail.startsWith("REASON: ")) {
    return error
  }
  return new Error(
    `REASON: Aggressive terminal order reconciliation failed for ${order?.clientOrderId ?? "unknown order"}. Detail: ${detail}`,
    { cause: error },
  )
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
      error: new Error("REASON: Aggressive grid terminal reconciliation capability is unavailable"),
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
      error: result?.errors?.[0] ?? new Error("Aggressive grid terminal fill history was not reconciled"),
    }).then((failure) => result?.ok === false ? result : failure)
  }
  state.reconciledTerminalOrderClientIds.add(order.clientOrderId)
  return result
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
      error: new Error("REASON: Aggressive accounting workflow is unavailable for an Aggressive-owned fill"),
    })
  }
  let allocations = []
  if (fill.side === "SELL") {
    if (typeof resolveAggressiveSellFillAllocations !== "function") {
      return toResult({
        error: new Error("REASON: Aggressive SELL accounting requires the strategy allocation capability"),
      })
    }
    try {
      allocations = resolveAggressiveSellFillAllocations({
        fill,
        inventoryLotId: ownership?.inventoryLotId,
      })
    } catch (error) {
      return toResult({
        error: new Error(
          `REASON: Aggressive SELL fill allocation failed for ${fill?.clientOrderId ?? "unknown fill"}. Detail: ${error?.message ?? "unknown error"}`,
          { cause: error },
        ),
      })
    }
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
