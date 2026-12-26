/**
 * Canonical identity and UNKNOWN-state reconciliation for owned Recovery SELLs.
 * Strategy policy remains injected by the shared cancellation workflow.
 */

import { CanonicalOrder } from "@coinzilla/entities"
import {
  RECOVERY_SELL_CANCELLATION_ERROR_CODES,
  RecoverySellCancellationError,
} from "../domain/orders/recovery-sell-cancellation-error.js"
import { toResult } from "@coinzilla/utils"
import { normalizeStrategyId } from "../domain/strategy-ids.js"
import { failureResult } from "../../use-cases/recovery-failure.js"

export function recoverySellFailure({
  error,
  errors,
  category = "ORDER_TRANSITION",
  stage = "RECOVERY_SELL_CANCELLATION",
  retryable = true,
}) {
  return failureResult({
    ...(errors === undefined ? { error } : { errors }),
    category,
    stage,
    retryable,
  })
}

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

function resolveStaleRecoverySellCancellationLookup({ context,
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
  const reconciliation = applyCanonicalRecoverySellOrder({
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

async function rejectUnknownRecoverySellOrder({ context,
  order,
  symbol,
  error } = {}) {
  context.publishOrderCancelFailed({
    order,
    outcome: "ORDER_STATE_UNKNOWN",
    error,
  })
  await context.pause({
    symbol,
    reason: "RECOVERY_SELL_ORDER_STATE_UNKNOWN",
    error,
  })
  return recoverySellFailure({
    error,
    stage: "RECOVERY_SELL_ORDER_RECONCILIATION",
  })
}

async function fetchCanonicalRecoverySellOrder({ context,
  order,
  symbol } = {}) {
  if (typeof context.broker?.getCanonicalOrder !== "function" ||
      typeof order.clientOrderId !== "string" || !order.clientOrderId.trim()) {
    return toResult({
      error: new RecoverySellCancellationError({
        message: "Recovery SELL status is UNKNOWN and authoritative broker lookup is unavailable",
        code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.UNKNOWN_ORDER_LOOKUP_UNAVAILABLE,
        symbol,
        order,
        stage: "RECOVERY_SELL_UNKNOWN_STATUS",
        operation: "getCanonicalOrder",
      }),
    })
  }
  try {
    const identifier = typeof order.brokerOrderId === "string" && order.brokerOrderId.trim()
      ? { orderId: order.brokerOrderId }
      : { clientOrderId: order.clientOrderId }
    return await context.broker.getCanonicalOrder({
      symbol,
      ...identifier,
    })
  } catch (error) {
    return toResult({ error })
  }
}

export function isMatchingCanonicalRecoverySellOrder({ canonicalOrder,
  order } = {}) {
  const brokerOrderIdMatches = typeof order.brokerOrderId !== "string" ||
    canonicalOrder?.brokerOrderId === order.brokerOrderId
  return canonicalOrder instanceof CanonicalOrder &&
    typeof canonicalOrder.brokerOrderId === "string" &&
    canonicalOrder.brokerOrderId.trim().length > 0 &&
    canonicalOrder.clientOrderId === order.clientOrderId &&
    brokerOrderIdMatches &&
    canonicalOrder.market?.id === order.market?.id &&
    canonicalOrder.side === "SELL" &&
    canonicalOrder.status !== "UNKNOWN"
}

function attachCanonicalRecoverySellBrokerIdentity({ context,
  order,
  canonicalOrder,
  symbol,
  registry }) {
  let attachment
  try {
    attachment = registry.attachAcknowledgedBrokerOrderId({
      order: canonicalOrder,
    })
  } catch (error) {
    return rejectUnknownRecoverySellOrder({
      context,
      order,
      symbol,
      error,
    })
  }
  if (!attachment?.registry) {
    return rejectUnknownRecoverySellOrder({
      context,
      order,
      symbol,
      error: new RecoverySellCancellationError({
        message: "Canonical Legacy Position Reducer SELL broker identity could not be attached to its original order",
        code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.BROKER_ID_ATTACHMENT_FAILED,
        symbol,
        order,
        stage: "RECOVERY_SELL_UNKNOWN_STATUS",
        operation: "attachCanonicalBrokerOrderId",
      }),
    })
  }
  context.state.registry = attachment.registry
  return undefined
}

function ensureCanonicalRecoverySellRegistry({ context,
  order,
  canonicalOrder,
  symbol } = {}) {
  const { state } = context
  const { registry } = state
  const registeredOrder = registry.getOrder({
    clientOrderId: order.clientOrderId,
  })
  if (!registeredOrder) {
    return rejectUnknownRecoverySellOrder({
      context,
      order,
      symbol,
      error: new RecoverySellCancellationError({
        message: "Unknown Legacy Position Reducer SELL is not registered under its original client order identity",
        code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.UNKNOWN_ORDER_IDENTITY_MISMATCH,
        symbol,
        order,
        stage: "RECOVERY_SELL_UNKNOWN_STATUS",
        operation: "resolveRegisteredOrder",
      }),
    })
  }
  if (!registeredOrder.brokerOrderId && canonicalOrder.brokerOrderId) {
    const attachmentResult = attachCanonicalRecoverySellBrokerIdentity({
      context,
      order,
      canonicalOrder,
      symbol,
      registry,
    })
    if (attachmentResult?.ok === false) {
      return attachmentResult
    }
  }
  return toResult({
    data: {
      registry: state.registry,
    },
  })
}

function resolveAppliedCanonicalRecoverySellOrder({ context,
  order,
  canonicalOrder,
  symbol,
  update }) {
  if (update?.unknown === true) {
    return rejectUnknownRecoverySellOrder({
      context,
      order,
      symbol,
      error: new RecoverySellCancellationError({
        message: "Canonical Legacy Position Reducer SELL is not registered under its original client order identity",
        code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.UNKNOWN_ORDER_IDENTITY_MISMATCH,
        symbol,
        order,
        stage: "RECOVERY_SELL_UNKNOWN_STATUS",
        operation: "resolveRegisteredOrder",
      }),
    })
  }
  if (update.stale !== true) {
    context.state.registry = update.registry
  }
  const resolvedOrder = update.stale === true
    ? context.state.registry.getOrder({
      clientOrderId: order.clientOrderId,
    })
    : canonicalOrder
  if (!resolvedOrder || resolvedOrder.status === "UNKNOWN") {
    return rejectUnknownRecoverySellOrder({
      context,
      order,
      symbol,
      error: new RecoverySellCancellationError({
        message: "Canonical Legacy Position Reducer SELL lookup did not resolve the registered order state",
        code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.CANONICAL_ORDER_UPDATE_FAILED,
        symbol,
        order,
        stage: "RECOVERY_SELL_UNKNOWN_STATUS",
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

function applyCanonicalRecoverySellOrder({ context,
  order,
  canonicalOrder,
  symbol } = {}) {
  const registryResult = ensureCanonicalRecoverySellRegistry({
    context,
    order,
    canonicalOrder,
    symbol,
  })
  if (registryResult?.ok !== true) {
    return registryResult
  }
  const { registry } = registryResult.data
  let update
  try {
    update = registry.applyUpdate({
      order: canonicalOrder,
    })
  } catch (error) {
    return rejectUnknownRecoverySellOrder({
      context,
      order,
      symbol,
      error,
    })
  }
  return resolveAppliedCanonicalRecoverySellOrder({
    context,
    order,
    canonicalOrder,
    symbol,
    update,
  })
}

export async function reconcileUnknownRecoverySellOrder({ context,
  order,
  symbol } = {}) {
  const lookup = await fetchCanonicalRecoverySellOrder({
    context,
    order,
    symbol,
  })
  if (lookup?.ok !== true) {
    return rejectUnknownRecoverySellOrder({
      context,
      order,
      symbol,
      error: lookup?.errors?.[0] ??
        new RecoverySellCancellationError({
        message: "Canonical Recovery SELL lookup did not return an authoritative result",
        code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.CANONICAL_ORDER_UNAVAILABLE,
        symbol,
        order,
        stage: "RECOVERY_SELL_UNKNOWN_STATUS",
        operation: "getCanonicalOrder",
      }),
    })
  }
  const canonicalOrder = lookup.data
  if (!isMatchingCanonicalRecoverySellOrder({
    canonicalOrder,
    order,
  })) {
    return rejectUnknownRecoverySellOrder({
      context,
      order,
      symbol,
      error: lookup.errors?.[0] ??
        new RecoverySellCancellationError({
          message: "Broker did not return the identity-matching canonical Recovery SELL state",
          code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.CANONICAL_ORDER_IDENTITY_MISMATCH,
          symbol,
          order,
          stage: "RECOVERY_SELL_UNKNOWN_STATUS",
          operation: "getCanonicalOrder",
        }),
    })
  }
  return applyCanonicalRecoverySellOrder({
    context,
    order,
    canonicalOrder,
    symbol,
  })
}

export function canReconcileUnknownRecoverySell({
  context,
  order,
  strategyId,
  allowUnknownOrderReconciliation,
} = {}) {
  if (typeof allowUnknownOrderReconciliation === "function") {
    return allowUnknownOrderReconciliation({
      strategyId,
      order,
    }) === true
  }
  if (typeof strategyId !== "string" ||
      typeof context.broker?.getCanonicalOrder !== "function" ||
      typeof context.reconcileOwnedOrderFills !== "function") {
    return false
  }
  const ownership = context.state.registry.getOwnership({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  return typeof ownership?.strategyId === "string" &&
    normalizeStrategyId({ strategyId: ownership.strategyId }) ===
      normalizeStrategyId({ strategyId })
}
