import {
     JournalProjectionError,
    JOURNAL_PROJECTION_ERROR_CODES 
  } from "./journal-projection-error.js"
import {
     compareDecimal,
    toResult 
  } from "@coinzilla/utils"
import { EVENT } from "./projection/event-contracts.js"
import {
     handleSessionLifecycleEvent,
    createProjectionState,
    getOrCreateProjectionSession 
  } from "./projection/session-lifecycle.js"
import { handleAccountSnapshotEvent } from "./projection/account-snapshot-events.js"
import { handleOpenOrderSnapshotEvent } from "./projection/open-order-snapshot-events.js"
import {
     handleSubmissionRequestedEvent,
    handleSubmittedEvent,
    handleSubmissionFailedEvent,
    handleCancelRequestedEvent,
    handleCancelledEvent,
    handleCancelFailedEvent 
  } from "./projection/order-lifecycle-events.js"
import { handleFillAppliedEvent } from "./projection/fill-events.js"
import {
     handleStrategyPausedEvent,
    handleExecutionSafetyEvent 
  } from "./projection/strategy-safety-events.js"
import {
     requireString,
    requireObject 
  } from "./projection/projection-primitives.js"


// Explicitly non-authoritative telemetry/lifecycle diagnostics. Canonical order,
// fill and safety transitions are represented by the replay facts below; keep
// this allowlist aligned with HARVESTER_EVENT_NAMES and fail closed otherwise.
const IGNORABLE_HARVESTER_EVENTS = new Set([
  "harvester.process_started",
  "harvester.startup_failed",
  "config.validated",
  "broker.connected",
  "broker.connection_failed",
  "broker.disconnected",
  "broker.status_changed",
  "broker.subscription_established",
  "broker.subscription_failed",
  "strategy.decision",
  "market.trading_rules_captured",
  "broker.execution_report",
  "order.updated",
  "execution.duplicate_fill",
])


/**
 * Build a strict, immutable replay projection from validated Journal records.
 * This does not open the trading gate: every projected order still requires
 * canonical exchange reconciliation before it can be restored as actionable.
 */
const TRADING_ACTIVITY_EVENTS = new Set([
  EVENT.SUBMISSION_REQUESTED,
  EVENT.SUBMITTED,
  EVENT.SUBMISSION_FAILED,
  EVENT.CANCEL_REQUESTED,
  EVENT.CANCELLED,
  EVENT.CANCEL_FAILED,
  EVENT.FILL_APPLIED,
  EVENT.RECOVERY_COMPLETED,
  EVENT.RECOVERY_NOT_COMPLETED,
  EVENT.STRATEGY_PAUSED,
  EVENT.EXECUTION_UNOWNED_ORDER,
  EVENT.EXECUTION_INVALID_FILL,
  EVENT.EXECUTION_ACCOUNTING_FAILED,
])


const SAFETY_BLOCKER_EVENTS = new Set([
  EVENT.EXECUTION_UNOWNED_ORDER,
  EVENT.EXECUTION_INVALID_FILL,
  EVENT.EXECUTION_ACCOUNTING_FAILED,
])


const JOURNAL_EVENT_HANDLERS = Object.freeze({
  [EVENT.ACCOUNT_SNAPSHOT]: handleAccountSnapshotEvent,
  [EVENT.ACCOUNT_OPEN_ORDERS]: handleOpenOrderSnapshotEvent,
  [EVENT.SUBMISSION_REQUESTED]: handleSubmissionRequestedEvent,
  [EVENT.SUBMITTED]: handleSubmittedEvent,
  [EVENT.SUBMISSION_FAILED]: handleSubmissionFailedEvent,
  [EVENT.CANCEL_REQUESTED]: handleCancelRequestedEvent,
  [EVENT.CANCELLED]: handleCancelledEvent,
  [EVENT.CANCEL_FAILED]: handleCancelFailedEvent,
  [EVENT.FILL_APPLIED]: handleFillAppliedEvent,
  [EVENT.STRATEGY_PAUSED]: handleStrategyPausedEvent,
  [EVENT.EXECUTION_UNOWNED_ORDER]: handleExecutionSafetyEvent,
  [EVENT.EXECUTION_INVALID_FILL]: handleExecutionSafetyEvent,
  [EVENT.EXECUTION_ACCOUNTING_FAILED]: handleExecutionSafetyEvent,
})


function isIgnoredJournalRecoveryEvent({
     name,
    payload 
  }) {
  if (Object.values(EVENT).includes(name)) {
    return false
  }
  if (
    (payload.source === "harvester" || payload.source === undefined) &&
    !IGNORABLE_HARVESTER_EVENTS.has(name)
  ) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.JOURNAL_RECOVERY_INVALID,
      message: `unknown Harvester recovery event: ${name}`,
    })
  }
  return true
}


function prepareJournalRecoveryRecord({ record, payload, name, state }) {
  const data = requireObject({
    value: payload.data,
    field: `${name} data`,
  })
  const { fileName: recordFileName } = record.position ?? {}
  const fileName = requireString({
    value: recordFileName,
    field: "Journal record position.fileName",
  })
  const session = getOrCreateProjectionSession({
    state,
    fileName,
  })
  if (session.stoppedOutcome !== undefined) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.JOURNAL_RECOVERY_INVALID,
      message: "Journal session contains recognized events after harvester.stopped",
    })
  }
  if (handleSessionLifecycleEvent({
     name,
    data,
    session 
  })) {
    return undefined
  }
  if (session.closingSnapshotCount > 0) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.JOURNAL_RECOVERY_INVALID,
      message: "Journal session contains recognized events after its closing account snapshot",
    })
  }
  if (TRADING_ACTIVITY_EVENTS.has(name)) {
    session.hasTradingActivity = true
  }
  return {
     data,
    fileName,
    session 
  }
}


function dispatchJournalRecoveryEvent({ data, name, fileName, sequence, session, state, strategyProjectionAdapters }) {
  if (name === EVENT.RECOVERY_COMPLETED) {
    strategyProjectionAdapters.handleRecoveryCompletedEvent({ data, sequence, state })
    return
  }
  if (name === EVENT.RECOVERY_NOT_COMPLETED) {
    strategyProjectionAdapters.handleRecoveryNotCompletedEvent({ data, sequence, state })
    return
  }
  const handler = JOURNAL_EVENT_HANDLERS[name]
  if (handler) {
    handler({
      data,
      name,
      fileName,
      sequence,
      session,
      state,
    })
    return
  }
  if (SAFETY_BLOCKER_EVENTS.has(name)) {
    handleExecutionSafetyEvent({
      data,
      name,
      sequence,
      state,
    })
  }
}


function processJournalRecoveryRecord({ record, sequence, state, strategyProjectionAdapters }) {
  const payload = requireObject({
    value: record?.payload,
    field: "Journal record payload",
  })
  const { name } = payload
  if (typeof name !== "string") {
    throw new TypeError("Journal event name must be a string")
  }
  if (isIgnoredJournalRecoveryEvent({
     name,
    payload 
  })) {
    return
  }
  const context = prepareJournalRecoveryRecord({
     record,
    payload,
    name,
    state 
  })
  if (context) {
    dispatchJournalRecoveryEvent({
      ...context,
      name,
      sequence,
      state,
      strategyProjectionAdapters,
    })
  }
}


function assertFullyFilledSellOutcomesResolved({ state, strategyProjectionAdapters }) {
  strategyProjectionAdapters.assertRecoveryProjectionComplete({ state })
}


function createJournalRecoveryProjectionData({ state, strategyProjectionAdapters }) {
  const sessions = [...state.sessionsByFile.values()].map((session) => Object.freeze({
    ...session,
    uncleanTradingShutdown: (session.tradingEnabled || session.hasTradingActivity) && (
      !session.tradingEnabled ||
      session.stoppedOutcome !== "success" ||
      !session.hasCompleteClosingSnapshot
    ),
  }))
  const orders = [...state.ordersByClientId.values()].map((order) => Object.freeze({
    ...order,
    fillIds: Object.freeze([...order.fillIds]),
    requiresFillHistoryReconciliation: order.cancellationExecutedQuantity !== undefined &&
      compareDecimal({
        left: order.cancellationExecutedQuantity,
        right: order.cumulativeFillQuantity,
      }) !== 0,
  }))
  const fills = [...state.fillsById.values()].map(({
     fill,
    sequence 
  }) => Object.freeze({
    ...fill,
    sequence,
    commissions: Object.freeze(fill.commissions.map((commission) => Object.freeze({ ...commission }))),
  }))
  const strategyProjection = strategyProjectionAdapters.createRecoveryProjection({ state })
  const recoveryCycles = strategyProjection.recoveryCycles
  const pausedMarkets = [...state.pausedMarkets].map(([symbol, reason]) => Object.freeze({
     symbol,
reason 
  }))
  const requiresExchangeReconciliation = orders.some((order) => order.requiresExchangeReconciliation) ||
    fills.length > 0 || recoveryCycles.length > 0 ||
    sessions.some((session) => session.tradingEnabled || session.uncleanTradingShutdown)

  return Object.freeze({
    orders: Object.freeze(orders),
    fills: Object.freeze(fills),
    recoveryCycles: Object.freeze(recoveryCycles),
    recoveryCycleEvaluations: strategyProjection.recoveryCycleEvaluations,
    pausedMarkets: Object.freeze(pausedMarkets),
    stickySafetyBlockers: Object.freeze(state.stickySafetyBlockers),
    sessions: Object.freeze(sessions),
    accountSnapshots: Object.freeze(state.accountSnapshots),
    openOrderSnapshots: Object.freeze(state.openOrderSnapshots),
    requiresExchangeReconciliation,
  })
}


/**
 * Build a strict, immutable replay projection from validated Journal records.
 * This does not open the trading gate: every projected order still requires
 * canonical exchange reconciliation before it can be restored as actionable.
 */
export function projectHarvesterJournalRecovery({
     records,
    validateStrategySubmissionOwnership,
    isStrategyManagedSellOrder,
    strategyProjectionAdapters,
  } = {}) {
  try {
    if (!Array.isArray(records)) {
      throw new TypeError("Harvester Journal recovery records must be an array")
    }
    if (!strategyProjectionAdapters ||
        typeof strategyProjectionAdapters.onFillApplied !== "function" ||
        typeof strategyProjectionAdapters.handleRecoveryCompletedEvent !== "function" ||
        typeof strategyProjectionAdapters.handleRecoveryNotCompletedEvent !== "function" ||
        typeof strategyProjectionAdapters.assertRecoveryProjectionComplete !== "function" ||
        typeof strategyProjectionAdapters.createRecoveryProjection !== "function") {
      throw new TypeError("Harvester Journal recovery requires complete strategy-owned projection adapters")
    }
    const state = createProjectionState({
      validateStrategySubmissionOwnership,
      isStrategyManagedSellOrder,
      strategyProjectionAdapters,
    })
    for (const [sequence, record] of records.entries()) {
      processJournalRecoveryRecord({
        record,
        sequence,
        state,
        strategyProjectionAdapters,
      })
    }
    assertFullyFilledSellOutcomesResolved({ state, strategyProjectionAdapters })
    return toResult({
     data: createJournalRecoveryProjectionData({ state, strategyProjectionAdapters }) 
  })
  } catch (error) {
    if (error?.name === "ConservativeRecoveryCycleProjectionError") {
      return toResult({
        error: new JournalProjectionError({
          code: JOURNAL_PROJECTION_ERROR_CODES.RECOVERY_CYCLE_INVALID,
          message: error.message,
          cause: error,
        }),
      })
    }
    return toResult({ error })
  }
}
