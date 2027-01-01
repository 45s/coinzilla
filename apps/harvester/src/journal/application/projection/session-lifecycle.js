import { JournalProjectionError, JOURNAL_PROJECTION_ERROR_CODES } from "../journal-projection-error.js"
import { requireString } from "./projection-primitives.js"
import { EVENT } from "./event-contracts.js"


export function createProjectionState({ validateStrategySubmissionOwnership, isStrategyManagedSellOrder, strategyProjectionAdapters } = {}) {
  return {
    validateStrategySubmissionOwnership,
    isStrategyManagedSellOrder,
    strategyProjectionAdapters,
    strategyProjectionState: new Map(),
    ordersByClientId: new Map(),
    clientIdByBrokerId: new Map(),
    fillsById: new Map(),
    tradeIdBySymbol: new Map(),
    pausedMarkets: new Map(),
    stickySafetyBlockers: [],
    sessionsByFile: new Map(),
    accountSnapshots: [],
    openOrderSnapshots: [],
  }
}


export function getOrCreateProjectionSession({ state, fileName }) {
  const existingSession = state.sessionsByFile.get(fileName)
  if (existingSession) {
    return existingSession
  }
  const session = {
    fileName,
    started: false,
    tradingEnabled: false,
    strategyMode: undefined,
    hasTradingActivity: false,
    stoppedOutcome: undefined,
    hasCompleteClosingSnapshot: false,
    closingSnapshotCount: 0,
    lastAccountSnapshotSourceTime: undefined,
    lastOpenOrdersObservedAt: undefined,
  }
  state.sessionsByFile.set(fileName, session)
  return session
}


export function handleSessionLifecycleEvent({ name, data, session }) {
  if (name === EVENT.STARTED) {
    if (session.started) {
      throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.SESSION_LIFECYCLE_INVALID,
      message: "Journal session contains multiple started events",
    })
    }
    if (typeof data.tradingEnabled !== "boolean") {
      throw new TypeError("harvester.started tradingEnabled must be boolean")
    }
    if (data.strategyMode !== undefined &&
        (typeof data.strategyMode !== "string" || !data.strategyMode.trim())) {
      throw new TypeError("harvester.started strategyMode must be a non-empty string when supplied")
    }
    session.started = true
    session.tradingEnabled = data.tradingEnabled
    session.strategyMode = data.strategyMode
    return true
  }
  if (name === EVENT.STOPPED) {
    if (!session.started) {
      throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.SESSION_LIFECYCLE_INVALID,
      message: "harvester.stopped has no preceding harvester.started event",
    })
    }
    if (!["success", "failed"].includes(data.outcome)) {
      throw new TypeError("harvester.stopped outcome must be success or failed")
    }
    requireString({ value: data.reason,
field: "harvester.stopped reason" })
    session.stoppedOutcome = data.outcome
    return true
  }
  return false
}
