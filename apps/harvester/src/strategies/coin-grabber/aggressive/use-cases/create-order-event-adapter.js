import { toResult } from "@coinzilla/utils"

function pauseForAggressiveTerminalFailure({ pause, order, reason, error } = {}) {
  return pause({
    symbol: order.market.symbol,
    reason,
    error,
  }).then(() => toResult({ error }))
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
      return toResult({ error })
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
        explanation: `REASON: Aggressive grid BUY terminal reconciliation failed; broker order ownership and fill history must be reconciled before further execution. Detail: ${error.message}`,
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
        explanation: `REASON: Aggressive grid SELL terminal reconciliation failed; originating BUY inventory and broker fill history must be reconciled before further execution. Detail: ${error.message}`,
      })
    },
  })
}
