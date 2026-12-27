import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { CONSERVATIVE_DURABLE_INTENT_ERROR_CODES } from "./durable-intent-publication-error.js"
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
    return {
      ...registryResult,
      pauseReason: registryResult.pauseReason ?? `${reasonPrefix}_BUY_CANCELLATION_RECONCILIATION_FAILED`,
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

async function cancelSingleOwnedBuyOrder({ context, order, reason, reasonPrefix }) {
  const prepared = await prepareSingleOwnedBuyCancellation({
    context,
    order,
    reason,
    reasonPrefix,
  })
  if (prepared) {
    return prepared
  }
  const validated = await executeSingleOwnedBuyCancellation({
    context,
    order,
    reason,
    reasonPrefix,
  })
  if (!validated.ok) {
    return validated
  }
  return reconcileSingleOwnedBuyCancellation({
    context,
    order,
    cancellation: validated.data,
    reasonPrefix,
  })
}

function recordOwnedBuyCancellationFailure({ errors, failureBySymbol, order, result, fallbackReason }) {
  const orderErrors = result.errors ?? [new Error("Owned BUY cancellation failed")]
  const [error] = orderErrors
  const reasonCode = result.reasonCode ?? result.pauseReason ?? fallbackReason
  const explanation = result.explanation ?? error?.explanation ??
    `REASON: Owned BUY cancellation for ${order.market.symbol} was blocked: ${error?.message ?? "failure detail unavailable"}`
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
      fallbackReason: `${reasonPrefix}_BUY_CANCELLATION_UNCONFIRMED`,
    })
    return undefined
  }
  const reconciledOrder = context.state.registry.getOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  if (reconciledOrder?.status === "UNKNOWN") {
    const error = new Error("Owned BUY cancellation outcome remains UNKNOWN")
    recordOwnedBuyCancellationFailure({
      errors,
      failureBySymbol,
      order,
      result: {
        errors: [error],
        pauseReason: `${reasonPrefix}_BUY_CANCELLATION_UNCONFIRMED`,
      },
      fallbackReason: `${reasonPrefix}_BUY_CANCELLATION_UNCONFIRMED`,
    })
    return undefined
  }
  return result.data
}

async function pauseOwnedBuyCancellationFailures({
  context,
  activeBuyOrders,
  failureBySymbol,
  errors,
  reasonPrefix,
}) {
  const affectedSymbols = [...new Set(activeBuyOrders.map((order) => order.market.symbol))]
  for (const symbol of affectedSymbols) {
    const failure = failureBySymbol.get(symbol)
    const reasonCode = failure?.reasonCode ?? `${reasonPrefix}_BUY_CANCELLATION_UNCONFIRMED`
    const error = failure?.error ?? errors[0]
    const explanation = failure?.explanation ?? error?.explanation ??
      `REASON: Owned BUY cancellation for ${symbol} remains unresolved.`
    await context.pause({
      symbol,
      reason: reasonCode,
      reasonCode,
      explanation,
      error,
    })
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
  if (errors.length > 0) {
    if (pauseOnFailure) {
      await pauseOwnedBuyCancellationFailures({
        context,
        activeBuyOrders,
        failureBySymbol,
        errors,
        reasonPrefix,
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
  return toResult({
    data: {
      canceled,
      reconciled,
    },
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

