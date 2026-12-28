import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import {
  CONSERVATIVE_DURABLE_INTENT_ERROR_CODES,
  ConservativeDurableIntentPublicationError,
} from "./durable-intent-publication-error.js"
import { createCancellationBoundaryError } from "./owned-buy-cancellation-errors.js"
import { reportCancellationBoundaryFailure } from "./create-owned-buy-cancellation-durability.js"
import { getBuyCancellationReasonPrefix } from "./owned-buy-cancellation-reason.js"
import {
  getUnknownOwnedBuyOrders,
  getActiveBuyOrdersToCancel,
  prepareOwnedBuyCancellation,
  invokeOwnedBuyCancellation,
  validateOwnedBuyCancellationResponse,
  applyOwnedBuyCancellationToRegistry,
  reconcileOwnedBuyCancellationFills,
  publishOwnedBuyCancellationResult,
} from "./create-owned-buy-cancellation-reconciliation.js"

export { createConservativeOrderCancellationCommand } from "./create-owned-buy-cancellation-durability.js"
export { matchesOwnedBuyExecutionIdentity } from "./create-owned-buy-cancellation-reconciliation.js"

async function prepareSingleOwnedBuyCancellation({ context, order, reason, reasonPrefix }) {
  const prepared = await prepareOwnedBuyCancellation({
    context,
    order,
    reason,
    reasonPrefix,
    pauseOnFailure: false,
  })
  if (!prepared) {
    return undefined
  }
  const pauseReason = prepared.pauseReason ?? `${reasonPrefix}_BUY_CANCELLATION_INELIGIBLE`
  return {
    ...prepared,
    pauseReason,
    reasonCode: prepared.reasonCode ?? pauseReason,
    explanation: prepared.explanation ?? prepared.errors?.[0]?.explanation ??
      `REASON: BUY cancellation for ${order.market.symbol} was blocked before broker I/O.`,
  }
}

async function executeSingleOwnedBuyCancellation({ context, order, reason, reasonPrefix }) {
  const result = await invokeOwnedBuyCancellation({
    context,
    order,
    reason,
    reasonPrefix,
    pauseOnFailure: false,
  })
  const validated = await validateOwnedBuyCancellationResponse({
    context,
    order,
    result,
    reasonPrefix,
    pauseOnFailure: false,
  })
  if (!validated?.ok) {
    return {
      ...validated,
      pauseReason: validated.pauseReason ?? `${reasonPrefix}_BUY_CANCELLATION_UNCONFIRMED`,
    }
  }
  return validated
}

async function reconcileSingleOwnedBuyCancellation({ context, order, cancellation, reasonPrefix }) {
  const fills = await reconcileOwnedBuyCancellationFills({
    context,
    order,
    cancellation,
    reasonPrefix,
    pauseOnFailure: false,
  })
  const registryResult = await applyOwnedBuyCancellationToRegistry({
    context,
    order,
    cancellation,
    reasonPrefix,
    pauseOnFailure: false,
  })
  if (!registryResult?.ok) {
    const registryError = registryResult.errors?.[0] ?? registryResult.error
    return {
      ...registryResult,
      pauseReason: registryResult.pauseReason ??
        registryResult.reasonCode ??
        registryError?.reasonCode ??
        `${reasonPrefix}_BUY_CANCELLATION_RECONCILIATION_FAILED`,
      reasonCode: registryResult.reasonCode ?? registryError?.reasonCode,
      explanation: registryResult.explanation ?? registryError?.explanation,
    }
  }
  const { reconciledOrder } = registryResult.data
  if (!fills.ok) {
    return fills
  }
  return publishOwnedBuyCancellationResult({
    context,
    reconciledOrder,
    fills,
    reasonPrefix,
  })
}

function getCancellationWorkflowFailureReasonSuffix(phase) {
  if (phase === "PREPARE") {
    return "BUY_CANCELLATION_PREPARATION_FAILED"
  }
  if (phase === "BROKER_CANCELLATION") {
    return "BUY_CANCELLATION_OUTCOME_UNCONFIRMED"
  }
  return "BUY_CANCELLATION_RECONCILIATION_FAILED"
}

async function cancelSingleOwnedBuyOrder({ context, order, reason, reasonPrefix }) {
  let phase = "PREPARE"
  try {
    const prepared = await prepareSingleOwnedBuyCancellation({
      context,
      order,
      reason,
      reasonPrefix,
    })
    if (prepared) {
      return prepared
    }
    phase = "BROKER_CANCELLATION"
    const validated = await executeSingleOwnedBuyCancellation({
      context,
      order,
      reason,
      reasonPrefix,
    })
    if (!validated.ok) {
      return validated
    }
    phase = "RECONCILIATION"
    return await reconcileSingleOwnedBuyCancellation({
      context,
      order,
      cancellation: validated.data,
      reasonPrefix,
    })
  } catch (cause) {
    const error = cause instanceof ConservativeDurableIntentPublicationError
      ? cause
      : createCancellationBoundaryError({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.CANCELLATION_WORKFLOW_FAILED,
        operation: "execute-owned-buy-cancellation-workflow",
        order,
        reason,
        reasonSuffix: getCancellationWorkflowFailureReasonSuffix(phase),
        cause,
        state: context.state,
        explanation: `REASON: Owned BUY cancellation workflow failed during ${phase.toLowerCase()} for ${order.market.symbol}; shutdown must retain the order as unresolved until authoritative reconciliation succeeds.`,
      })
    reportCancellationBoundaryFailure({
      logger: context.logger,
      error,
    })
    return {
      ok: false,
      errors: [error],
      reasonCode: error.reasonCode,
      pauseReason: error.reasonCode,
      explanation: error.explanation,
    }
  }
}

function recordOwnedBuyCancellationFailure({
  errors,
  failureBySymbol,
  order,
  result,
  fallbackReason,
  reason,
}) {
  const suppliedErrors = Array.isArray(result?.errors)
    ? result.errors.filter((error) => error instanceof Error)
    : []
  const orderErrors = suppliedErrors.length > 0
    ? suppliedErrors
    : [createCancellationBoundaryError({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_OUTCOME_UNCONFIRMED,
      operation: "record-owned-buy-cancellation-failure",
      order,
      reason,
      reasonSuffix: "BUY_CANCELLATION_UNCONFIRMED",
      explanation: `REASON: Owned BUY cancellation for ${order.market.symbol} failed without a structured error result; authoritative reconciliation is required.`,
    })]
  const [error] = orderErrors
  const reasonCode = result?.reasonCode ?? result?.pauseReason ?? error.reasonCode ?? fallbackReason
  const explanation = result?.explanation ?? error.explanation ??
    `REASON: Owned BUY cancellation for ${order.market.symbol} was blocked: ${error.message}`
  errors.push(...orderErrors)
  if (!failureBySymbol.has(order.market.symbol)) {
    failureBySymbol.set(order.market.symbol, {
      symbol: order.market.symbol,
      clientOrderId: order.clientOrderId,
      ...(order.brokerOrderId === undefined ? {} : { brokerOrderId: order.brokerOrderId }),
      reason: reasonCode,
      reasonCode,
      explanation,
      error,
    })
  }
}

function resolveCancelledOrderFromRegistry({ context, order, reason } = {}) {
  try {
    const reconciledOrder = context.state.registry.getOrder({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    const identityMatches = reconciledOrder?.clientOrderId === order.clientOrderId
      && reconciledOrder?.brokerOrderId === order.brokerOrderId
      && reconciledOrder?.market?.id === order.market.id
      && reconciledOrder?.side === order.side
    const terminal = ["CANCELED", "FILLED", "REJECTED", "EXPIRED"].includes(reconciledOrder?.status)
    if (identityMatches && terminal) {
      return {
        ok: true,
        data: reconciledOrder,
      }
    }
    return {
      ok: false,
      error: createCancellationBoundaryError({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.REGISTRY_RECONCILIATION_FAILED,
        operation: "verify-cancelled-order-registry-state",
        order,
        reason,
        reasonSuffix: "BUY_CANCELLATION_REGISTRY_RECONCILIATION_FAILED",
        state: context.state,
        explanation: `REASON: The order registry did not confirm the same owned BUY order in a terminal state after cancellation for ${order.market.symbol}; authoritative reconciliation is required.`,
      }),
    }
  } catch (cause) {
    return {
      ok: false,
      error: createCancellationBoundaryError({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.REGISTRY_RECONCILIATION_FAILED,
        operation: "read-cancelled-order-from-registry",
        order,
        reason,
        reasonSuffix: "BUY_CANCELLATION_REGISTRY_RECONCILIATION_FAILED",
        state: context.state,
        cause,
        explanation: `REASON: The order registry threw while verifying the cancellation result for ${order.market.symbol}; shutdown cannot treat the order as terminal.`,
      }),
    }
  }
}

function recordRegistryReconciliationFailure({ context, order, reason, errors, failureBySymbol, error }) {
  reportCancellationBoundaryFailure({
    logger: context.logger,
    error,
  })
  recordOwnedBuyCancellationFailure({
    errors,
    failureBySymbol,
    order,
    result: {
      errors: [error],
      reasonCode: error.reasonCode,
      explanation: error.explanation,
    },
    reason,
    fallbackReason: error.reasonCode,
  })
}

async function cancelAndRecordOwnedBuyOrder({
  context,
  order,
  reason,
  reasonPrefix,
  errors,
  failureBySymbol,
}) {
  const result = await cancelSingleOwnedBuyOrder({
    context,
    order,
    reason,
    reasonPrefix,
  })
  if (!result?.ok) {
    recordOwnedBuyCancellationFailure({
      errors,
      failureBySymbol,
      order,
      result,
      reason,
      fallbackReason: `${reasonPrefix}_BUY_CANCELLATION_UNCONFIRMED`,
    })
    return undefined
  }
  const registryResult = resolveCancelledOrderFromRegistry({
    context,
    order,
    reason,
  })
  if (!registryResult.ok) {
    recordRegistryReconciliationFailure({
      context,
      order,
      reason,
      errors,
      failureBySymbol,
      error: registryResult.error,
    })
    return undefined
  }
  return result.data
}

function createCancellationSafetyPauseError({ context, order, symbol, reason, cause } = {}) {
  if (cause?.code === CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_FACT_NOT_DURABLE) {
    return cause
  }
  return createCancellationBoundaryError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_FACT_NOT_DURABLE,
    operation: "persist-cancellation-failure-safety-pause",
    order,
    reason,
    reasonSuffix: "BUY_CANCELLATION_FAILURE_PAUSE_NOT_DURABLE",
    state: context.state,
    cause,
    explanation: `REASON: The strategy safety-pause callback failed for ${symbol}; the unresolved BUY cancellation remains blocked and requires operator attention.`,
  })
}

async function persistCancellationFailureSafetyPause({ context, order, symbol, reason, reasonCode, explanation, error } = {}) {
  try {
    if (typeof context.pause !== "function") {
      return createCancellationSafetyPauseError({
        context,
        order,
        symbol,
        reason,
      })
    }
    const pauseResult = await context.pause({
      symbol,
      reason: reasonCode,
      reasonCode,
      explanation,
      error,
    })
    if (pauseResult?.ok === false) {
      return createCancellationSafetyPauseError({
        context,
        order,
        symbol,
        reason,
        cause: pauseResult.errors?.[0],
      })
    }
    return undefined
  } catch (cause) {
    return createCancellationSafetyPauseError({
      context,
      order,
      symbol,
      reason,
      cause,
    })
  }
}

function recordCancellationSafetyPauseFailure({ context, symbol, failure, errors, failureBySymbol, error }) {
  errors.push(error)
  reportCancellationBoundaryFailure({
    logger: context.logger,
    error,
  })
  failureBySymbol.set(symbol, {
    ...failure,
    symbol,
    reasonCode: error.reasonCode,
    explanation: error.explanation,
    error,
  })
}

async function pauseOwnedBuyCancellationFailures({
  context,
  activeBuyOrders,
  failureBySymbol,
  errors,
  reasonPrefix,
  reason,
}) {
  for (const [symbol, failure] of failureBySymbol) {
    const reasonCode = failure?.reasonCode ?? `${reasonPrefix}_BUY_CANCELLATION_UNCONFIRMED`
    const error = failure?.error ?? errors[0]
    const explanation = failure?.explanation ?? error?.explanation ??
      `REASON: Owned BUY cancellation for ${symbol} remains unresolved.`
    const order = activeBuyOrders.find((candidate) => candidate.market.symbol === symbol)
    const pauseError = await persistCancellationFailureSafetyPause({
      context,
      order,
      symbol,
      reason,
      reasonCode,
      explanation,
      error,
    })
    if (pauseError) {
      recordCancellationSafetyPauseFailure({
        context,
        symbol,
        failure,
        errors,
        failureBySymbol,
        error: pauseError,
      })
    }
  }
}

function createOwnedBuyCancellationSummary({ errors, failureBySymbol, canceled, reconciled }) {
  if (errors.length === 0) {
    return toResult({
      data: {
        canceled,
        reconciled,
      },
    })
  }
  const failureReasons = Object.freeze([...failureBySymbol.values()].map((failure) => Object.freeze({
    symbol: failure.symbol,
    clientOrderId: failure.clientOrderId,
    ...(failure.brokerOrderId === undefined ? {} : { brokerOrderId: failure.brokerOrderId }),
    reasonCode: failure.reasonCode,
    explanation: failure.explanation,
  })))
  const failed = toResult({ errors })
  return {
    ...failed,
    failureReasons,
    ...(failureReasons.length === 1
      ? {
        reasonCode: failureReasons[0].reasonCode,
        pauseReason: failureReasons[0].reasonCode,
        explanation: failureReasons[0].explanation,
      }
      : {}),
  }
}

async function cancelActiveOwnedBuyOrders({
  context,
  activeBuyOrders,
  reason,
  reasonPrefix,
  pauseOnFailure,
}) {
  const errors = []
  const failureBySymbol = new Map()
  let canceled = 0
  let reconciled = 0
  for (const order of activeBuyOrders) {
    const result = await cancelAndRecordOwnedBuyOrder({
      context,
      order,
      reason,
      reasonPrefix,
      errors,
      failureBySymbol,
    })
    canceled += result?.canceled ?? 0
    reconciled += result?.reconciled ?? 0
  }
  if (errors.length > 0 && pauseOnFailure) {
    await pauseOwnedBuyCancellationFailures({
      context,
      activeBuyOrders,
      failureBySymbol,
      errors,
      reasonPrefix,
      reason,
    })
  }
  return createOwnedBuyCancellationSummary({
    errors,
    failureBySymbol,
    canceled,
    reconciled,
  })
}

async function cancelOwnedBuyOrdersTransition({ context, options }) {
  const reason = options.reason === undefined ? "PROCESS_SHUTDOWN" : options.reason
  const reasonPrefix = getBuyCancellationReasonPrefix({ reason })
  const unresolvedUnknownBuyOrders = getUnknownOwnedBuyOrders({
    state: context.state,
    symbol: options.symbol,
    strategyId: options.strategyId ?? StrategyId.COIN_GRABBER,
  })
  if (unresolvedUnknownBuyOrders.length > 0) {
    const errors = unresolvedUnknownBuyOrders.map((order) => {
      const explanation = `REASON: Owned BUY order ${order.clientOrderId} on ${order.market.symbol} remains in an unknown state; authoritative reconciliation is required before another cancellation attempt.`
      const error = createCancellationBoundaryError({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_OUTCOME_UNCONFIRMED,
        operation: "inspect-unknown-owned-buy-orders",
        order,
        reason,
        reasonSuffix: "BUY_CANCELLATION_UNRESOLVED_REQUIRES_RECONCILIATION",
        state: context.state,
        explanation,
      })
      reportCancellationBoundaryFailure({ logger: context.logger,
error })
      return error
    })
    const failureReasons = errors.map((error) => ({
      symbol: error.context.symbol,
      clientOrderId: error.context.clientOrderId,
      reasonCode: error.reasonCode,
      explanation: error.explanation,
    }))
    const failed = toResult({ errors })
    return {
      ...failed,
      failureReasons,
      ...(failureReasons.length === 1
        ? {
          reasonCode: failureReasons[0].reasonCode,
          explanation: failureReasons[0].explanation,
        }
        : {}),
    }
  }
  const activeBuyOrders = getActiveBuyOrdersToCancel({
    state: context.state,
    onlySymbol: options.symbol,
    strategyId: options.strategyId,
  })
  return cancelActiveOwnedBuyOrders({
    context,
    activeBuyOrders,
    reason,
    reasonPrefix,
    pauseOnFailure: options.pauseOnFailure === undefined ? true : options.pauseOnFailure,
  })
}

export function createConservativeOwnedBuyCancellationWorkflow({ context } = {}) {
  return (options = {}) => cancelOwnedBuyOrdersTransition({
    context,
    options,
  })
}

