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
  } catch (error) {
    return toResult({
      error,
    })
  }
}

function validateOwnedBuyExecutionHistory({ order, fillsResult, reasonPrefix }) {
  if (!fillsResult?.ok || !Array.isArray(fillsResult.data)) {
    return {
      ok: false,
      error: createOwnedBuyReconciliationError({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BUY_FILL_HISTORY_RECONCILIATION_FAILED,
        operation: "read-owned-buy-execution-history",
        order,
        reasonCode: `${reasonPrefix}_BUY_FILL_RECONCILIATION_FAILED`,
        explanation: `REASON: Unable to reconcile BUY execution history during ${reasonPrefix}; cancellation cannot be considered fully reconciled.`,
        cause: fillsResult?.errors?.[0],
      }),
    }
  }
  const fillsById = new Map()
  for (const fill of fillsResult.data) {
    if (!matchesOwnedBuyExecutionIdentity({
      fill,
      order,
    })) {
      return {
        ok: false,
        error: createOwnedBuyReconciliationError({
          code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BUY_FILL_IDENTITY_MISMATCH,
          operation: "validate-owned-buy-fill-identity",
          order,
          reasonCode: `${reasonPrefix}_BUY_FILL_IDENTITY_MISMATCH`,
          explanation: `REASON: BUY execution history contains a fill for a different order during ${reasonPrefix}; unrelated executions cannot be applied to this position.`,
        }),
        reason: `${reasonPrefix}_BUY_FILL_IDENTITY_MISMATCH`,
      }
    }
    const previous = fillsById.get(fill.id)
    if (previous && JSON.stringify(previous.value) !== JSON.stringify(fill.value)) {
      return {
        ok: false,
        error: createOwnedBuyReconciliationError({
          code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BUY_FILL_DUPLICATE_CONFLICT,
          operation: "validate-owned-buy-fill-duplicates",
          order,
          reasonCode: `${reasonPrefix}_BUY_FILL_DUPLICATE_CONFLICT`,
          explanation: `REASON: BUY execution history contains conflicting duplicate fill facts during ${reasonPrefix}; accounting replay is blocked.`,
        }),
        reason: `${reasonPrefix}_BUY_FILL_DUPLICATE_CONFLICT`,
      }
    }
    if (!previous) {
      fillsById.set(fill.id, fill)
    }
  }
  const fills = [...fillsById.values()].sort((...entries) => {
    const [left, right] = entries
    if (left.executedAt !== undefined && right.executedAt !== undefined &&
        left.executedAt !== right.executedAt) {
      return left.executedAt - right.executedAt
    }
    return left.tradeId.localeCompare(right.tradeId)
  })
  return {
    ok: true,
    fills,
  }
}


function getOwnedBuyReconciledQuantity({ fills }) {
  return fills.reduce((...entries) => {
    const [total, fill] = entries
    return addDecimal({ left: total, 
      right: fill.quantity.amount })
  }, "0")
}

async function applyOwnedBuyExecutionFills({ context, order, fills, reasonPrefix }) {
  let reconciled = 0
  for (const fill of fills) {
    const currentOrder = context.state.registry.getOrder({
      clientOrderId: order.clientOrderId,
    }) ?? order
    const processed = await context.processExecutionFillTransition({
      order: currentOrder,
      fill,
    })
    if (!processed.ok) {
      const error = createOwnedBuyReconciliationError({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BUY_FILL_ACCOUNTING_FAILED,
        operation: "apply-owned-buy-execution-fill",
        order,
        reasonCode: `${reasonPrefix}_BUY_FILL_ACCOUNTING_FAILED`,
        explanation: `REASON: BUY fill accounting failed during ${reasonPrefix}; the cancellation reconciliation remains incomplete.`,
        cause: processed.errors?.[0],
        state: context.state,
      })
      return {
        ok: false,
        errors: [error],
        reasonCode: error.reasonCode,
        explanation: error.explanation,
      }
    }
    reconciled += 1
  }
  return {
    ok: true,
    data: {
      reconciled,
    },
  }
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
    reasonPrefix,
  })
  const validation = validateOwnedBuyExecutionHistory({
    order,
    fillsResult,
    reasonPrefix,
  })
  if (!validation.ok) {
    if (pauseOnFailure) {
      try {
        const pauseResult = await context.pause({
          symbol: order.market.symbol,
          reason: validation.reason ?? `${reasonPrefix}_BUY_FILL_RECONCILIATION_FAILED`,
          reasonCode: validation.reason ?? `${reasonPrefix}_BUY_FILL_RECONCILIATION_FAILED`,
          explanation: validation.error.explanation,
          error: validation.error,
        })
        if (pauseResult?.ok === false) {
          throw pauseResult.errors?.[0] ?? createOwnedBuyReconciliationError({
            code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_FACT_NOT_DURABLE,
            operation: "persist-buy-fill-reconciliation-safety-pause",
            order,
            reasonCode: `${reasonPrefix}_BUY_FILL_RECONCILIATION_PAUSE_NOT_DURABLE`,
            explanation: "REASON: The strategy safety-pause callback rejected the BUY fill reconciliation failure.",
            state: context.state,
          })
        }
      } catch (cause) {
        const pauseError = cause?.code === CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_FACT_NOT_DURABLE
          ? cause
          : createOwnedBuyReconciliationError({
          code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_FACT_NOT_DURABLE,
          operation: "persist-buy-fill-reconciliation-safety-pause",
          order,
          reasonCode: `${reasonPrefix}_BUY_FILL_RECONCILIATION_PAUSE_NOT_DURABLE`,
          explanation: `REASON: The strategy safety-pause callback failed after BUY fill reconciliation failed during ${reasonPrefix}; the market remains blocked.`,
          cause,
          state: context.state,
        })
        return createFailure({
          error: pauseError,
          pauseReason: pauseError.reasonCode,
        })
      }
    }
    return createFailure({
      error: validation.error,
      pauseReason: validation.reason ?? `${reasonPrefix}_BUY_FILL_RECONCILIATION_FAILED`,
    })
  }
  const reconciledQuantity = getOwnedBuyReconciledQuantity({
    fills: validation.fills,
  })
  if (compareDecimal({
    left: reconciledQuantity,
    right: cancellation.executedQuantity.amount,
  }) !== 0) {
    const error = createOwnedBuyReconciliationError({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BUY_EXECUTED_QUANTITY_MISMATCH,
      operation: "reconcile-terminal-buy-executed-quantity",
      order,
      reasonCode: `${reasonPrefix}_BUY_EXECUTED_QUANTITY_MISMATCH`,
      explanation: `REASON: BUY execution history does not match the terminal order executed quantity during ${reasonPrefix}; missing or duplicate execution evidence must be resolved before shutdown.`,
      state: context.state,
    })
    if (pauseOnFailure) {
      try {
        const pauseResult = await context.pause({
          symbol: order.market.symbol,
          reason: error.reasonCode,
          reasonCode: error.reasonCode,
          explanation: error.explanation,
          error,
        })
        if (pauseResult?.ok === false) {
          throw pauseResult.errors?.[0] ?? createOwnedBuyReconciliationError({
            code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_FACT_NOT_DURABLE,
            operation: "persist-buy-quantity-mismatch-safety-pause",
            order,
            reasonCode: `${reasonPrefix}_BUY_EXECUTED_QUANTITY_MISMATCH_PAUSE_NOT_DURABLE`,
            explanation: "REASON: The strategy safety-pause callback rejected the BUY quantity mismatch.",
            state: context.state,
          })
        }
      } catch (cause) {
        const pauseError = cause?.code === CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_FACT_NOT_DURABLE
          ? cause
          : createOwnedBuyReconciliationError({
          code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_FACT_NOT_DURABLE,
          operation: "persist-buy-quantity-mismatch-safety-pause",
          order,
          reasonCode: `${reasonPrefix}_BUY_EXECUTED_QUANTITY_MISMATCH_PAUSE_NOT_DURABLE`,
          explanation: `REASON: The strategy safety-pause callback failed after a BUY executed-quantity mismatch during ${reasonPrefix}; the market remains blocked.`,
          cause,
          state: context.state,
        })
        return createFailure({
          error: pauseError,
          pauseReason: pauseError.reasonCode,
        })
      }
    }
    return createFailure({
      error,
      pauseReason: `${reasonPrefix}_BUY_EXECUTED_QUANTITY_MISMATCH`,
    })
  }
  return applyOwnedBuyExecutionFills({
    context,
    order,
    fills: validation.fills,
    reasonPrefix,
  })
}
