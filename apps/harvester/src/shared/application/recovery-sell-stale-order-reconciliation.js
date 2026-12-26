/**
 * Reconciliation of stale cancellation responses against canonical broker order state.
 */
import { RecoverySellCancellationError, RECOVERY_SELL_CANCELLATION_ERROR_CODES } from "../domain/orders/recovery-sell-cancellation-error.js"
import { toResult } from "@coinzilla/utils"
import {
  recoverySellFailure,
  isMatchingCanonicalRecoverySellOrder,
  applyCanonicalRecoverySellOrder,
  fetchCanonicalRecoverySellOrder,
} from "./recovery-sell-canonical-order.js"

async function rejectStaleRecoverySellCancellation({ context,
  order,
  symbol,
  error } = {}) {
  context.publishOrderCancelFailed({
    order,
    outcome: "CANCELLATION_RESPONSE_STALE",
    error,
  })
  await context.pause({
    symbol,
    reason: "RECOVERY_SELL_CANCELLATION_RESPONSE_STALE",
    error,
  })
  return recoverySellFailure({
    error,
    category: "ORDER_TRANSITION",
    stage: "RECOVERY_SELL_CANCELLATION_RESPONSE_STALE",
    retryable: true,
  })
}

function validateStaleRecoverySellCanonicalLookup({ context,
  order,
  symbol,
  lookup }) {
  if (lookup?.ok !== true) {
    return {
      result: rejectStaleRecoverySellCancellation({
        context,
        order,
        symbol,
        error: lookup?.errors?.[0] ??
          new RecoverySellCancellationError({
            message: "Canonical Legacy Position Reducer SELL state is unavailable after a stale cancellation response",
            code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.CANONICAL_ORDER_UNAVAILABLE,
            symbol,
            order,
            stage: "RECOVERY_SELL_STALE_CANCEL_RECONCILIATION",
            operation: "getCanonicalOrder",
          }),
      }),
    }
  }
  const canonicalOrder = lookup.data
  if (!isMatchingCanonicalRecoverySellOrder({
    canonicalOrder,
    order,
  })) {
    return {
      result: rejectStaleRecoverySellCancellation({
        context,
        order,
        symbol,
        error: new RecoverySellCancellationError({
          message: "Broker did not return the identity-matching canonical Legacy Position Reducer SELL after cancellation",
          code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.CANONICAL_ORDER_IDENTITY_MISMATCH,
          symbol,
          order,
          stage: "RECOVERY_SELL_STALE_CANCEL_RECONCILIATION",
          operation: "getCanonicalOrder",
        }),
      }),
    }
  }
  return { canonicalOrder }
}

async function resolveStaleRecoverySellCancellationLookup({ context,
  order,
  symbol,
  lookup }) {
  const canonicalResult = validateStaleRecoverySellCanonicalLookup({
    context,
    order,
    symbol,
    lookup,
  })
  if (canonicalResult.result) {
    return canonicalResult.result
  }
  const reconciliation = await applyCanonicalRecoverySellOrder({
    context,
    order,
    canonicalOrder: canonicalResult.canonicalOrder,
    symbol,
  })
  if (reconciliation?.ok !== true) {
    return reconciliation
  }
  const { order: resolvedOrder } = reconciliation.data
  if (!["CANCELED", "FILLED", "EXPIRED", "REJECTED"].includes(resolvedOrder.status)) {
    return rejectStaleRecoverySellCancellation({
      context,
      order,
      symbol,
      error: new RecoverySellCancellationError({
        message: "Recovery SELL cancellation response is stale relative to a newer non-terminal order update",
        code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.CANONICAL_ORDER_STALE,
        symbol,
        order,
        stage: "RECOVERY_SELL_CANCEL_RACE",
        operation: "applyCanonicalRecoverySellOrder",
      }),
    })
  }
  return toResult({
    data: {
      order: resolvedOrder,
    },
  })
}

async function reconcileStaleRecoverySellCancellation({ context,
  order,
  symbol } = {}) {
  const lookup = await fetchCanonicalRecoverySellOrder({
    context,
    order,
    symbol,
  })
  return resolveStaleRecoverySellCancellationLookup({
    context,
    order,
    symbol,
    lookup,
  })
}

export async function resolveRecoverySellCancellationOrder({ context,
  order,
  canceledOrder,
  symbol }) {
  const update = context.state.registry.applyUpdate({
    order: canceledOrder,
  })
  if (update.unknown) {
    const error = new RecoverySellCancellationError({
      message: "Canceled recovery SELL is not registered by Harvester",
      code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.ORDER_NOT_REGISTERED,
      symbol,
      order,
      stage: "RECOVERY_SELL_CANCEL_REGISTRY",
      operation: "applyCanonicalRecoverySellOrder",
    })
    context.publishOrderCancelFailed({
      order,
      outcome: "NOT_REGISTERED",
      error,
    })
    await context.pause({
      symbol,
      reason: "CANCELED_ORDER_NOT_REGISTERED",
    })
    return recoverySellFailure({
      error,
      category: "OWNERSHIP_INTEGRITY",
      stage: "CANCELED_ORDER_REGISTRY_MATCH",
      retryable: false,
    })
  }

  const terminalStatuses = new Set(["CANCELED", "FILLED", "EXPIRED", "REJECTED"])
  let effectiveCanceledOrder = canceledOrder
  if (update.stale) {
    const latestOrder = context.state.registry.getOrder({
      clientOrderId: canceledOrder.clientOrderId,
    })
    if (terminalStatuses.has(latestOrder?.status)) {
      effectiveCanceledOrder = latestOrder
    } else {
      const reconciliation = await reconcileStaleRecoverySellCancellation({
        context,
        order,
        symbol,
      })
      if (reconciliation?.ok !== true) {
        return reconciliation
      }
      effectiveCanceledOrder = reconciliation.data.order
    }
  } else {
    context.state.registry = update.registry
  }
  return toResult({
    data: {
      canceledOrder: effectiveCanceledOrder,
    },
  })
}
