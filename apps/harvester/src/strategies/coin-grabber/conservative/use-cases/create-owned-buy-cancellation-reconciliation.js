import { CanonicalOrder, Fill } from "@coinzilla/entities"
import { addDecimal, compareDecimal, toResult } from "@coinzilla/utils"
import { HARVESTER_EVENT_NAMES } from "../../../../application/events/event-names.js"
import { mapOrderCancellationRequestedData } from "../../../../application/events/lifecycle-event-dtos.js"
import { getConservativeOwnedActiveOrders } from "./create-strategy-safety-pause-workflow.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { createOwnedBuyReconciliationError } from "./owned-buy-cancellation-errors.js"

const RECONCILIATION_REQUIRED_BUY_STATUSES = new Set([
  "UNKNOWN",
  "SUBMISSION_UNKNOWN",
  "PENDING",
  "PENDING_SUBMISSION",
  "CANCEL_PENDING",
  "CANCEL_UNKNOWN",
])

const CANCELLABLE_BUY_STATUSES = new Set([
  "OPEN",
  "NEW",
  "PARTIALLY_FILLED",
  "PARTIAL",
])

import {
  CONSERVATIVE_DURABLE_INTENT_ERROR_CODES,
  ConservativeDurableIntentPublicationError,
  createConservativeDurableIntentPublicationError,
} from "./durable-intent-publication-error.js"

export function matchesOwnedBuyExecutionIdentity({
      fill,
      order,
    }) {
  return fill instanceof Fill &&
    fill.market.id === order.market.id &&
    fill.side === "BUY" &&
    fill.brokerOrderId === order.brokerOrderId &&
    (fill.clientOrderId === undefined || fill.clientOrderId === order.clientOrderId)
}

export function getUnknownOwnedBuyOrders({ state, symbol, strategyId } = {}) {
  return (state.registry.orders ?? []).filter((order) => {
    const ownership = state.registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    return order.side === "BUY" &&
      RECONCILIATION_REQUIRED_BUY_STATUSES.has(order.status) &&
      (strategyId === undefined || ownership?.strategyId === strategyId) &&
      (symbol === undefined || order.market?.symbol === symbol)
  })
}

export function getActiveBuyOrdersToCancel({ state, onlySymbol, strategyId }) {
  const activeOrders = strategyId
    ? state.registry.getActiveOrders().filter((order) => {
      const ownership = state.registry.getOwnership({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      })
      return ownership?.strategyId === strategyId &&
        (onlySymbol === undefined || order.market?.symbol === onlySymbol)
    })
    : getConservativeOwnedActiveOrders({
      state,
      symbol: onlySymbol,
    })
  return activeOrders.filter((order) =>
    order.side === "BUY" &&
    CANCELLABLE_BUY_STATUSES.has(order.status))
}

export function createBuyCancellationFailure({ error, errors, pauseReason, explanation }) {
  const reason = explanation ?? error?.explanation ??
    `REASON: BUY cancellation was blocked because its required pre-broker safety step failed: ${error?.message ?? "failure detail unavailable"}`
  return {
    ...toResult({
      errors: errors ?? [error],
    }),
    ...(pauseReason === undefined ? {} : {
      pauseReason,
      reasonCode: pauseReason,
    }),
    explanation: reason,
  }
}

function createDurableIntentFailure({ intent, order, reason, reasonCode }) {
  const { market: { symbol } } = order
  const underlyingError = intent.errors?.[0]
  const explanation = underlyingError?.explanation ??
    `REASON: The durable cancellation intent for ${symbol} was not acknowledged; broker cancellation was not attempted.`
  const error = underlyingError instanceof ConservativeDurableIntentPublicationError
    ? underlyingError
    : createConservativeDurableIntentPublicationError({
      code: underlyingError
        ? CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.JOURNAL_FLUSH_FAILED
        : CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.JOURNAL_ACKNOWLEDGEMENT_MISSING,
      message: explanation,
      explanation,
      reasonCode,
      context: {
        eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
        symbol,
        side: order.side,
        clientOrderId: order.clientOrderId,
        ...(order.brokerOrderId === undefined ? {} : { brokerOrderId: order.brokerOrderId }),
        strategyId: StrategyId.COIN_GRABBER,
        intentReason: reason,
      },
      ...(underlyingError === undefined ? {} : { cause: underlyingError }),
    })
  return { error,
explanation }
}

export async function prepareOwnedBuyCancellation({ context, order, reason, reasonPrefix, pauseOnFailure }) {
  const { market: { symbol } } = order
  const eligibility = await context.ensureCancellationEligible({
    symbol,
    order,
    reason: `${reasonPrefix}_BUY_CANCELLATION_INELIGIBLE`,
    pauseOnFailure,
  })
  if (!eligibility.ok) {
    const reasonCode = `${reasonPrefix}_BUY_CANCELLATION_INELIGIBLE`
    const explanation = eligibility.errors?.[0]?.explanation ??
      `REASON: BUY cancellation for ${symbol} was blocked because cancellation eligibility was not proven.`
    return {
      ...eligibility,
      pauseReason: reasonCode,
      reasonCode,
      explanation,
    }
  }
  const reasonCode = `${reasonPrefix}_BUY_CANCEL_INTENT_NOT_DURABLE`
  const intent = await context.publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
    reasonCode,
    dataResult: mapOrderCancellationRequestedData({
      order,
      reason,
    }),
  })
  if (intent.ok) {
    return undefined
  }
  const { error, explanation } = createDurableIntentFailure({
    intent,
    order,
    reason,
    reasonCode,
  })
  if (pauseOnFailure) {
    await context.pause({
      symbol,
      reason: reasonCode,
      reasonCode,
      explanation,
      error,
    })
  }
  return createBuyCancellationFailure({
    error,
    errors: [error],
    pauseReason: reasonCode,
    explanation,
  })
}

export async function invokeOwnedBuyCancellation({ context, order, reason, reasonPrefix, pauseOnFailure }) {
  try {
    return await context.cancelOrderWithOperationalState({
      order,
      reason,
    })
  } catch (error) {
    return context.markCancellationUnknown({
      symbol: order.market.symbol,
      order,
      reason: `${reasonPrefix  }_BUY_CANCELLATION_UNCONFIRMED`,
      error,
      pauseOnFailure,
    })
  }
}

function isNotSentCancellationResult(result) {
  return result?.cancellationOutcome === "NOT_SENT" ||
    result?.outcome === "NOT_SENT" ||
    result?.data?.outcome === "NOT_SENT"
}

function matchesOwnedBuyCancellationIdentity({ cancellation, order }) {
  return cancellation.clientOrderId === order.clientOrderId &&
    cancellation.brokerOrderId === order.brokerOrderId &&
    cancellation.market.id === order.market.id &&
    cancellation.side === "BUY"
}

function isTerminalOwnedBuyCancellation(cancellation) {
  return ["CANCELED", "FILLED", "REJECTED", "EXPIRED"].includes(cancellation.status)
}

function createOwnedBuyCancellationFailureError({
  error,
  order,
  reasonCode,
  explanation,
  operation = "validate-broker-cancellation-response",
}) {
  if (error instanceof ConservativeDurableIntentPublicationError) {
    return error
  }
  return createOwnedBuyReconciliationError({
    code: reasonCode.endsWith("_NOT_SENT")
      ? CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_NOT_SENT
      : CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_OUTCOME_UNCONFIRMED,
    operation,
    order,
    reasonCode,
    explanation,
    cause: error,
  })
}

function resolveCancellationFailureDetails({
  error,
  result,
  reasonPrefix,
  reasonSuffix,
  order,
}) {
  const reasonCode = error?.reasonCode ?? result?.reasonCode ??
    `${reasonPrefix}_BUY_CANCELLATION_${reasonSuffix}`
  const explanation = error?.explanation ?? result?.explanation ?? (
    reasonSuffix === "NOT_SENT"
      ? `REASON: The broker confirmed that BUY cancellation for ${order.market.symbol} was not sent; the owned order remains active and requires a safe retry after the blocking condition is resolved.`
      : `REASON: BUY cancellation for ${order.market.symbol} was blocked because ${reasonCode}.`
  )
  return { reasonCode,
explanation }
}

async function markOwnedBuyCancellationFailure({
  context,
  order,
  reasonPrefix,
  reasonSuffix,
  error,
  pauseOnFailure,
  unknown = false,
  result,
}) {
  const { reasonCode, explanation } = resolveCancellationFailureDetails({
    error,
    result,
    reasonPrefix,
    reasonSuffix,
    order,
  })
  const typedError = createOwnedBuyCancellationFailureError({
    error,
    order,
    reasonCode,
    explanation,
  })
  const handler = unknown ? context.markCancellationUnknown : context.markCancellationFailure
  const failure = await handler({
    symbol: order.market.symbol,
    order,
    reason: reasonCode,
    reasonCode,
    explanation,
    error: typedError,
    cancellationResultOk: result?.ok,
    cancellationOutcome: result?.cancellationOutcome ?? result?.outcome ?? result?.data?.outcome,
    pauseOnFailure,
  })
  return {
    ...failure,
    errors: [typedError],
    pauseReason: reasonCode,
    reasonCode,
    explanation,
  }
}

export async function validateOwnedBuyCancellationResponse({ context, order, result, reasonPrefix, pauseOnFailure }) {
  if (!result?.ok || !(result.data instanceof CanonicalOrder)) {
    const error = result?.errors?.[0] ?? createOwnedBuyReconciliationError({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_OUTCOME_UNCONFIRMED,
      operation: "validate-broker-cancellation-response",
      order,
      reasonCode: `${reasonPrefix}_BUY_CANCELLATION_UNCONFIRMED`,
      explanation: `REASON: Broker did not confirm a canonical BUY cancellation during ${reasonPrefix}; the exchange outcome must be reconciled before shutdown can proceed.`,
    })
    const reasonSuffix = isNotSentCancellationResult(result) ? "NOT_SENT" : "UNCONFIRMED"
    return markOwnedBuyCancellationFailure({
      context,
      order,
      reasonPrefix,
      reasonSuffix,
      error,
      pauseOnFailure,
      result,
    })
  }
  const cancellation = result.data
  if (!matchesOwnedBuyCancellationIdentity({
    cancellation,
    order,
  })) {
    return markOwnedBuyCancellationFailure({
      context,
      order,
      reasonPrefix,
      reasonSuffix: "IDENTITY_MISMATCH",
      error: createOwnedBuyReconciliationError({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_OUTCOME_UNCONFIRMED,
        operation: "validate-broker-cancellation-identity",
        order,
        reasonCode: `${reasonPrefix}_BUY_CANCELLATION_IDENTITY_MISMATCH`,
        explanation: `REASON: BUY cancellation response does not match the owned order during ${reasonPrefix}; the broker outcome remains unknown.`,
      }),
      pauseOnFailure,
      unknown: true,
    })
  }
  if (!isTerminalOwnedBuyCancellation(cancellation)) {
    return markOwnedBuyCancellationFailure({
      context,
      order,
      reasonPrefix,
      reasonSuffix: "UNCONFIRMED",
      error: createOwnedBuyReconciliationError({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_OUTCOME_UNCONFIRMED,
        operation: "validate-broker-cancellation-terminal-state",
        order,
        reasonCode: `${reasonPrefix}_BUY_CANCELLATION_UNCONFIRMED`,
        explanation: `REASON: BUY cancellation did not return a terminal order state during ${reasonPrefix}; authoritative broker reconciliation is required.`,
      }),
      pauseOnFailure,
      unknown: true,
    })
  }
  return {
    ok: true,
    data: cancellation,
  }
}
export async function applyOwnedBuyCancellationToRegistry({ context, order, cancellation, reasonPrefix, pauseOnFailure }) {
  let update
  let reconciledOrder
  try {
    const currentOrder = context.state.registry.getOrder({
      clientOrderId: order.clientOrderId,
    })
    if (currentOrder?.status === "FILLED" && cancellation.status === "CANCELED") {
      return {
        ok: true,
        data: {
          reconciledOrder: currentOrder,
        },
      }
    }
    update = context.state.registry.applyUpdate({
      order: cancellation,
    })
    if (!update.unknown) {
      context.state.registry = update.registry
      reconciledOrder = context.state.registry.getOrder({
        clientOrderId: order.clientOrderId,
      })
    }
  } catch (cause) {
    const typedError = createOwnedBuyReconciliationError({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.REGISTRY_RECONCILIATION_FAILED,
      operation: "apply-broker-cancellation-to-order-registry",
      order,
      reasonCode: `${reasonPrefix}_BUY_CANCELLATION_RECONCILIATION_FAILED`,
      explanation: `REASON: The order registry failed while applying or verifying the broker cancellation during ${reasonPrefix}; the cancellation remains unconfirmed.`,
      cause,
      state: context.state,
    })
    return context.markCancellationUnknown({
      symbol: order.market.symbol,
      order,
      reason: typedError.reasonCode,
      reasonCode: typedError.reasonCode,
      explanation: typedError.explanation,
      error: typedError,
      pauseOnFailure,
    })
  }
  if (update.unknown) {
    const error = createOwnedBuyReconciliationError({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.REGISTRY_RECONCILIATION_FAILED,
      operation: "verify-cancellation-order-ownership",
      order,
      reasonCode: `${reasonPrefix}_BUY_CANCELLATION_NOT_REGISTERED`,
      explanation: "REASON: BUY cancellation response is not registered as a Harvester-owned order; no unowned order state may be adopted.",
      state: context.state,
    })
    return context.markCancellationUnknown({
      symbol: order.market.symbol,
      order,
      reason: error.reasonCode,
      reasonCode: error.reasonCode,
      explanation: error.explanation,
      error,
      pauseOnFailure,
    })
  }
  if (update.stale && !["CANCELED", "FILLED", "REJECTED", "EXPIRED"].includes(reconciledOrder?.status)) {
    const error = createOwnedBuyReconciliationError({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.REGISTRY_RECONCILIATION_FAILED,
      operation: "verify-cancellation-registry-transition",
      order,
      reasonCode: `${reasonPrefix}_BUY_CANCELLATION_UNCONFIRMED`,
      explanation: "REASON: BUY cancellation response is stale and the owned order remains open; authoritative reconciliation is required.",
      state: context.state,
    })
    return context.markCancellationUnknown({
      symbol: order.market.symbol,
      order: reconciledOrder,
      reason: error.reasonCode,
      reasonCode: error.reasonCode,
      explanation: error.explanation,
      error,
    })
  }
  return {
    ok: true,
    data: {
      reconciledOrder,
    },
  }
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

export async function reconcileOwnedBuyCancellationFills({
  context,
  order,
  cancellation,
  reasonPrefix,
  pauseOnFailure,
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
        return createBuyCancellationFailure({
          error: pauseError,
          pauseReason: pauseError.reasonCode,
        })
      }
    }
    return createBuyCancellationFailure({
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
        return createBuyCancellationFailure({
          error: pauseError,
          pauseReason: pauseError.reasonCode,
        })
      }
    }
    return createBuyCancellationFailure({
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
function isAlreadyTerminalCancellationRace(status) {
  return ["FILLED", "REJECTED", "EXPIRED", "EXPIRED_IN_MATCH"].includes(status)
}

function createCancellationInterruptedError({ reconciledOrder, reasonPrefix, fills }) {
  const reasonCode = `${reasonPrefix}_BUY_CANCELLATION_INTERRUPTED_BY_${reconciledOrder.status}`
  const explanation = reconciledOrder.status === "FILLED"
    ? `REASON: BUY cancellation for ${reconciledOrder.market.symbol} was superseded by a broker-confirmed fill; ${fills.data?.reconciled ?? 0} fill(s) were reconciled, so the order is not reported as cancelled and shutdown proceeds from the updated inventory.`
    : `REASON: BUY cancellation for ${reconciledOrder.market.symbol} was unnecessary because the broker confirmed terminal state ${reconciledOrder.status}; the order is no longer active and is not reported as cancelled.`
  return createConservativeDurableIntentPublicationError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_INTERRUPTED_BY_ORDER_STATE,
    message: explanation,
    explanation,
    reasonCode,
    context: {
      component: "ConservativeOrderCancellationWorkflow",
      operation: "publish-owned-buy-cancellation-result",
      eventName: HARVESTER_EVENT_NAMES.ORDER_CANCEL_FAILED,
      symbol: reconciledOrder.market.symbol,
      side: reconciledOrder.side,
      clientOrderId: reconciledOrder.clientOrderId,
      ...(reconciledOrder.brokerOrderId === undefined ? {} : { brokerOrderId: reconciledOrder.brokerOrderId }),
      strategyId: StrategyId.COIN_GRABBER,
      orderStatus: reconciledOrder.status,
    },
  })
}

export function publishOwnedBuyCancellationResult({ context, reconciledOrder, fills, reasonPrefix }) {
  if (reconciledOrder.status === "CANCELED") {
    context.publishOrderCancelled({ order: reconciledOrder })
    return toResult({
      data: {
        canceled: 1,
        reconciled: fills.data?.reconciled ?? 0,
      },
    })
  }
  const error = createCancellationInterruptedError({
    reconciledOrder,
    reasonPrefix,
    fills,
  })
  context.publishOrderCancelFailed({
    order: reconciledOrder,
    outcome: `${reconciledOrder.status}_DURING_${reasonPrefix}`,
    error,
  })
  if (isAlreadyTerminalCancellationRace(reconciledOrder.status)) {
    return {
      ...toResult({
        data: {
          canceled: 0,
          reconciled: fills.data?.reconciled ?? 0,
        },
      }),
      reasonCode: error.reasonCode,
      explanation: error.explanation,
      decisionError: error,
    }
  }
  return {
    ...toResult({ errors: [error] }),
    reasonCode: error.reasonCode,
    pauseReason: error.reasonCode,
    explanation: error.explanation,
  }
}
