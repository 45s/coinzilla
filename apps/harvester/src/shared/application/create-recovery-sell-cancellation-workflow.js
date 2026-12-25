/**
 * Shared Recovery SELL cancellation and reconciliation coordinator.
 *
 * This module owns the ordered cancellation-intent, broker-cancel, canonical
 * state, terminal-fill, and reservation-release boundary for an owned Recovery
 * SELL. Strategy-specific UNKNOWN-order resolution and ownership-scope policies
 * are injected by the owning strategy through public composition.
 */

import { CanonicalOrder } from "@coinzilla/entities"
import {
  RECOVERY_SELL_CANCELLATION_ERROR_CODES,
  RecoverySellCancellationError,
} from "../domain/orders/recovery-sell-cancellation-error.js"
import { compareDecimal, toResult } from "@coinzilla/utils"
import { normalizeStrategyId } from "../domain/strategy-ids.js"
import { failureResult, withFailure } from "../../use-cases/recovery-failure.js"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import {
  mapOrderCancellationRequestedData,
  mapRecoveryCycleCompletedData,
} from "../../application/events/lifecycle-event-dtos.js"
import { publishLifecycleEvent } from "../../application/events/publish-lifecycle-event.js"

function recoverySellFailure({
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

async function prepareRecoverySellCancellation({ context, order, symbol }) {
  const eligibility = await context.ensureCancellationEligible({
    symbol,
    order,
    reason: "RECOVERY_SELL_CANCELLATION_INELIGIBLE",
  })
  if (!eligibility.ok) {
    return withFailure(eligibility, {
      category: "ORDER_TRANSITION",
      stage: "RECOVERY_SELL_CANCELLATION",
      retryable: true,
    })
  }
  const intent = await context.publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
    dataResult: mapOrderCancellationRequestedData({
      order,
      reason: "BUY_FILLED_RECALCULATE_RECOVERY_SELL",
    }),
  })
  if (intent.ok) {
    return undefined
  }
  const error = intent.errors?.[0] ?? new RecoverySellCancellationError({
    message: "Recovery SELL cancellation intent was not durably journaled",
    code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.INTENT_NOT_DURABLE,
    symbol,
    order,
    stage: "RECOVERY_SELL_CANCEL_INTENT",
    operation: "publishDurableIntent",
  })
  await context.pause({
    symbol,
    reason: "RECOVERY_SELL_CANCEL_INTENT_NOT_DURABLE",
    error,
  })
  return recoverySellFailure({
    error,
    errors: intent.errors ?? [error],
    category: "DURABILITY",
    stage: "RECOVERY_SELL_CANCEL_INTENT",
  })
}

async function executeRecoverySellCancellation({ context, order, symbol }) {
  let result
  try {
    result = await context.cancelOrderWithOperationalState({
      order,
      reason: "BUY_FILLED_RECALCULATE_RECOVERY_SELL",
    })
  } catch (error) {
    const failed = await context.markCancellationUnknown({
      symbol,
      order,
      reason: "RECOVERY_SELL_CANCELLATION_UNCONFIRMED",
      error,
    })
    return withFailure(failed, {
      category: "ORDER_TRANSITION",
      stage: "RECOVERY_SELL_CANCELLATION",
      retryable: true,
    })
  }
  if (!result?.ok || !(result.data instanceof CanonicalOrder)) {
    const errors = result?.errors ?? [new RecoverySellCancellationError({
      message: "Broker did not confirm a canonical canceled order",
      code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.BROKER_CANCEL_NOT_CANONICAL,
      symbol,
      order,
      stage: "RECOVERY_SELL_CANCEL_CONFIRMATION",
      operation: "cancelOrder",
    })]
    const failed = await context.markCancellationFailure({
      symbol,
      order,
      reason: "RECOVERY_SELL_CANCELLATION_UNCONFIRMED",
      error: errors[0],
      cancellationResultOk: result?.ok,
      cancellationOutcome: result?.cancellationOutcome,
    })
    return withFailure(failed, {
      category: "ORDER_TRANSITION",
      stage: "RECOVERY_SELL_CANCELLATION",
      retryable: true,
    })
  }
  return {
    ok: true,
    data: result.data,
  }
}

async function requestRecoverySellCancellation({ context, order, symbol }) {
  const preparation = await prepareRecoverySellCancellation({
    context,
    order,
    symbol,
  })
  if (preparation) {
    return preparation
  }
  return executeRecoverySellCancellation({
    context,
    order,
    symbol,
  })
}

function getRecoveryCycleCompletionFailure({ completion, symbol, order }) {
  if (!completion?.ok) {
    return {
      reason: completion?.data?.reason ?? "RECOVERY_CYCLE_COMPLETION_FAILED",
      errors: completion?.errors ?? [new RecoverySellCancellationError({
        message: "Recovery cycle completion evaluation failed",
        code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.CYCLE_COMPLETION_EVALUATION_FAILED,
        symbol,
        order,
        stage: "RECOVERY_SELL_CYCLE_COMPLETION",
        operation: "completeRecoveryCycle",
      })],
    }
  }
  const allowedContinuationReasons = [
    "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH",
    "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY",
  ]
  if (completion.data?.eligible || allowedContinuationReasons.includes(completion.data?.reason)) {
    return undefined
  }
  return {
    reason: completion.data?.reason ?? "RECOVERY_CYCLE_COMPLETION_BLOCKED",
    error: new RecoverySellCancellationError({
      message: "Recovery cycle completion was not eligible after terminal FILLED reconciliation",
      code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.CYCLE_COMPLETION_BLOCKED,
      symbol,
      order,
      stage: "RECOVERY_SELL_CYCLE_COMPLETION",
      operation: "completeRecoveryCycle",
    }),
  }
}

async function completeFilledRecoverySellCycle({ context, order, symbol }) {
  const completion = await context.completeRecoveryCycle({
    marketId: order.market.id,
    keepQuantity: String(context.pairs[symbol].keepQuantity),
    minProfit: String(context.pairs[symbol].minProfit),
    sellOrder: order,
  })
  if (completion?.ok && !completion.data?.eligible) {
    context.publishRecoveryCycleNotCompleted({
      order,
      completion,
    })
  }
  const failure = getRecoveryCycleCompletionFailure({
    completion,
    symbol,
    order,
  })
  if (failure) {
    await context.pause({
      symbol,
      reason: failure.reason,
      error: failure.errors?.[0] ?? failure.error,
    })
    return failure.errors
      ? toResult({ errors: failure.errors })
      : toResult({ error: failure.error })
  }
  return {
    ok: true,
    data: completion.data,
  }
}


function publishCompletedRecoverySellCycle({ context, order, symbol, completion }) {
  if (!completion.eligible) {
    return
  }
  publishLifecycleEvent({
    eventPublisher: context.eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_COMPLETED,
    dataResult: mapRecoveryCycleCompletedData({
      symbol,
      marketId: order.market.id,
      freeQuantity: completion.freeQuantity,
      keepQuantity: String(context.pairs[symbol].keepQuantity),
      minProfit: String(context.pairs[symbol].minProfit),
      realizedNetProfit: completion.realizedNetProfit,
      ...(completion.dust === undefined ? {} : { dust: completion.dust }),
    }),
  })
  context.state.completedRecoverySellSymbols.delete(symbol)
  context.state.completedRecoverySellOrdersBySymbol.delete(symbol)
  context.state.trailingBuy.set(symbol, true)
}

async function finishFilledRecoverySell({ context, order, symbol }) {
  // CanonicalOrder rejects FILLED orders unless executed quantity equals original quantity.
  try {
    context.assertReconciledSellExecution({
      order,
    })
  } catch (error) {
    await context.pause({
      symbol,
      reason: "RECOVERY_SELL_FILL_RECONCILIATION_FAILED",
      error,
    })
    return toResult({
      error,
    })
  }
  const result = await completeFilledRecoverySellCycle({
    context,
    order,
    symbol,
  })
  if (!result.ok) {
    return result
  }
  publishCompletedRecoverySellCycle({
    context,
    order,
    symbol,
    completion: result.data,
  })
  context.state.replacementIntents.delete(symbol)
  context.state.sellExecutionTotals.delete(order.brokerOrderId)
  return toResult({
    data: {
      completed: result.data.eligible === true,
    },
  })
}

function publishRecoverySellCancellationOutcome({ context, canceledOrder, symbol }) {
  if (canceledOrder.status === "CANCELED") {
    context.publishOrderCancelled({
      order: canceledOrder,
    })
    return
  }
  context.publishOrderCancelFailed({
    order: canceledOrder,
    outcome: canceledOrder.status === "FILLED" ? "ALREADY_FILLED" : "TERMINAL_STATE_CHANGED",
    error: new RecoverySellCancellationError({
      message: `Recovery SELL reached terminal status ${canceledOrder.status} while cancellation was in flight`,
      code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.TERMINAL_STATE_CHANGED,
      symbol,
      order: canceledOrder,
      stage: "RECOVERY_SELL_CANCEL_RACE",
      operation: "cancelOrder",
    }),
  })
}

async function rejectStaleRecoverySellCancellation({ context, order, symbol, error } = {}) {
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

function validateStaleRecoverySellCanonicalLookup({ context, order, symbol, lookup }) {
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

function resolveStaleRecoverySellCancellationLookup({ context, order, symbol, lookup }) {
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

async function reconcileStaleRecoverySellCancellation({ context, order, symbol } = {}) {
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

async function resolveRecoverySellCancellationOrder({ context, order, canceledOrder, symbol }) {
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

async function rejectUnconfirmedRecoverySellCancellation({ context, order, symbol }) {
  const error = new RecoverySellCancellationError({
    message: "Recovery SELL did not reach an authoritative terminal state",
    code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.CANCELLATION_UNCONFIRMED,
    symbol,
    order,
    stage: "RECOVERY_SELL_CANCEL_CONFIRMATION",
    operation: "getCanonicalOrder",
  })
  context.publishOrderCancelFailed({
    order,
    outcome: "CANCELLATION_UNCONFIRMED",
    error,
  })
  await context.pause({
    symbol,
    reason: "RECOVERY_SELL_CANCELLATION_UNCONFIRMED",
    error,
  })
  return recoverySellFailure({
    error: new RecoverySellCancellationError({
      message: "Recovery SELL cancellation did not reach a terminal state",
      code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.CANCELLATION_UNCONFIRMED,
      symbol,
      order,
      stage: "RECOVERY_SELL_CANCEL_CONFIRMATION",
      operation: "cancelAndReconcile",
    }),
  })
}

async function rejectRecoverySellQuantityMismatch({ context, symbol }) {
  const error = new RecoverySellCancellationError({
    message: "Non-FILLED terminal recovery SELL reports its full original quantity as executed",
    code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.TERMINAL_QUANTITY_MISMATCH,
    symbol,
    stage: "RECOVERY_SELL_TERMINAL_QUANTITY",
    operation: "reconcileTerminalOrderFills",
  })
  await context.pause({
    symbol,
    reason: "RECOVERY_SELL_TERMINAL_STATUS_QUANTITY_MISMATCH",
  })
  return toResult({ error })
}

function hasFullRecoverySellExecution({ order }) {
  return compareDecimal({
    left: order.executedQuantity.amount,
    right: order.originalQuantity.amount,
  }) === 0
}

function ensureRecoverySellCancellationMarkers(state) {
  state.reconciledTerminalOrderClientIds ??= new Set()
  state.completedOrderTransitions ??= new Set()
}

async function completeFilledOwnedSellCancellation({
  context,
  order,
  symbol,
  strategyId,
  shouldCompleteFilledRecoverySell,
  ensureStrategyRecoverySellState,
} = {}) {
  ensureRecoverySellCancellationMarkers(context.state)
  context.state.completedOrderTransitions.add(order.clientOrderId)
  if (shouldCompleteFilledRecoverySell?.({ strategyId }) !== true) {
    return toResult({
      data: {
        filled: true,
        canceled: false,
        terminalReconciled: true,
      },
    })
  }
  ensureStrategyRecoverySellState?.({
    state: context.state,
    order,
    symbol,
  })
  context.state.completedRecoverySellSymbols.add(symbol)
  context.state.completedRecoverySellOrdersBySymbol.set(symbol, order)
  return finishFilledRecoverySell({
    context,
    order,
    symbol,
  })
}

async function applyRecoverySellCancellation({ context, order, canceledOrder, symbol, strategyId, shouldCompleteFilledRecoverySell, ensureStrategyRecoverySellState }) {
  const resolution = await resolveRecoverySellCancellationOrder({
    context,
    order,
    canceledOrder,
    symbol,
  })
  if (!resolution?.ok) {
    return resolution
  }
  const effectiveCanceledOrder = resolution.data.canceledOrder
  const terminalStatuses = new Set(["CANCELED", "FILLED", "EXPIRED", "REJECTED"])
  if (!terminalStatuses.has(effectiveCanceledOrder.status)) {
    return rejectUnconfirmedRecoverySellCancellation({
      context,
      order: effectiveCanceledOrder,
      symbol,
    })
  }
  publishRecoverySellCancellationOutcome({
    context,
    canceledOrder: effectiveCanceledOrder,
    symbol,
  })
  const terminalReconciliation = await context.reconcileTerminalOrderFills({
    order: effectiveCanceledOrder,
  })
  if (!terminalReconciliation?.ok) {
    return terminalReconciliation
  }
  ensureRecoverySellCancellationMarkers(context.state)
  context.state.reconciledTerminalOrderClientIds.add(effectiveCanceledOrder.clientOrderId)
  if (effectiveCanceledOrder.status === "FILLED") {
    return completeFilledOwnedSellCancellation({
      context,
      order: effectiveCanceledOrder,
      symbol,
      strategyId,
      shouldCompleteFilledRecoverySell,
      ensureStrategyRecoverySellState,
    })
  }
  if (hasFullRecoverySellExecution({ order: effectiveCanceledOrder })) {
    return rejectRecoverySellQuantityMismatch({
      context,
      symbol,
    })
  }
  return toResult({
    data: {
      canceled: true,
    },
  })
}


async function rejectUnknownRecoverySellOrder({ context, order, symbol, error } = {}) {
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

async function fetchCanonicalRecoverySellOrder({ context, order, symbol } = {}) {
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

function isMatchingCanonicalRecoverySellOrder({ canonicalOrder, order } = {}) {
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

function attachCanonicalRecoverySellBrokerIdentity({ context, order, canonicalOrder, symbol, registry }) {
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

function ensureCanonicalRecoverySellRegistry({ context, order, canonicalOrder, symbol } = {}) {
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

function resolveAppliedCanonicalRecoverySellOrder({ context, order, canonicalOrder, symbol, update }) {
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

function applyCanonicalRecoverySellOrder({ context, order, canonicalOrder, symbol } = {}) {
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

async function reconcileUnknownRecoverySellOrder({ context, order, symbol } = {}) {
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

function canReconcileUnknownRecoverySell({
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

async function resolveRecoverySellOrderBeforeCancellation({
  context,
  order,
  symbol,
  strategyId,
  allowUnknownOrderReconciliation,
} = {}) {
  if (order.status !== "UNKNOWN") {
    return toResult({ data: { order } })
  }
  if (canReconcileUnknownRecoverySell({
    context,
    order,
    strategyId,
    allowUnknownOrderReconciliation,
  })) {
    return reconcileUnknownRecoverySellOrder({
      context,
      order,
      symbol,
    })
  }
  return rejectUnknownRecoverySellOrder({
    context,
    order,
    symbol,
    error: new RecoverySellCancellationError({
      message: "UNKNOWN Recovery SELL requires an injected strategy-owned canonical reconciliation capability",
      code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.UNKNOWN_ORDER_LOOKUP_UNAVAILABLE,
      symbol,
      order,
      stage: "RECOVERY_SELL_UNKNOWN_RECONCILIATION",
      operation: "resolveRecoverySellOrderBeforeCancellation",
    }),
  })
}

async function cancelOpenRecoverySellOrder({ context, order, symbol, strategyId, shouldCompleteFilledRecoverySell, ensureStrategyRecoverySellState }) {
  const result = await requestRecoverySellCancellation({
    context,
    order,
    symbol,
  })
  if (result?.ok !== true) {
    return result
  }
  return applyRecoverySellCancellation({
    context,
    order,
    canceledOrder: result.data,
    symbol,
    strategyId,
    shouldCompleteFilledRecoverySell,
    ensureStrategyRecoverySellState,
  })
}

async function processResolvedRecoverySellCancellation({
  context,
  currentOrder,
  symbol,
  strategyId,
  shouldCompleteFilledRecoverySell,
  ensureStrategyRecoverySellState,
}) {
  if (currentOrder.status === "PENDING") {
    if (shouldCompleteFilledRecoverySell?.({ strategyId }) === true) {
      ensureStrategyRecoverySellState?.({
        state: context.state,
        symbol,
      })
      context.state.replacementIntents.add(symbol)
    }
    return toResult({
      data: {
        deferred: true,
        reason: "RECOVERY_SELL_PENDING_ACKNOWLEDGEMENT",
      },
    })
  }
  if (["CANCELED", "FILLED", "EXPIRED", "REJECTED"].includes(currentOrder.status)) {
    return applyRecoverySellCancellation({
      context,
      order: currentOrder,
      canceledOrder: currentOrder,
      symbol,
      strategyId,
      shouldCompleteFilledRecoverySell,
      ensureStrategyRecoverySellState,
    })
  }
  if (!["OPEN", "PARTIALLY_FILLED"].includes(currentOrder.status)) {
    return rejectUnknownRecoverySellOrder({
      context,
      order: currentOrder,
      symbol,
      error: new RecoverySellCancellationError({
        message: "Recovery SELL has no authoritative cancellable broker state",
        code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.CANONICAL_ORDER_UNAVAILABLE,
        symbol,
        order: currentOrder,
        stage: "RECOVERY_SELL_CANCEL_STATE",
        operation: "cancelOrder",
      }),
    })
  }
  return cancelOpenRecoverySellOrder({
    context,
    order: currentOrder,
    symbol,
    strategyId,
    shouldCompleteFilledRecoverySell,
    ensureStrategyRecoverySellState,
  })
}

async function processRecoverySellCancellation({
  context,
  order,
  symbol,
  strategyId,
  allowUnknownOrderReconciliation,
  shouldCompleteFilledRecoverySell,
  ensureStrategyRecoverySellState,
}) {
  const resolution = await resolveRecoverySellOrderBeforeCancellation({
    context,
    order,
    symbol,
    strategyId,
    allowUnknownOrderReconciliation,
  })
  if (resolution?.ok !== true) {
    return resolution
  }
  return processResolvedRecoverySellCancellation({
    context,
    currentOrder: resolution.data.order,
    symbol,
    strategyId,
    shouldCompleteFilledRecoverySell,
    ensureStrategyRecoverySellState,
  })
}

function resolveReconciledActiveRecoverySellFills({ context, order, symbol, strategyId, reconciledOrder }) {
  if (!reconciledOrder) {
    return rejectUnknownRecoverySellOrder({
      context,
      order,
      symbol,
      error: new RecoverySellCancellationError({
        message: "Active Recovery SELL fill reconciliation returned no canonical order",
        code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.ACTIVE_FILL_RECONCILIATION_ORDER_MISSING,
        symbol,
        order,
        stage: "RECOVERY_SELL_ACTIVE_FILL_RECONCILIATION",
        operation: "reconcileOwnedOrderFills",
      }),
    })
  }
  if (["FILLED", "CANCELED", "EXPIRED", "REJECTED"].includes(reconciledOrder.status)) {
    return applyRecoverySellCancellation({
      context,
      order: reconciledOrder,
      canceledOrder: reconciledOrder,
      symbol,
      strategyId,
    })
  }
  if (["OPEN", "PARTIALLY_FILLED"].includes(reconciledOrder.status)) {
    return toResult({
      data: {
        order: reconciledOrder,
        fillsReconciled: true,
      },
    })
  }
  return rejectUnknownRecoverySellOrder({
    context,
    order: reconciledOrder,
    symbol,
    error: new RecoverySellCancellationError({
      message: "Canonical Recovery SELL fill reconciliation did not resolve to an active or terminal order",
      code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.ACTIVE_FILL_RECONCILIATION_STATE_UNRESOLVED,
      symbol,
      order: reconciledOrder,
      stage: "RECOVERY_SELL_ACTIVE_FILL_RECONCILIATION",
      operation: "reconcileOwnedOrderFills",
    }),
  })
}

async function reconcileActiveRecoverySellFills({ context, order, symbol, strategyId }) {
  if (typeof context.reconcileOwnedOrderFills !== "function") {
    return rejectUnknownRecoverySellOrder({
      context,
      order,
      symbol,
      error: new RecoverySellCancellationError({
        message: "Active Recovery SELL reconciliation requires canonical history and fill reconciliation",
        code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.ACTIVE_FILL_RECONCILIATION_UNAVAILABLE,
        symbol,
        order,
        stage: "RECOVERY_SELL_ACTIVE_FILL_RECONCILIATION",
        operation: "reconcileOwnedOrderFills",
      }),
    })
  }
  const result = await context.reconcileOwnedOrderFills({ order })
  if (result?.ok !== true) {
    return result
  }
  return resolveReconciledActiveRecoverySellFills({
    context,
    order,
    symbol,
    strategyId,
    reconciledOrder: result.data?.order,
  })
}

async function processRecoverySellReconciliation({ context, order, symbol, strategyId, allowUnknownOrderReconciliation }) {
  const resolution = await resolveRecoverySellOrderBeforeCancellation({
    context,
    order,
    symbol,
    strategyId,
    allowUnknownOrderReconciliation,
  })
  if (resolution?.ok !== true) {
    return resolution
  }
  const { order: currentOrder } = resolution.data
  if (currentOrder.status === "PENDING") {
    return toResult({
      data: {
        order: currentOrder,
        deferred: true,
      },
    })
  }
  if (["CANCELED", "FILLED", "EXPIRED", "REJECTED"].includes(currentOrder.status)) {
    const terminalResult = await applyRecoverySellCancellation({
      context,
      order: currentOrder,
      canceledOrder: currentOrder,
      symbol,
      strategyId,
    })
    if (terminalResult?.ok !== true) {
      return terminalResult
    }
    return toResult({
      data: {
        order: currentOrder,
        terminalReconciled: true,
      },
    })
  }
  if (!["OPEN", "PARTIALLY_FILLED"].includes(currentOrder.status)) {
    return rejectUnknownRecoverySellOrder({
      context,
      order: currentOrder,
      symbol,
      error: new RecoverySellCancellationError({
      message: "Canonical Recovery SELL did not resolve to an active or reconciled terminal state",
      code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.UNKNOWN_ORDER_STATUS,
      symbol,
      order: currentOrder,
      stage: "RECOVERY_SELL_UNKNOWN_STATUS",
      operation: "resolveRecoverySellOrderBeforeCancellation",
    }),
    })
  }
  return reconcileActiveRecoverySellFills({
    context,
    order: currentOrder,
    symbol,
    strategyId,
  })
}

async function reconcileRecoverySellsWithoutCancellation({
  context,
  activeSells,
  symbol,
  strategyId,
  allowUnknownOrderReconciliation,
}) {
  const reconciledOrders = []
  for (const order of activeSells) {
    context.logger?.info?.({
      message: "Harvester Recovery SELL reconciliation requested",
      reason: "UNKNOWN_SELL_CANONICAL_RECONCILIATION",
      symbol,
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    const result = await processRecoverySellReconciliation({
      context,
      order,
      symbol,
      strategyId,
      allowUnknownOrderReconciliation,
    })
    if (result?.ok !== true) {
      return result
    }
    if (result.data?.deferred === true) {
      return toResult({
        data: {
          deferred: true,
          reconciledOrders,
        },
      })
    }
    reconciledOrders.push(result.data.order)
  }
  return toResult({
    data: {
      reconciledOrders,
    },
  })
}


function isRecoverySellCancellationTarget({
  context,
  order,
  strategyId,
  positionId,
  cycleId,
}) {
  if (order.side !== "SELL") {
    return false
  }
  if (strategyId === undefined) {
    return true
  }
  const ownership = context.state.registry.getOwnership({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  const sameStrategy = typeof ownership?.strategyId === "string" &&
    normalizeStrategyId({ strategyId: ownership.strategyId }) ===
      normalizeStrategyId({ strategyId })
  return sameStrategy &&
    ownership.positionId === positionId &&
    ownership.cycleId === cycleId
}

async function cancelActiveRecoverySells({
  context,
  activeSells,
  symbol,
  strategyId,
  allowUnknownOrderReconciliation,
  shouldCompleteFilledRecoverySell,
  ensureStrategyRecoverySellState,
} = {}) {
  for (const order of activeSells) {
    context.logger?.info?.({
      message: "Harvester Recovery SELL cancellation requested",
      reason: "BUY_FILLED_RECALCULATE_RECOVERY_SELL",
      symbol,
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    const result = await processRecoverySellCancellation({
      context,
      order,
      symbol,
      strategyId,
      allowUnknownOrderReconciliation,
      shouldCompleteFilledRecoverySell,
      ensureStrategyRecoverySellState,
    })
    if (!result?.ok || result.data?.deferred === true) {
      return result
    }
  }
  return toResult({
    data: {
      canceled: activeSells.length,
    },
  })
}

async function cancelRecoverySells({
  context,
  symbol,
  marketId,
  strategyId,
  positionId,
  cycleId,
  getOwnedActiveOrders,
  reconcileOnly = false,
  allowUnknownOrderReconciliation,
  validateCancellationScope,
  shouldCompleteFilledRecoverySell,
  ensureStrategyRecoverySellState,
}) {
  if (typeof validateCancellationScope === "function") {
    const scopeFailure = await validateCancellationScope({
      context,
      symbol,
      strategyId,
      positionId,
      cycleId,
    })
    if (scopeFailure !== undefined && scopeFailure !== null) {
      return scopeFailure
    }
  }
  const activeSells = getOwnedActiveOrders({
    state: context.state,
    marketId,
    strategyId,
  }).filter((order) => isRecoverySellCancellationTarget({
    context,
    order,
    strategyId,
    positionId,
    cycleId,
  }))
  if (reconcileOnly === true) {
    return reconcileRecoverySellsWithoutCancellation({
      context,
      activeSells,
      symbol,
      strategyId,
      allowUnknownOrderReconciliation,
    })
  }
  return cancelActiveRecoverySells({
    context,
    activeSells,
    symbol,
    strategyId,
    allowUnknownOrderReconciliation,
    shouldCompleteFilledRecoverySell,
    ensureStrategyRecoverySellState,
  })
}


/**
 * Create the shared Recovery SELL cancellation and reconciliation operations.
 *
 * @param {object} options
 * @param {Function} [options.getOwnedActiveOrders] - Scoped owned-order query.
 * @param {Function} [options.allowUnknownOrderReconciliation] - Strategy-owned UNKNOWN-order resolver.
 * @param {Function} [options.validateCancellationScope] - Strategy-owned cancellation ownership policy.
 * @param {Function} [options.shouldCompleteFilledRecoverySell] - Owning-strategy policy for completing its Recovery SELL cycle.
 * @param {Function} [options.ensureStrategyRecoverySellState] - Owning-strategy state initialization capability.
 * @returns {object} Cancellation, canonical-state reconciliation, and terminal-cycle operations.
 */
export function createRecoverySellCancellationWorkflow({
  getOwnedActiveOrders,
  allowUnknownOrderReconciliation,
  validateCancellationScope,
  shouldCompleteFilledRecoverySell,
  ensureStrategyRecoverySellState,
} = {}) {
  if (typeof getOwnedActiveOrders !== "function") {
    throw new TypeError("Recovery SELL cancellation workflow requires an owned-order query")
  }
  return (input = {}) => cancelRecoverySells({
    ...input,
    getOwnedActiveOrders,
    allowUnknownOrderReconciliation,
    validateCancellationScope,
    shouldCompleteFilledRecoverySell,
    ensureStrategyRecoverySellState,
  })
}
