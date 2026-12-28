import { Fill } from "@coinzilla/entities"

const retryableFailureCategories = new Set(["ORDER_TRANSITION", "REST_RECONCILIATION", "DURABILITY"])
const terminalFailureCategories = new Set(["OWNERSHIP_INTEGRITY", "ACCOUNTING_INTEGRITY", "DURABILITY"])

function resolveUserDataFailure(failure) {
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

async function handleFailedOrderEvent({ processed, event, tradingEngine, state, onSafetyBlockerRaised, logger }) {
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

async function notifyUserDataObserver({
  event,
  recoveryMode,
  onUserDataEvent,
  getPortfolio,
  getRecoveryLedger,
  updatePortfolio,
  updateTradingAccounting,
  logger,
}) {
  try {
    await onUserDataEvent({
      event,
      recoveryMode,
      portfolio: getPortfolio(),
      recoveryLedger: event.fill instanceof Fill
        ? getRecoveryLedger({
          marketId: event.fill.market.id,
        })
        : undefined,
      updatePortfolio,
      updateTradingAccounting,
    })
  } catch (error) {
    // Observability hooks must not roll back a fill already committed
    // to both immutable accounting projections.
    logger.error?.({
      message: "user-data observer failed",
      eventType: event.eventType ?? "UNKNOWN",
      error,
    })
  }
}

async function processEngineOrderUpdate({
  event,
  recoveryMode,
  tradingEngine,
  state,
  onSafetyBlockerRaised,
  logger,
}) {
  const processed = await tradingEngine.processUserDataEvent({
    event,
    recoveryMode,
  })
  if (!processed.ok) {
    await handleFailedOrderEvent({
      processed,
      event,
      tradingEngine,
      state,
      onSafetyBlockerRaised,
      logger,
    })
    return {
      shouldNotifyObserver: false,
      reevaluateSymbol: undefined,
      accountSnapshotRefreshed: false,
      executionResult: {
        ok: false,
        failureCategory: processed.failure?.category ?? null,
        failureStage: processed.failure?.stage ?? null,
      },
    }
  }
  return {
    shouldNotifyObserver: true,
    reevaluateSymbol: processed.data?.reevaluate === true
      ? event.executedOrder.market.symbol
      : undefined,
    accountSnapshotRefreshed: processed.data?.accountSnapshotRefreshed === true,
    executionResult: {
      ok: true,
      applied: processed.data?.applied === true,
      duplicate: processed.data?.duplicate === true,
      stagedForTerminalReconciliation: processed.data?.stagedForTerminalReconciliation === true,
      waitingForTerminalState: processed.data?.waitingForTerminalState === true,
      terminalFillHistoryReconciled: processed.data?.terminalFillHistoryReconciled === true,
    },
  }
}

function rejectOrderUpdateBeforeEngineReady({ event, state, logger }) {
  state.accountingFailed = true
  state.ready = false
  state.status = "UNOWNED_ORDER_EVENT_BEFORE_ENGINE_READY"
  logger.error?.({
    message: "received an order report before its order-ownership registry was ready",
    symbol: event.executedOrder?.market?.symbol ?? event.fill?.market?.symbol,
    brokerOrderId: event.executedOrder?.brokerOrderId ?? event.fill?.brokerOrderId,
  })
  return {
    shouldNotifyObserver: false,
    reevaluateSymbol: undefined,
    executionResult: {
      ok: false,
      failureCategory: "OWNERSHIP_INTEGRITY",
      failureStage: "ENGINE_NOT_READY",
    },
  }
}

function ignoreUserDataEvent() {
  return {
    shouldNotifyObserver: true,
    reevaluateSymbol: undefined,
    executionResult: {
      ok: true,
      ignored: true,
    },
  }
}

async function processOrderUpdate(input) {
  const isOrderUpdate = input.event?.eventType === "executionReport"
  if (!isOrderUpdate) {
    return ignoreUserDataEvent()
  }
  if (input.tradingEngine) {
    return processEngineOrderUpdate(input)
  }
  if (input.tradingEnabled) {
    return rejectOrderUpdateBeforeEngineReady(input)
  }
  return ignoreUserDataEvent()
}

async function processQueuedUserDataEvent({
  event,
  state,
  tradingEngine,
  tradingEnabled,
  onSafetyBlockerRaised,
  onUserDataEvent,
  getPortfolio,
  getRecoveryLedger,
  updatePortfolio,
  updateTradingAccounting,
  logger,
}) {
  const recoveryMode = state.requiresReconciliation || state.recoveryTask !== null
  const orderUpdate = await processOrderUpdate({
    event,
    recoveryMode,
    tradingEngine,
    tradingEnabled,
    state,
    onSafetyBlockerRaised,
    logger,
  })
  if (orderUpdate.shouldNotifyObserver) {
    await notifyUserDataObserver({
      event,
      recoveryMode,
      onUserDataEvent,
      getPortfolio,
      getRecoveryLedger,
      updatePortfolio,
      updateTradingAccounting,
      logger,
    })
  }
  return orderUpdate
}

function handleUserDataQueueFailure({ error, state, logger }) {
  state.accountingFailed = true
  state.ready = false
  state.status = "EVENT_QUEUE_FAILED"
  logger.error?.({
    message: "user-data event queue failed",
    error,
  })
}

function markPostFillReconciliationRequired({
  state,
  stage,
  logger,
  symbol,
  error,
  message,
} = {}) {
  state.ready = false
  state.requiresReconciliation = true
  state.status = "AUTHORITATIVE_RECONCILIATION_REQUIRED"
  state.retryableRecoveryFailure = {
    generation: state.recoveryGeneration,
    category: "REST_RECONCILIATION",
    stage,
    retryable: true,
  }
  logger.error?.({
    message,
    symbol,
    ...(error ? { error } : {}),
  })
}

async function refreshAccountSnapshotBeforeEvaluation({
  state,
  refreshAccountSnapshot,
  symbol,
  logger,
} = {}) {
  if (typeof refreshAccountSnapshot !== "function") {
    markPostFillReconciliationRequired({
      state,
      stage: "POST_FILL_ACCOUNT_SNAPSHOT_REFRESH",
      logger,
      symbol,
      message: "post-fill account snapshot refresh is unavailable; deferred strategy evaluation was not run",
    })
    return false
  }
  try {
    await refreshAccountSnapshot()
    return true
  } catch (error) {
    markPostFillReconciliationRequired({
      state,
      stage: "POST_FILL_ACCOUNT_SNAPSHOT_REFRESH",
      logger,
      symbol,
      error,
      message: "post-fill account snapshot refresh failed; deferred strategy evaluation was not run",
    })
    return false
  }
}

function findJournalDurabilityError(errors = []) {
  const pending = [...errors]
  const visited = new Set()
  while (pending.length > 0) {
    const error = pending.shift()
    if (!error || (typeof error !== "object" && typeof error !== "function") || visited.has(error)) {
      continue
    }
    visited.add(error)
    if (error.context?.component === "Journal" &&
      typeof error.code === "string" &&
      error.code.startsWith("JOURNAL_")) {
      return error
    }
    if (error.cause) {
      pending.push(error.cause)
    }
  }
  return null
}

function resolvePostFillEvaluationFailure({ reevaluated } = {}) {
  const journalError = findJournalDurabilityError(reevaluated.errors)
  if (journalError) {
    return {
      category: "DURABILITY",
      stage: "POST_FILL_JOURNAL_DURABILITY",
      retryable: false,
      code: journalError.code,
      cause: journalError,
    }
  }
  if (reevaluated.failure) {
    return resolveUserDataFailure(reevaluated.failure)
  }
  return {
    category: "ORDER_TRANSITION",
    stage: "POST_FILL_STRATEGY_REEVALUATION",
    retryable: true,
  }
}

function handlePostFillStrategyEvaluationFailure({
  state,
  reevaluated,
  symbol,
  logger,
} = {}) {
  if (reevaluated.ok) {
    return false
  }
  const failure = resolvePostFillEvaluationFailure({ reevaluated })
  state.ready = false
  state.requiresReconciliation = true
  state.status = "AUTHORITATIVE_RECONCILIATION_REQUIRED"
  if (failure.retryable) {
    state.retryableRecoveryFailure = {
      generation: state.recoveryGeneration,
      category: failure.category,
      stage: failure.stage,
      retryable: true,
    }
  } else {
    state.retryableRecoveryFailure = null
  }
  logger.error?.({
    message: "post-fill strategy evaluation failed; existing BUY orders remain untouched pending reconciliation",
    symbol,
    failureCategory: failure.category,
    failureStage: failure.stage,
    ...(failure.code === undefined ? {} : { failureCode: failure.code }),
    reason: failure.retryable
      ? `REASON: Post-fill strategy evaluation failed at ${failure.stage}; authoritative reconciliation is required before trading can resume.`
      : `REASON: Post-fill strategy evaluation failed at ${failure.stage} with a non-retryable ${failure.category} failure; account admission remains closed pending authoritative reconciliation.`,
    errors: reevaluated.errors,
  })
  return true
}

async function finalizeUserDataEvent({
  state,
  accountSnapshotRefreshed = false,
  isStopped,
  cancelOwnedBuysAfterAccountingFailure,
  resumeDeferredStrategyEvaluations,
  tradingEngine,
  reevaluateSymbol,
  refreshAccountSnapshot,
  logger,
}) {
  if (isStopped()) {
    state.ready = false
    state.status = "STOPPING"
    return
  }
  if (state.accountingFailed || state.safetyHaltRequired) {
    state.ready = false
    state.safetyHaltRequired = false
    await cancelOwnedBuysAfterAccountingFailure()
    return
  }
  if (state.requiresReconciliation) {
    state.ready = false
    state.status = "AUTHORITATIVE_RECONCILIATION_REQUIRED"
    return
  }
  if (!state.initialAccountSnapshotReady) {
    state.ready = false
    state.status = "INITIAL_ACCOUNT_SNAPSHOT_PENDING"
    return
  }
  state.ready = true
  state.status = "READY"
  if (reevaluateSymbol && tradingEngine) {
    const refreshed = accountSnapshotRefreshed || await refreshAccountSnapshotBeforeEvaluation({
      state,
      refreshAccountSnapshot,
      symbol: reevaluateSymbol,
      logger,
    })
    if (!refreshed) {
      return
    }
    const reevaluated = await tradingEngine.evaluateLatest({
      symbol: reevaluateSymbol,
    })
    if (handlePostFillStrategyEvaluationFailure({
      state,
      reevaluated,
      symbol: reevaluateSymbol,
      logger,
    })) {
      return
    }
  }
  resumeDeferredStrategyEvaluations()
}

/**
 * Create the serialized broker user-data event handler.
 *
 * The handler owns event sequencing/queue advancement and observer isolation;
 * bootstrap supplies the live readiness state, engine, accounting callbacks,
 * and process-lifecycle actions.
 */
function markInvalidUserDataEvent({ state, cancelOwnedBuysAfterAccountingFailure }) {
  state.ready = false
  state.accountingFailed = true
  state.status = "INVALID_EVENT"
  void cancelOwnedBuysAfterAccountingFailure()
}

function recordProcessedUserDataEvent({ event, eventSequence, state, processedEvent }) {
  const processedEventRecord = Object.freeze({
    eventSequence,
    eventType: event.eventType ?? null,
    executionType: event.executionType ?? null,
    fillId: event.fill?.id ?? null,
    ...(processedEvent?.executionResult ?? {}),
  })
  state.lastProcessedEvent = processedEventRecord
  if (event.fill?.id) {
    state.lastProcessedFillEvent = processedEventRecord
  }
  return {
    reevaluateSymbol: processedEvent?.reevaluateSymbol,
    accountSnapshotRefreshed: processedEvent?.accountSnapshotRefreshed === true,
  }
}

function createQueuedUserDataEventTask(options) {
  let reevaluateSymbol
  let accountSnapshotRefreshed = false
  return options.state.eventQueue
    .then(() => processQueuedUserDataEvent(options))
    .then((processedEvent) => {
      const processed = recordProcessedUserDataEvent({
        event: options.event,
        eventSequence: options.eventSequence,
        state: options.state,
        processedEvent,
      })
      const {
        reevaluateSymbol: nextReevaluateSymbol,
        accountSnapshotRefreshed: nextAccountSnapshotRefreshed,
      } = processed
      reevaluateSymbol = nextReevaluateSymbol
      accountSnapshotRefreshed = nextAccountSnapshotRefreshed
    })
    .catch((error) => {
      handleUserDataQueueFailure({
        error,
        state: options.state,
        logger: options.logger,
      })
      return undefined
    })
    .finally(() => finalizeUserDataEvent({
      state: options.state,
      accountSnapshotRefreshed,
      isStopped: options.isStopped,
      cancelOwnedBuysAfterAccountingFailure: options.cancelOwnedBuysAfterAccountingFailure,
      resumeDeferredStrategyEvaluations: options.resumeDeferredStrategyEvaluations,
      tradingEngine: options.tradingEngine,
      reevaluateSymbol,
      refreshAccountSnapshot: options.refreshAccountSnapshot,
      logger: options.logger,
    }))
}

export function createUserDataEventHandler(options = {}) {
  const {
    state,
    getTradingEngine,
    isTradingEnabled,
    isStopped,
    refreshAccountSnapshot,
    logger,
    onUserDataEvent,
    getPortfolio,
    getRecoveryLedger,
    updatePortfolio,
    updateTradingAccounting,
    cancelOwnedBuysAfterAccountingFailure,
    resumeDeferredStrategyEvaluations,
    onSafetyBlockerRaised,
  } = options
  return ({ event } = {}) => {
    const tradingEngine = getTradingEngine()
    const tradingEnabled = isTradingEnabled()
    if (state.intakeStopped) {
      return
    }
    if (!event || typeof event !== "object" || Array.isArray(event)) {
      markInvalidUserDataEvent({
        state,
        cancelOwnedBuysAfterAccountingFailure,
      })
      return
    }
    state.eventSequence += 1
    state.eventQueue = createQueuedUserDataEventTask({
      event,
      eventSequence: state.eventSequence,
      state,
      tradingEngine,
      tradingEnabled,
      refreshAccountSnapshot,
      onUserDataEvent,
      getPortfolio,
      getRecoveryLedger,
      updatePortfolio,
      updateTradingAccounting,
      cancelOwnedBuysAfterAccountingFailure,
      resumeDeferredStrategyEvaluations,
      onSafetyBlockerRaised,
      isStopped,
      logger,
    })
  }
}
