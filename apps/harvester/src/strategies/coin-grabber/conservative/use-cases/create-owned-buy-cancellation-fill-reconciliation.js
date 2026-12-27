import { Fill } from "@coinzilla/entities"
import { addDecimal, compareDecimal, toResult } from "@coinzilla/utils"
import { CONSERVATIVE_DURABLE_INTENT_ERROR_CODES } from "./durable-intent-publication-error.js"
import { createOwnedBuyReconciliationError } from "./owned-buy-cancellation-errors.js"

export function matchesOwnedBuyExecutionIdentity({ fill, order }) {
  return fill instanceof Fill &&
    fill.market.id === order.market.id &&
    fill.side === "BUY" &&
    fill.brokerOrderId === order.brokerOrderId &&
    (fill.clientOrderId === undefined || fill.clientOrderId === order.clientOrderId)
}

async function readOwnedBuyExecutionHistory({ context, order }) {
  try {
    return await context.broker.getFills({
      symbol: order.market.symbol,
      orderId: order.brokerOrderId,
    })
  } catch (cause) {
    return toResult({ error: cause })
  }
}

function createFillHistoryFailure({ order, reasonPrefix, cause } = {}) {
  return createOwnedBuyReconciliationError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BUY_FILL_HISTORY_RECONCILIATION_FAILED,
    operation: "read-owned-buy-execution-history",
    order,
    reasonCode: `${reasonPrefix}_BUY_FILL_RECONCILIATION_FAILED`,
    explanation: `REASON: Unable to reconcile BUY execution history during ${reasonPrefix}; cancellation cannot be considered fully reconciled.`,
    cause,
  })
}

function createFillIdentityFailure({ order, reasonPrefix } = {}) {
  return createOwnedBuyReconciliationError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BUY_FILL_IDENTITY_MISMATCH,
    operation: "validate-owned-buy-fill-identity",
    order,
    reasonCode: `${reasonPrefix}_BUY_FILL_IDENTITY_MISMATCH`,
    explanation: `REASON: BUY execution history contains a fill for a different order during ${reasonPrefix}; unrelated executions cannot be applied to this position.`,
  })
}

function createDuplicateFillFailure({ order, reasonPrefix } = {}) {
  return createOwnedBuyReconciliationError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BUY_FILL_DUPLICATE_CONFLICT,
    operation: "validate-owned-buy-fill-duplicates",
    order,
    reasonCode: `${reasonPrefix}_BUY_FILL_DUPLICATE_CONFLICT`,
    explanation: `REASON: BUY execution history contains conflicting duplicate fill facts during ${reasonPrefix}; accounting replay is blocked.`,
  })
}

function validateAndIndexOwnedBuyFill({ fill, order, reasonPrefix, fillsById }) {
  if (!matchesOwnedBuyExecutionIdentity({
    fill,
    order,
  })) {
    return {
      ok: false,
      error: createFillIdentityFailure({
        order,
        reasonPrefix,
      }),
    }
  }
  const previous = fillsById.get(fill.id)
  if (previous && JSON.stringify(previous.value) !== JSON.stringify(fill.value)) {
    return {
      ok: false,
      error: createDuplicateFillFailure({
        order,
        reasonPrefix,
      }),
    }
  }
  if (!previous) {
    fillsById.set(fill.id, fill)
  }
  return { ok: true }
}

function sortOwnedBuyFills({ fillsById }) {
  return [...fillsById.values()].sort((...entries) => {
    const [left, right] = entries
    if (left.executedAt !== undefined && right.executedAt !== undefined &&
        left.executedAt !== right.executedAt) {
      return left.executedAt - right.executedAt
    }
    return left.tradeId.localeCompare(right.tradeId)
  })
}

function validateOwnedBuyExecutionHistory({ order, fillsResult, reasonPrefix }) {
  if (!fillsResult?.ok || !Array.isArray(fillsResult.data)) {
    return {
      ok: false,
      error: createFillHistoryFailure({
        order,
        reasonPrefix,
        cause: fillsResult?.errors?.[0],
      }),
    }
  }
  const fillsById = new Map()
  for (const fill of fillsResult.data) {
    const validation = validateAndIndexOwnedBuyFill({
      fill,
      order,
      reasonPrefix,
      fillsById,
    })
    if (!validation.ok) {
      return validation
    }
  }
  return {
    ok: true,
    fills: sortOwnedBuyFills({ fillsById }),
  }
}

function getOwnedBuyReconciledQuantity({ fills }) {
  return fills.reduce((...entries) => {
    const [total, fill] = entries
    return addDecimal({
      left: total,
      right: fill.quantity.amount,
    })
  }, "0")
}

function createBuyFillAccountingFailure({ order, reasonPrefix, cause } = {}) {
  return createOwnedBuyReconciliationError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BUY_FILL_ACCOUNTING_FAILED,
    operation: "apply-owned-buy-execution-fill",
    order,
    reasonCode: `${reasonPrefix}_BUY_FILL_ACCOUNTING_FAILED`,
    explanation: `REASON: BUY fill accounting failed during ${reasonPrefix}; the cancellation reconciliation remains incomplete.`,
    cause,
  })
}

async function applyOwnedBuyExecutionFills({ context, order, fills, reasonPrefix }) {
  let reconciled = 0
  for (const fill of fills) {
    try {
      const currentOrder = context.state.registry.getOrder({
        clientOrderId: order.clientOrderId,
      }) ?? order
      const processed = await context.processExecutionFillTransition({
        order: currentOrder,
        fill,
      })
      if (!processed.ok) {
        const error = createBuyFillAccountingFailure({
          order,
          reasonPrefix,
          cause: processed.errors?.[0],
        })
        return {
          ok: false,
          errors: [error],
          reasonCode: error.reasonCode,
          explanation: error.explanation,
        }
      }
      reconciled += 1
    } catch (cause) {
      const error = createBuyFillAccountingFailure({
        order,
        reasonPrefix,
        cause,
      })
      return {
        ok: false,
        errors: [error],
        reasonCode: error.reasonCode,
        explanation: error.explanation,
      }
    }
  }
  return {
    ok: true,
    data: { reconciled },
  }
}

function createExecutedQuantityMismatch({ order, reasonPrefix, state } = {}) {
  return createOwnedBuyReconciliationError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BUY_EXECUTED_QUANTITY_MISMATCH,
    operation: "reconcile-terminal-buy-executed-quantity",
    order,
    reasonCode: `${reasonPrefix}_BUY_EXECUTED_QUANTITY_MISMATCH`,
    explanation: `REASON: BUY execution history does not match the terminal order executed quantity during ${reasonPrefix}; missing or duplicate execution evidence must be resolved before shutdown.`,
    state,
  })
}

function createSafetyPauseFailure({ order, reasonPrefix, cause, operation } = {}) {
  return createOwnedBuyReconciliationError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_FACT_NOT_DURABLE,
    operation,
    order,
    reasonCode: `${reasonPrefix}_BUY_FILL_RECONCILIATION_PAUSE_NOT_DURABLE`,
    explanation: `REASON: The strategy safety-pause callback failed after BUY fill reconciliation failed during ${reasonPrefix}; the market remains blocked.`,
    cause,
  })
}

async function persistFillFailureSafetyPause({ context, order, reasonPrefix, error } = {}) {
  try {
    if (typeof context.pause !== "function") {
      return createSafetyPauseFailure({
        order,
        reasonPrefix,
        operation: "persist-buy-fill-reconciliation-safety-pause",
      })
    }
    const pauseResult = await context.pause({
      symbol: order.market.symbol,
      reason: error.reasonCode,
      reasonCode: error.reasonCode,
      explanation: error.explanation,
      error,
    })
    if (pauseResult?.ok === false) {
      return createSafetyPauseFailure({
        order,
        reasonPrefix,
        operation: "persist-buy-fill-reconciliation-safety-pause",
        cause: pauseResult.errors?.[0],
      })
    }
    return undefined
  } catch (cause) {
    return cause?.code === CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_FACT_NOT_DURABLE
      ? cause
      : createSafetyPauseFailure({
        order,
        reasonPrefix,
        operation: "persist-buy-fill-reconciliation-safety-pause",
        cause,
      })
  }
}

async function returnFillFailure({ context, order, reasonPrefix, error, pauseOnFailure, createFailure } = {}) {
  if (pauseOnFailure) {
    const pauseError = await persistFillFailureSafetyPause({
      context,
      order,
      reasonPrefix,
      error,
    })
    if (pauseError) {
      return createFailure({
        error: pauseError,
        errors: [error, pauseError],
        pauseReason: pauseError.reasonCode,
        explanation: pauseError.explanation,
      })
    }
  }
  return createFailure({
    error,
    pauseReason: error.reasonCode ?? `${reasonPrefix}_BUY_FILL_RECONCILIATION_FAILED`,
  })
}

async function reconcileValidatedOwnedBuyFills({
  context,
  order,
  cancellation,
  validation,
  reasonPrefix,
  pauseOnFailure,
  createFailure,
}) {
  const reconciledQuantity = getOwnedBuyReconciledQuantity({
    fills: validation.fills,
  })
  if (compareDecimal({
    left: reconciledQuantity,
    right: cancellation.executedQuantity.amount,
  }) !== 0) {
    const error = createExecutedQuantityMismatch({
      order,
      reasonPrefix,
      state: context.state,
    })
    return returnFillFailure({
      context,
      order,
      reasonPrefix,
      error,
      pauseOnFailure,
      createFailure,
    })
  }
  return applyOwnedBuyExecutionFills({
    context,
    order,
    fills: validation.fills,
    reasonPrefix,
  })
}

export async function reconcileOwnedBuyCancellationFillsInternal({
  context,
  order,
  cancellation,
  reasonPrefix,
  pauseOnFailure,
  createFailure,
}) {
  const fillsResult = await readOwnedBuyExecutionHistory({
    context,
    order,
  })
  const validation = validateOwnedBuyExecutionHistory({
    order,
    fillsResult,
    reasonPrefix,
  })
  if (!validation.ok) {
    return returnFillFailure({
      context,
      order,
      reasonPrefix,
      error: validation.error,
      pauseOnFailure,
      createFailure,
    })
  }
  return reconcileValidatedOwnedBuyFills({
    context,
    order,
    cancellation,
    validation,
    reasonPrefix,
    pauseOnFailure,
    createFailure,
  })
}
