import { Fill } from "@coinzilla/entities"

const retryableFailureCategories = new Set(["ORDER_TRANSITION", "REST_RECONCILIATION", "DURABILITY"])
const terminalFailureCategories = new Set(["OWNERSHIP_INTEGRITY", "ACCOUNTING_INTEGRITY", "DURABILITY"])

export function resolveUserDataFailure(failure) {
  const validStage = typeof failure?.stage === "string" && failure.stage.trim().length > 0
  const validRetryable = retryableFailureCategories.has(failure?.category) && failure?.retryable === true
  const validTerminal = terminalFailureCategories.has(failure?.category) && failure?.retryable === false
  if (validStage && (validRetryable || validTerminal)) {
    return failure
  }
  return {
    category: "ACCOUNTING_INTEGRITY",
    stage: "UNCLASSIFIED_ENGINE_FAILURE",
    retryable: false,
  }
}

function getUserDataFailureMessage(failure) {
  if (failure.category === "OWNERSHIP_INTEGRITY") {
    return "rejected an unowned or invalid order event"
  }
  if (failure.category === "ORDER_TRANSITION") {
    return "user-data order transition failed"
  }
  if (failure.category === "REST_RECONCILIATION") {
    return "user-data REST reconciliation failed"
  }
  if (failure.category === "DURABILITY") {
    return "user-data durability barrier failed"
  }
  return "user-data accounting integrity failed"
}

function getOrderIdentityDiagnostics({ event, tradingEngine }) {
  const rejectedOrder = event.executedOrder
  const registeredOrders = tradingEngine.getOrders()
  const brokerOrderId = rejectedOrder?.brokerOrderId ?? event.fill?.brokerOrderId
  const clientOrderId = rejectedOrder?.clientOrderId ?? event.clientOrderId ?? event.fill?.clientOrderId
  const clientIdMatch = registeredOrders.find((order) => order.clientOrderId === clientOrderId)
  const brokerIdMatch = registeredOrders.find((order) =>
    brokerOrderId !== undefined && order.brokerOrderId === brokerOrderId)
  return {
    rejectedOrder,
    brokerOrderId,
    clientOrderId,
    clientIdMatch,
    brokerIdMatch,
  }
}


function getUserDataEventSymbol({ event, identity }) {
  return identity.rejectedOrder?.market?.symbol ?? event.fill?.market?.symbol
}

function requiresStickySafetyBlocker({ failure, event, onSafetyBlockerRaised }) {
  const isUnownedExecution = event.executionType === "TRADE" || event.fill instanceof Fill
  const terminalAccountingFailure = failure.category === "ACCOUNTING_INTEGRITY"
  const unownedExecutionFailure = failure.category === "OWNERSHIP_INTEGRITY" && isUnownedExecution
  return typeof onSafetyBlockerRaised === "function" &&
    (terminalAccountingFailure || unownedExecutionFailure)
}

function createStickySafetyBlockerRequest({ failure, event, identity, eventSymbol }) {
  return {
    scope: eventSymbol ? "MARKET" : "ACCOUNT",
    symbol: eventSymbol ?? null,
    reason: failure.stage,
    evidence: {
      failureCategory: failure.category,
      failureStage: failure.stage,
      eventType: event.eventType ?? null,
      executionType: event.executionType ?? null,
      symbol: eventSymbol ?? null,
      brokerOrderId: identity.brokerOrderId ?? null,
      clientOrderId: identity.clientOrderId ?? null,
      executionId: event.fill?.id ?? event.executionId ?? null,
      orderStatus: identity.rejectedOrder?.status ?? null,
    },
  }
}

function logStickySafetyBlockerFailure({ logger, blocker, eventSymbol, failure }) {
  const { errors } = blocker ?? {}
  logger.error?.({
    message: "terminal user-data safety blocker could not be durably committed",
    symbol: eventSymbol,
    failureCategory: failure.category,
    failureStage: failure.stage,
    errors,
  })
}

function logStickySafetyBlockerException({ logger, error, eventSymbol, failure }) {
  logger.error?.({
    message: "terminal user-data safety blocker append failed",
    symbol: eventSymbol,
    failureCategory: failure.category,
    failureStage: failure.stage,
    error,
  })
}

async function persistStickySafetyBlocker({ failure, event, identity, onSafetyBlockerRaised, logger }) {
  if (!requiresStickySafetyBlocker({
    failure,
    event,
    onSafetyBlockerRaised,
  })) {
    return
  }
  const eventSymbol = getUserDataEventSymbol({
    event,
    identity,
  })
  const request = createStickySafetyBlockerRequest({
    failure,
    event,
    identity,
    eventSymbol,
  })
  try {
    const blocker = await onSafetyBlockerRaised(request)
    if (blocker?.ok !== true || blocker.data?.durable !== true) {
      logStickySafetyBlockerFailure({
        logger,
        blocker,
        eventSymbol,
        failure,
      })
    }
  } catch (error) {
    logStickySafetyBlockerException({
      logger,
      error,
      eventSymbol,
      failure,
    })
  }
}

function createOrderRegistryMatchDiagnostics(identity) {
  return {
    registryMatchedByClientOrderId: Boolean(identity.clientIdMatch),
    registryMatchedByBrokerOrderId: Boolean(identity.brokerIdMatch),
    clientIdMatchStatus: identity.clientIdMatch?.status,
    clientIdMatchBrokerOrderId: identity.clientIdMatch?.brokerOrderId,
    brokerIdMatchClientOrderId: identity.brokerIdMatch?.clientOrderId,
  }
}

function createRejectedOrderEventDiagnostics({ event, identity, rejectedOrder }) {
  return {
    eventType: event.eventType ?? "UNKNOWN",
    executionType: event.executionType,
    symbol: rejectedOrder?.market?.symbol ?? event.fill?.market?.symbol,
    brokerOrderId: identity.brokerOrderId,
    clientOrderId: identity.clientOrderId,
    originalClientOrderId: event.originalClientOrderId,
    side: rejectedOrder?.side ?? event.fill?.side,
    orderStatus: rejectedOrder?.status,
    executionId: event.fill?.id ?? event.executionId,
    ...createOrderRegistryMatchDiagnostics(identity),
  }
}

function getRejectedOrderErrorMessage(error) {
  if (typeof error?.message === "string" && error.message) {
    return error.message
  }
  if (typeof error?.cause?.message === "string" && error.cause.message) {
    return error.cause.message
  }
  return String(error)
}

function createRejectedOrderErrorDiagnostic(error) {
  return {
    error,
    name: error?.name ?? "Error",
    message: getRejectedOrderErrorMessage(error),
    stack: error?.stack,
    cause: error?.cause,
    causeName: error?.cause?.name,
    causeMessage: error?.cause?.message,
    causeStack: error?.cause?.stack,
  }
}

function createRejectedOrderErrorDiagnostics({ processed }) {
  return (processed.errors ?? []).map(createRejectedOrderErrorDiagnostic)
}

function logRejectedOrderEvent({ processed, failure, retryable, event, identity, logger }) {
  const { rejectedOrder } = identity
  logger.error?.({
    message: getUserDataFailureMessage(failure),
    failureCategory: failure.category,
    failureStage: failure.stage,
    failureRetryable: retryable,
    ...createRejectedOrderEventDiagnostics({
      event,
      identity,
      rejectedOrder,
    }),
    errors: createRejectedOrderErrorDiagnostics({ processed }),
  })
}

export async function handleFailedOrderEvent({ processed, event, tradingEngine, state, onSafetyBlockerRaised, logger }) {
  const failure = resolveUserDataFailure(processed.failure)
  const retryable = failure.retryable === true && retryableFailureCategories.has(failure.category)
  state.ready = false
  state.requiresReconciliation = true
  if (retryable) {
    state.retryableRecoveryFailure = {
      generation: state.recoveryGeneration,
      category: failure.category,
      stage: failure.stage,
      retryable: true,
    }
  } else {
    state.accountingFailed = true
    state.retryableRecoveryFailure = null
  }
  state.safetyHaltRequired = true
  state.status = state.accountingFailed
    ? "EXECUTION_ACCOUNTING_FAILED"
    : "AUTHORITATIVE_RECONCILIATION_REQUIRED"

  const identity = getOrderIdentityDiagnostics({
    event,
    tradingEngine,
  })
  await persistStickySafetyBlocker({
    failure,
    event,
    identity,
    onSafetyBlockerRaised,
    logger,
  })
  logRejectedOrderEvent({
    processed,
    failure,
    retryable,
    event,
    identity,
    logger,
  })
}
