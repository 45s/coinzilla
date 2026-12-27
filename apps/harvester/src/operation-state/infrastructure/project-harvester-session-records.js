/**
 * Builds deterministic synthetic journal records from projected operational sessions.
 */
import { EVENT, mapFact } from "./map-operational-state-fact.js"
import { makeEventRecord } from "./project-harvester-facts.js"

function sortSessionsByStartedSequence({ sessions }) {
  const orderedSessions = []
  for (const session of sessions) {
    let insertionIndex = orderedSessions.length
    while (
      insertionIndex > 0 &&
      orderedSessions[insertionIndex - 1].startedSequence > session.startedSequence
    ) {
      insertionIndex -= 1
    }
    orderedSessions.splice(insertionIndex, 0, session)
  }
  return orderedSessions
}

function emitSessionPreflight({ session,
  emit }) {
  const preflight = session.facts.filter((record) =>
    (
      record.factType === "ACCOUNT_SNAPSHOT_CAPTURED" ||
      record.factType === "ACCOUNT_OPEN_ORDERS_CAPTURED"
    ) && record.data.phase === "PREFLIGHT"
  )
  const remaining = session.facts.filter((record) => !preflight.includes(record))
  for (const record of preflight) {
    const name = record.factType === "ACCOUNT_SNAPSHOT_CAPTURED"
      ? EVENT.ACCOUNT_SNAPSHOT
      : EVENT.ACCOUNT_OPEN_ORDERS
    emit({
      name,
      data: record.data,
    })
  }
  emit({
    name: EVENT.STARTED,
    data: { tradingEnabled: session.tradingEnabled },
  })
  return remaining
}

function emitLatestSessionState({ session,
  latestSession,
  state,
  emit }) {
  if (session !== latestSession) {
    return
  }
  for (const [symbol, pause] of state.strategyPauses) {
    emit({
      name: EVENT.STRATEGY_PAUSED,
      data: {
        symbol,
        reason: pause.reason,
      },
    })
  }
  for (const blocker of state.activeBlockers.values()) {
    emit({
      name: EVENT.EXECUTION_ACCOUNTING_FAILED,
      data: {
        symbol: blocker.scope === "ACCOUNT" ? "ACCOUNT" : blocker.symbol,
        reason: blocker.reason,
      },
    })
  }
}

function createSessionSyntheticRecords({ session,
  latestSession,
  state,
  strategyProjectors = [] }) {
  const syntheticRecords = []
  let lineNumber = 0
  const emit = ({ name,
    data }) => {
    syntheticRecords.push(makeEventRecord({
      sessionId: session.sessionId,
      lineNumber,
      name,
      data,
    }))
    lineNumber += 1
  }
  const remaining = emitSessionPreflight({
    session,
    emit,
  })
  emitLatestSessionState({
    session,
    latestSession,
    state,
    emit,
  })
  for (const record of remaining) {
    if (strategyProjectors.some((projector) =>
      projector.isOwnedOperationalRecord?.({
        record,
        orderIntents: state.orderIntents,
      }) === true
    )) {
      continue
    }
    const events = mapFact({
      record,
      orderIntents: state.orderIntents,
      cancellationIntents: state.cancellationIntents,
      strategyProjectors,
    })
    for (const event of events) {
      emit({
        name: event.name,
        data: event.data,
      })
    }
  }
  if (session.stop) {
    emit({
      name: EVENT.STOPPED,
      data: {
        outcome: session.stop.clean ? "success" : "failed",
        reason: session.stop.reason,
      },
    })
  }
  return syntheticRecords
}

export function createSyntheticJournalRecords({ state,
  strategyProjectors = [] }) {
  const sessions = sortSessionsByStartedSequence({ sessions: [...state.sessions.values()] })
  const latestSession = sessions[sessions.length - 1]
  const syntheticRecords = []
  for (const session of sessions) {
    syntheticRecords.push(...createSessionSyntheticRecords({
      session,
      latestSession,
      state,
      strategyProjectors,
    }))
  }
  return syntheticRecords
}
