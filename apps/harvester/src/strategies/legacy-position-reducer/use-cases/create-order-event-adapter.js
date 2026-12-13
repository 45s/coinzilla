import { toResult } from "@coinzilla/utils"

async function pauseAndLatchTerminalFailure({
  pause,
  latchLegacyPositionReducerStop,
  order,
  reason,
  error,
} = {}) {
  let failure = error
  try {
    if (typeof latchLegacyPositionReducerStop !== "function") {
      throw new Error("LPR terminal reconciliation requires the durable global STOP workflow")
    }
    const stopped = await latchLegacyPositionReducerStop({
      order,
      reason,
      error,
    })
    if (stopped?.ok !== true || stopped.data?.durable !== true) {
      throw stopped?.errors?.[0] ?? new Error("LPR terminal reconciliation STOP was not durably acknowledged")
    }
  } catch (stopError) {
    failure = new AggregateError(
      [error, stopError],
      "LPR terminal reconciliation failed and its global STOP could not be confirmed",
    )
  }
  await pause({
    symbol: order.market.symbol,
    reason,
    error: failure,
  })
  return toResult({ error: failure })
}

function resolveUnfilledTerminalFailure({ order, result, canonicalFills, replacementAuthorized }) {
  const replacementCanContinue = replacementAuthorized &&
    (canonicalFills.length === 0 || result.data?.profitability?.eligible === true)
  if (replacementCanContinue) {
    return null
  }
  return {
    reason: "RS_TERMINAL_SELL_NOT_FILLED_STOP",
    error: new Error(`Legacy Position Reducer terminal SELL ended as ${order.status}; the cycle remains unresolved`),
  }
}

function resolveTerminalFailure({ order, result, canonicalFills = [], replacementAuthorized = false } = {}) {
  if (result?.ok !== true) {
    return {
      reason: "RS_TERMINAL_MIXED_SELL_RECONCILIATION_FAILED",
      error: result?.errors?.[0] ?? new Error("LPR terminal mixed-SELL reconciliation failed"),
    }
  }
  if (order.status !== "FILLED") {
    return resolveUnfilledTerminalFailure({
      order,
      result,
      canonicalFills,
      replacementAuthorized,
    })
  }
  if (result.data?.profitability?.eligible !== true) {
    return {
      reason: "RS_TERMINAL_SELL_PROFITABILITY_STOP",
      error: new Error("Legacy Position Reducer FILLED SELL did not meet the approved realized-profitability threshold"),
    }
  }
  return null
}

async function applyLegacyPositionReducerExecutionFill({
  updateLegacyPositionReducerAccounting,
  recordSellExecutionFill,
  fill,
  order,
  ownership,
} = {}) {
  if (fill.side === "SELL") {
    if (typeof recordSellExecutionFill !== "function") {
      return toResult({
        error: new TypeError("LPR SELL staging requires the canonical execution-fill recorder"),
      })
    }
    recordSellExecutionFill({ fill })
    return toResult({
      data: {
        stagedForTerminalReconciliation: true,
      },
    })
  }
  if (typeof updateLegacyPositionReducerAccounting !== "function") {
    return toResult({
      error: new Error("LPR BUY accounting workflow is unavailable for an LPR-owned fill"),
    })
  }
  return updateLegacyPositionReducerAccounting({
    fill,
    order,
    ownership,
  })
}

async function reconcileLegacyPositionReducerTerminalOrder({
  state,
  pause,
  order,
  canonicalFills,
  replacementAuthorized,
  reconcileLegacyPositionReducerMixedSell,
  latchLegacyPositionReducerStop,
} = {}) {
  if (order?.side === "BUY") {
    return toResult({
      data: {
        handled: true,
        legacyPositionReducerOrder: true,
      },
    })
  }
  if (order?.side !== "SELL") {
    return undefined
  }
  if (typeof reconcileLegacyPositionReducerMixedSell !== "function") {
    return pauseAndLatchTerminalFailure({
      pause,
      latchLegacyPositionReducerStop,
      order,
      reason: "RS_TERMINAL_MIXED_SELL_RECONCILIATION_UNAVAILABLE",
      error: new Error("LPR terminal SELL requires the mixed-SELL accounting workflow"),
    })
  }
  const result = await reconcileLegacyPositionReducerMixedSell({
    order,
    canonicalFills,
    replacementAuthorized,
  })
  const failure = resolveTerminalFailure({
    order,
    result,
    canonicalFills,
    replacementAuthorized,
  })
  if (failure) {
    return pauseAndLatchTerminalFailure({
      pause,
      latchLegacyPositionReducerStop,
      order,
      ...failure,
    })
  }
  state.reconciledTerminalOrderClientIds.add(order.clientOrderId)
  return result
}

export function createLegacyPositionReducerOrderEventAdapter({
  updateLegacyPositionReducerAccounting,
  recordSellExecutionFill,
  reconcileLegacyPositionReducerMixedSell,
  latchLegacyPositionReducerStop,
} = {}) {
  return Object.freeze({
    requiresProviderProvenance: updateLegacyPositionReducerAccounting?.requiresProviderProvenance === true,
    applyExecutionFill: (options = {}) => applyLegacyPositionReducerExecutionFill({
      updateLegacyPositionReducerAccounting,
      recordSellExecutionFill,
      ...options,
    }),
    reconcileTerminalOrder: (options = {}) => reconcileLegacyPositionReducerTerminalOrder({
      reconcileLegacyPositionReducerMixedSell,
      latchLegacyPositionReducerStop,
      ...options,
    }),
  })
}
