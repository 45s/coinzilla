import { Fill } from "@coinzilla/entities"
import { handleFailedOrderEvent } from "./handle-failed-user-data-order-event.js"
import {
  handlePostFillStrategyEvaluationFailure,
  refreshAccountSnapshotBeforeEvaluation,
} from "./handle-post-fill-strategy-evaluation-failure.js"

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
