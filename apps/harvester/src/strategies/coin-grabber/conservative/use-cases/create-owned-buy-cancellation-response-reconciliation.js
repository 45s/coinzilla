import { CanonicalOrder } from "@coinzilla/entities"
import {
  CONSERVATIVE_DURABLE_INTENT_ERROR_CODES,
  ConservativeDurableIntentPublicationError,
} from "./durable-intent-publication-error.js"
import { createOwnedBuyReconciliationError } from "./owned-buy-cancellation-errors.js"

function isNotSentCancellationResult(result) {
  return result?.cancellationOutcome === "NOT_SENT" ||
    result?.outcome === "NOT_SENT" ||
    result?.data?.outcome === "NOT_SENT"
}

function matchesOwnedBuyCancellationIdentity({
                                               cancellation,
                                               order,
                                             }) {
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
  return {
    reasonCode,
    explanation,
  }
}

function createCancellationFailureStateUpdateError({
                                                     context,
                                                     order,
                                                     reasonPrefix,
                                                     cause,
                                                   } = {}) {
  return createOwnedBuyReconciliationError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.CANCELLATION_FAILURE_STATE_UPDATE_FAILED,
    operation: "record-owned-buy-cancellation-failure-state",
    order,
    reasonCode: `${reasonPrefix}_BUY_CANCELLATION_FAILURE_STATE_UPDATE_FAILED`,
    explanation: `REASON: The strategy could not persist the failed/unknown BUY cancellation state during ${reasonPrefix}; the broker outcome remains unresolved.`,
    cause,
    state: context.state,
  })
}

function createCancellationFailureStateResult({
                                                context,
                                                order,
                                                reasonPrefix,
                                                typedError,
                                                cause,
                                              }) {
  const stateError = createCancellationFailureStateUpdateError({
    context,
      order,
      reasonPrefix,
      cause,
  })
  return {
    ok: false,
    errors: [stateError, typedError],
    pauseReason: stateError.reasonCode,
    reasonCode: stateError.reasonCode,
    explanation: stateError.explanation,
  }
}

async function invokeCancellationFailureHandler({
                                                  handler,
                                                  context,
                                                  order,
                                                  reasonCode,
                                                  explanation,
                                                  typedError,
                                                  result,
                                                  pauseOnFailure,
                                                  reasonPrefix,
                                                }) {
  try {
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
  } catch (cause) {
    return createCancellationFailureStateResult({
      context,
      order,
      reasonPrefix,
      typedError,
      cause,
    })
  }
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
  if (typeof handler !== "function") {
    return createCancellationFailureStateResult({
      context,
      order,
      reasonPrefix,
      typedError,
    })
  }
  return invokeCancellationFailureHandler({
    handler,
    context,
    order,
    reasonCode,
    explanation,
    typedError,
    result,
    pauseOnFailure,
    reasonPrefix,
  })
}

function createUnconfirmedCancellationResponseError({
  order,
  reasonPrefix,
  result,
} = {}) {
  if (result?.errors?.[0]) {
    return result.errors[0]
  }
  const notSent = isNotSentCancellationResult(result)
  return createOwnedBuyReconciliationError({
    code: notSent
      ? CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_NOT_SENT
      : CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_OUTCOME_UNCONFIRMED,
    operation: "validate-broker-cancellation-response",
    order,
    reasonCode: `${reasonPrefix}_BUY_CANCELLATION_${notSent ? "NOT_SENT" : "UNCONFIRMED"}`,
    explanation: notSent
      ? `REASON: The broker confirmed that BUY cancellation for ${order.market.symbol} was not sent; the owned order remains active and requires a safe retry after the blocking condition is resolved.`
      : `REASON: Broker did not confirm a canonical BUY cancellation during ${reasonPrefix}; the exchange outcome must be reconciled before shutdown can proceed.`,
  })
}

function markCancellationResponseFailure({
                                           context,
                                           order,
                                           reasonPrefix,
                                           pauseOnFailure,
                                           error,
                                           reasonSuffix,
                                           unknown,
                                           result,
                                         }) {
  return markOwnedBuyCancellationFailure({
    context,
    order,
    reasonPrefix,
    reasonSuffix,
    error,
    pauseOnFailure,
    unknown,
    result,
  })
}

function resolveCancellationResponseFailure({
                                              order,
                                              result,
                                              reasonPrefix,
                                            }) {
  if (!result?.ok || !(result.data instanceof CanonicalOrder)) {
    return {
      reasonSuffix: isNotSentCancellationResult(result) ? "NOT_SENT" : "UNCONFIRMED",
      error: createUnconfirmedCancellationResponseError({
                                                          order,
                                                          reasonPrefix,
                                                          result,
                                                        }),
      unknown: false,
    }
  }
  const cancellation = result.data
  if (!matchesOwnedBuyCancellationIdentity({
                                             cancellation,
                                             order,
                                           })) {
    return {
      reasonSuffix: "IDENTITY_MISMATCH",
      error: createOwnedBuyReconciliationError({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_OUTCOME_UNCONFIRMED,
        operation: "validate-broker-cancellation-identity",
        order,
        reasonCode: `${reasonPrefix}_BUY_CANCELLATION_IDENTITY_MISMATCH`,
        explanation: `REASON: BUY cancellation response does not match the owned order during ${reasonPrefix}; the broker outcome remains unknown.`,
      }),
      unknown: true,
    }
  }
  if (!isTerminalOwnedBuyCancellation(cancellation)) {
    return {
      reasonSuffix: "UNCONFIRMED",
      error: createOwnedBuyReconciliationError({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_OUTCOME_UNCONFIRMED,
        operation: "validate-broker-cancellation-terminal-state",
        order,
        reasonCode: `${reasonPrefix}_BUY_CANCELLATION_UNCONFIRMED`,
        explanation: `REASON: BUY cancellation did not return a terminal order state during ${reasonPrefix}; authoritative broker reconciliation is required.`,
      }),
      unknown: true,
    }
  }
  return null
}

export async function validateOwnedBuyCancellationResponse({
  context,
  order,
  result,
  reasonPrefix,
  pauseOnFailure,
}) {
  const failure = resolveCancellationResponseFailure({
                                                       order,
                                                       result,
                                                       reasonPrefix,
                                                     })
  if (failure) {
    return markCancellationResponseFailure({
      context,
      order,
      reasonPrefix,
      pauseOnFailure,
      result,
      ...failure,
    })
  }
  return {
           ok: true,
           data: result.data,
         }
}

function createRegistryReconciliationError({
                                             order,
                                             reasonPrefix,
                                             operation,
                                             reasonSuffix,
                                             explanation,
                                             cause,
                                             state,
                                           } = {}) {
  return createOwnedBuyReconciliationError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.REGISTRY_RECONCILIATION_FAILED,
    operation,
    order,
    reasonCode: `${reasonPrefix}_${reasonSuffix}`,
    explanation,
    cause,
    state,
  })
}

function resolveCurrentRegistryOrder({
                                       registry,
                                       order,
                                     }) {
  return registry.getOrder({
    clientOrderId: order.clientOrderId,
  })
}

function createCancellationRegistryFailure({
                                             context,
                                             order,
                                             reasonPrefix,
                                             operation,
                                             reasonSuffix,
                                             explanation,
                                             cause,
                                           }) {
  return {
    ok: false,
    error: createRegistryReconciliationError({
      order,
      reasonPrefix,
      operation,
      reasonSuffix,
      explanation,
      cause,
      state: context.state,
    }),
  }
}

function isExactTerminalRegistryOrder({ order, reconciledOrder } = {}) {
  return reconciledOrder?.clientOrderId === order.clientOrderId &&
    reconciledOrder?.brokerOrderId === order.brokerOrderId &&
    ["CANCELED", "FILLED", "REJECTED", "EXPIRED"].includes(reconciledOrder?.status)
}

function reconcileAlreadyFilledCancellation({
  context,
  order,
  currentOrder,
  cancellation,
  reasonPrefix,
}) {
  if (currentOrder?.status !== "FILLED" || cancellation.status !== "CANCELED") {
    return null
  }
  if (!isExactTerminalRegistryOrder({
    order,
    reconciledOrder: currentOrder,
  })) {
    return createCancellationRegistryFailure({
      context,
      order,
      reasonPrefix,
      operation: "verify-filled-order-ownership",
      reasonSuffix: "BUY_CANCELLATION_REGISTRY_RECONCILIATION_FAILED",
      explanation: "REASON: The existing FILLED OrderRegistry record does not match the exact owned BUY identity; cancellation reconciliation remains unresolved.",
    })
  }
  return {
    ok: true,
    data: { reconciledOrder: currentOrder },
  }
}

function createUnregisteredCancellationFailure({ context, order, reasonPrefix } = {}) {
  return createCancellationRegistryFailure({
    context,
    order,
    reasonPrefix,
    operation: "verify-cancellation-order-ownership",
    reasonSuffix: "BUY_CANCELLATION_NOT_REGISTERED",
    explanation: "REASON: BUY cancellation response is not registered as a Harvester-owned order; no unowned order state may be adopted.",
  })
}

function createUnconfirmedTerminalRegistryFailure({ context, order, reasonPrefix } = {}) {
  return createCancellationRegistryFailure({
    context,
    order,
    reasonPrefix,
    operation: "verify-cancellation-registry-terminal-order",
    reasonSuffix: "BUY_CANCELLATION_REGISTRY_RECONCILIATION_FAILED",
    explanation: "REASON: The final order registry read did not confirm the exact owned terminal BUY order after cancellation; shutdown must keep the order unresolved.",
  })
}

function applyCancellationRegistryUpdate({
                                           context,
                                           order,
                                           cancellation,
                                           reasonPrefix,
                                         }) {
  try {
    const currentOrder = resolveCurrentRegistryOrder({
      registry: context.state.registry,
      order,
    })
    const filledCancellation = reconcileAlreadyFilledCancellation({
      context,
      order,
      currentOrder,
      cancellation,
      reasonPrefix,
    })
    if (filledCancellation) {
      return filledCancellation
    }
    const update = context.state.registry.applyUpdate({ order: cancellation })
    if (update.unknown) {
      return createUnregisteredCancellationFailure({
        context,
        order,
        reasonPrefix,
      })
    }
    context.state.registry = update.registry
    const reconciledOrder = resolveCurrentRegistryOrder({
      registry: context.state.registry,
      order,
    })
    if (!isExactTerminalRegistryOrder({
      order,
      reconciledOrder,
    })) {
      return createUnconfirmedTerminalRegistryFailure({
        context,
        order,
        reasonPrefix,
      })
    }
    return {
      ok: true,
      data: { reconciledOrder },
    }
  } catch (cause) {
    return createCancellationRegistryFailure({
      context,
      order,
      reasonPrefix,
      operation: "apply-broker-cancellation-to-order-registry",
      reasonSuffix: "BUY_CANCELLATION_RECONCILIATION_FAILED",
      explanation: `REASON: The order registry failed while applying or verifying the broker cancellation during ${reasonPrefix}; the cancellation remains unconfirmed.`,
      cause,
    })
  }
}

export async function applyOwnedBuyCancellationToRegistry({
  context,
  order,
  cancellation,
  reasonPrefix,
  pauseOnFailure,
}) {
  const result = applyCancellationRegistryUpdate({
    context,
    order,
    cancellation,
    reasonPrefix,
  })
  if (result.ok) {
    return result
  }
  return context.markCancellationUnknown({
    symbol: order.market.symbol,
    order,
    reason: result.error.reasonCode,
    reasonCode: result.error.reasonCode,
    explanation: result.error.explanation,
    error: result.error,
    pauseOnFailure,
  })
}
