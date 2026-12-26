import { toResult } from "@coinzilla/utils"
import { createOperationalStateIntegrityError } from "./operational-state-integrity-error.js"
import { projectHarvesterJournalRecovery } from "../journal/project-harvester-journal-recovery.js"
import { EVENT, mapFact } from "./map-operational-state-fact.js"

function requireRecord({ record,
  index }) {
  if (!record || typeof record !== "object" || Array.isArray(record) ||
      typeof record.factId !== "string" || !record.factId.trim() ||
      typeof record.factType !== "string" || !record.factType.trim() ||
      typeof record.runtimeSessionId !== "string" || !record.runtimeSessionId.trim() ||
      typeof record.sequence !== "string" || !/^(0|[1-9][0-9]*)$/.test(record.sequence) ||
      !record.data || typeof record.data !== "object" || Array.isArray(record.data)) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_COMMITTED_ENVELOPE_INVALID",
message: `Operational State Store record ${index} has an invalid committed envelope`,
context: { index } })
  }
  return record
}

function makeEventRecord({ sessionId,
  lineNumber,
  name,
  data }) {
  return {
    position: { fileName: sessionId,
lineNumber },
    payload: { source: "harvester",
name,
data },
  }
}


/**
 * Project the application-owned durable stream into the existing canonical
 * recovery reducer. The Journal is not read or trusted here: this adapter
 * translates verified Operational State Store records into the reducer's domain-event vocabulary.
 *
 * This is a candidate projection only. It never performs broker reads, mutates
 * orders, or opens the trading-readiness gate. Exchange and history completeness
 * remain mandatory independent reconciliation steps.
 *
 * @param {object} options
 * @param {object[]} options.records Verified, globally ordered Operational State Store record records.
 * @returns {object} Candidate recovery projection.
 */
const TRADING_FACT_TYPES = new Set([
  "ACCOUNT_SNAPSHOT_CAPTURED",
  "ACCOUNT_OPEN_ORDERS_CAPTURED",
  "ORDER_SUBMISSION_INTENT",
  "ORDER_SUBMISSION_OUTCOME",
  "ORDER_CANCELLATION_INTENT",
  "ORDER_CANCELLATION_OUTCOME",
  "EXECUTION_FILL_APPLIED",
])

function createOperationalProjectionState({ strategyProjectors = [] } = {}) {
  return {
    configurationBaselines: new Map(),
    sessions: new Map(),
    seenFactIds: new Set(),
    strategyPauses: new Map(),
    activeBlockers: new Map(),
    marketHistoryCoverage: [],
    marketHistoryCoverageBySymbol: new Map(),
    orderIntents: new Map(),
    cancellationIntents: new Map(),
    orderSubmissionOutcomes: [],
    orderCancellationOutcomes: [],
    strategyStates: new Map(strategyProjectors.map((projector) => [
      projector.strategyId,
      projector.createState(),
    ])),
    previousSequence: -1n,
  }
}



function handleConfigurationBaselineFact({ record,
  state }) {
  const { fingerprint,
    strategyName,
    markets,
    schemaVersion } = record.data
  if (
    schemaVersion !== 1 ||
    typeof fingerprint !== "string" ||
    !/^[a-f0-9]{64}$/.test(fingerprint) ||
    typeof strategyName !== "string" ||
    !strategyName.trim() ||
    !Array.isArray(markets) ||
    markets.length === 0 ||
    markets.some((symbol) => typeof symbol !== "string" || !/^[A-Z0-9]{3,30}$/.test(symbol))
  ) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_CONFIGURATION_BASELINE_INVALID",
message: "Durable configuration baseline is malformed" })
  }
  const baseline = { strategyName,
markets }
  const existing = state.configurationBaselines.get(fingerprint)
  if (existing && JSON.stringify(existing) !== JSON.stringify(baseline)) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_CONFIGURATION_FINGERPRINT_CONFLICT",
message: "Configuration fingerprint was reused with conflicting strategy metadata" })
  }
  state.configurationBaselines.set(fingerprint, baseline)
}

function handleProcessStartedFact({ record,
  sequence,
  state }) {
  if (state.sessions.has(record.runtimeSessionId)) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_DUPLICATE_PROCESS_START",
message: "Runtime session has multiple PROCESS_STARTED facts" })
  }
  const baseline = state.configurationBaselines.get(record.data.configurationFingerprint)
  if (
    !baseline ||
    baseline.strategyName !== record.data.strategyName ||
    JSON.stringify(baseline.markets) !== JSON.stringify(record.data.markets) ||
    typeof record.data.tradingEnabled !== "boolean"
  ) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_PROCESS_START_BASELINE_MISSING",
message: "Process-start fact does not match a preceding durable configuration baseline" })
  }
  state.sessions.set(record.runtimeSessionId, {
    sessionId: record.runtimeSessionId,
    startedSequence: sequence,
    tradingEnabled: record.data.tradingEnabled,
    facts: [],
    stopped: false,
  })
}

function requireKnownOperationalSession({ record,
  state,
  context }) {
  const session = state.sessions.get(record.runtimeSessionId)
  if (!session) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_UNKNOWN_PROCESS_SESSION",
message: `${context} is not associated with a known process session`,
context: { context } })
  }
  return session
}

function requireActiveOperationalSession({ record,
  state,
  context }) {
  const session = state.sessions.get(record.runtimeSessionId)
  if (!session || session.stopped) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_INACTIVE_PROCESS_SESSION",
message: `${context} is outside an active process session`,
context: { context } })
  }
  return session
}

function handleProcessStoppedFact({ record,
  sequence,
  state }) {
  const session = state.sessions.get(record.runtimeSessionId)
  if (!session || session.stopped) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_PROCESS_STOP_WITHOUT_START",
message: "Process-stop fact has no unique preceding process-start fact" })
  }
  session.stopped = true
  session.stop = record.data
  session.stopSequence = sequence
}

function handleMarketHistoryCoverageFact({ record,
  state }) {
  requireActiveOperationalSession({
    record,
    state,
    context: "Market-history coverage fact",
  })
  const previousCoverage = state.marketHistoryCoverageBySymbol.get(record.data.symbol)
  if (
    previousCoverage &&
    (
      record.data.coveredFromTime > previousCoverage.coveredFromTime ||
      record.data.verifiedAt < previousCoverage.verifiedAt
    )
  ) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_HISTORY_COVERAGE_REGRESSION",
message: "Market-history coverage facts must be monotonic and may never narrow a previously verified history window" })
  }
  const coverage = Object.freeze({
    ...record.data,
    factId: record.factId,
    sequence: record.sequence,
  })
  state.marketHistoryCoverageBySymbol.set(record.data.symbol, coverage)
  state.marketHistoryCoverage.push(coverage)
}

function handleSafetyBlockerRaisedFact({ record,
  state }) {
  requireActiveOperationalSession({
    record,
    state,
    context: "Safety-blocker fact",
  })
  if (state.activeBlockers.has(record.data.blockerId)) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_DUPLICATE_ACTIVE_BLOCKER",
message: "Safety blocker was raised more than once without an intervening resolution" })
  }
  state.activeBlockers.set(record.data.blockerId, {
    ...record.data,
    sequence: record.sequence,
  })
}

function hasStructuredOperatorActionMetadata(data) {
  return [
    data.operatorId,
    data.operatorAuthMethod,
    data.actionId,
    data.resolutionReason,
    data.actionBlockerIds,
  ].some((value) => value !== undefined)
}

function validateSafetyBlockerResolutionOwnership({ raisedBlocker,
  resolution,
  strategyProjectors = [] }) {
  const owners = strategyProjectors.filter((projector) =>
    projector.ownsSafetyBlocker?.({ raisedBlocker }) === true
  )
  if (owners.length > 1) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_MULTIPLE_BLOCKER_OWNERS",
message: "Safety blocker is claimed by multiple strategy projection owners" })
  }
  if (owners.length === 1) {
    const accepted = owners[0].validateSafetyBlockerResolution?.({
      raisedBlocker,
      resolution,
    })
    if (accepted !== true) {
      throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_BLOCKER_RESOLUTION_UNVALIDATED",
message: "Strategy-owned safety blocker resolution was not validated by its owner" })
    }
    return
  }
  if (raisedBlocker.scope === "ACCOUNT") {
    if (raisedBlocker.producer !== "USER_DATA_EVENT_HANDLER" ||
        resolution.resolution !== "OPERATOR_ACTION" ||
        !hasStructuredOperatorActionMetadata(resolution)) {
      throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_OPERATOR_ACTION_METADATA_REQUIRED",
message: "Account-wide user-data blockers require structured operator-action resolution metadata" })
    }
    return
  }
  if (resolution.resolution === "OPERATOR_ACTION") {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_OPERATOR_ACTION_SCOPE_INVALID",
message: "Operator-action resolution is restricted to account-wide user-data blockers" })
  }
}


function handleSafetyBlockerResolvedFact({ record,
  state,
  strategyProjectors = [] }) {
  requireKnownOperationalSession({
    record,
    state,
    context: "Safety-blocker resolution",
  })
  const raisedBlocker = state.activeBlockers.get(record.data.blockerId)
  if (!raisedBlocker) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_BLOCKER_RESOLUTION_WITHOUT_RAISE",
message: "Safety blocker resolution has no preceding active raised fact" })
  }
  validateSafetyBlockerResolutionOwnership({
    raisedBlocker,
    resolution: record.data,
    strategyProjectors,
  })
  if (
    raisedBlocker.evidenceDigest === record.data.evidenceDigest ||
    (
      record.data.resolution === "AUTHORITATIVE_RECONCILIATION" &&
      !record.data.resolvedBy.startsWith("reconciliation:")
    ) ||
    (
      record.data.resolution === "OPERATOR_ACTION" &&
      !record.data.resolvedBy.startsWith("operator:")
    )
  ) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_BLOCKER_RESOLUTION_EVIDENCE_INVALID",
message: "Safety blocker resolution does not carry independent evidence and an explicit resolver identity" })
  }
  state.activeBlockers.delete(record.data.blockerId)
}

function handleOperatorControlFact({ record,
  state,
  controlName }) {
  requireActiveOperationalSession({
    record,
    state,
    context: `Operator ${controlName} fact`,
  })
}

function handleStrategyMarketPausedFact({ record,
  state }) {
  requireActiveOperationalSession({
    record,
    state,
    context: "Strategy pause fact",
  })
  state.strategyPauses.set(record.data.symbol, {
    reason: record.data.reason,
    sequence: record.sequence,
  })
}

function handleStrategyMarketResumedFact({ record,
  state }) {
  requireActiveOperationalSession({
    record,
    state,
    context: "Strategy resume fact",
  })
  state.strategyPauses.delete(record.data.symbol)
}

function projectStrategyRecord({ record,
  state,
  strategyProjectors = [] }) {
  let handled = false
  for (const projector of strategyProjectors) {
    const strategyState = state.strategyStates.get(projector.strategyId)
    const projected = projector.projectRecord?.({
      record,
      projectionState: state,
      strategyState,
    })
    if (projected === true) {
      if (handled) {
        throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_MULTIPLE_FACT_OWNERS",
message: `Operational State fact ${record.factType} was claimed by multiple strategy projection owners`,
context: { factType: record.factType } })
      }
      handled = true
    }
  }
  return handled
}

function projectSubmissionOutcomeFact({ record,
  state }) {
  state.orderSubmissionOutcomes.push(Object.freeze({
    ...record.data,
    factId: record.factId,
    sequence: record.sequence,
  }))
}

function projectCancellationOutcomeFact({ record,
  state }) {
  state.orderCancellationOutcomes.push(Object.freeze({
    ...record.data,
    factId: record.factId,
    sequence: record.sequence,
  }))
}

function handleTradingOperationalFact({ record,
  state,
  strategyProjectors = [] }) {
  const session = requireActiveOperationalSession({
    record,
    state,
    context: `Durable trading fact ${record.factType}`,
  })
  const strategyFactSupported = !TRADING_FACT_TYPES.has(record.factType) &&
    strategyProjectors.some((projector) =>
      projector.supportsFactType?.(record.factType) === true
    )
  if (!TRADING_FACT_TYPES.has(record.factType) && !strategyFactSupported) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_PROJECTION_TYPE_UNSUPPORTED",
message: `Unsupported Operational State Store projection type: ${record.factType}`,
context: { factType: record.factType } })
  }
  if (record.factType === "ORDER_SUBMISSION_OUTCOME") {
    projectSubmissionOutcomeFact({ record,
      state })
  }
  if (record.factType === "ORDER_CANCELLATION_OUTCOME") {
    projectCancellationOutcomeFact({ record,
      state })
  }
  const handledByStrategy = projectStrategyRecord({
    record,
    state,
    strategyProjectors,
  })
  if (record.factType === "ORDER_SUBMISSION_INTENT" && !handledByStrategy) {
    state.orderIntents.set(record.data.clientOrderId, record.data)
  }
  if (strategyFactSupported && !handledByStrategy) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_OWNER_PROJECTION_MISSING",
message: `Strategy-owned Operational State fact was not projected by its owner: ${record.factType}`,
context: { factType: record.factType } })
  }
  session.facts.push(record)
}



const FACT_RECORD_HANDLERS = Object.freeze({
  CONFIGURATION_BASELINE: handleConfigurationBaselineFact,
  PROCESS_STARTED: handleProcessStartedFact,
  PROCESS_STOPPED: handleProcessStoppedFact,
  MARKET_HISTORY_COVERAGE_CONFIRMED: handleMarketHistoryCoverageFact,
  SAFETY_BLOCKER_RAISED: handleSafetyBlockerRaisedFact,
  SAFETY_BLOCKER_RESOLVED: handleSafetyBlockerResolvedFact,
  OPERATOR_MARKET_PAUSED: (context) => handleOperatorControlFact({
    ...context,
    controlName: "pause",
  }),
  OPERATOR_MARKET_RESUMED: (context) => handleOperatorControlFact({
    ...context,
    controlName: "resume",
  }),
  OPERATOR_ALL_BUYS_PAUSED: (context) => handleOperatorControlFact({
    ...context,
    controlName: "global BUY pause",
  }),
  OPERATOR_ALL_BUYS_RESUMED: (context) => handleOperatorControlFact({
    ...context,
    controlName: "global BUY resume",
  }),
  OPERATOR_MARKET_BUYS_PAUSED: (context) => handleOperatorControlFact({
    ...context,
    controlName: "market BUY pause",
  }),
  OPERATOR_MARKET_BUYS_RESUMED: (context) => handleOperatorControlFact({
    ...context,
    controlName: "market BUY resume",
  }),
  STRATEGY_MARKET_PAUSED: handleStrategyMarketPausedFact,
  STRATEGY_MARKET_RESUMED: handleStrategyMarketResumedFact,
})

function processOperationalStateRecord({ rawRecord,
  index,
  state,
  strategyProjectors = [] }) {
  const record = requireRecord({ record: rawRecord,
index })
  const sequence = BigInt(record.sequence)
  if (sequence <= state.previousSequence) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_SEQUENCE_NOT_INCREASING",
message: "Operational State Store record sequence must be strictly increasing" })
  }
  state.previousSequence = sequence
  if (state.seenFactIds.has(record.factId)) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_DUPLICATE_FACT_ID",
message: `Operational State Store record stream contains duplicate factId ${record.factId}`,
context: { factId: record.factId } })
  }
  state.seenFactIds.add(record.factId)
  if (record.factType === "LEDGER_INITIALIZED") {
    return
  }
  const handler = FACT_RECORD_HANDLERS[record.factType]
  if (handler) {
    handler({ record,
sequence,
state,
strategyProjectors })
    return
  }
  handleTradingOperationalFact({ record,
state,
strategyProjectors })
}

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

function createSyntheticJournalRecords({ state,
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



function createOperationalProjectionResult({ projected,
  state,
  strategyProjectors = [] }) {
  const strategyProjection = {}
  for (const projector of strategyProjectors) {
    const strategyState = state.strategyStates.get(projector.strategyId)
    const projectedData = projector.createProjection?.({
      projected,
      strategyState,
    }) ?? {}
    for (const [key, value] of Object.entries(projectedData)) {
      if (Object.hasOwn(strategyProjection, key)) {
        throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_PROJECTION_FIELD_CONFLICT",
message: `Multiple strategy projectors attempted to publish projection field: ${key}`,
context: { field: key } })
      }
      strategyProjection[key] = value
    }
  }
  const stickySafetyBlockers = Object.freeze([...state.activeBlockers.values()].map((blocker) =>
    Object.freeze({
      ...blocker,
      scope: blocker.scope,
    })
  ))
  const pausedMarkets = Object.freeze([...state.strategyPauses].map(([symbol, pause]) =>
    Object.freeze({
      symbol,
      reason: pause.reason,
    })
  ))
  return toResult({
    data: Object.freeze({
      ...projected.data,
      ...strategyProjection,
      orderSubmissionOutcomes: Object.freeze(state.orderSubmissionOutcomes),
      orderCancellationOutcomes: Object.freeze(state.orderCancellationOutcomes),
      source: "DURABLE_FACTS",
      candidateOnly: true,
      restorationEnabled: false,
      requiresExchangeReconciliation: true,
      historyCoverageComplete: false,
      marketHistoryCoverage: Object.freeze(state.marketHistoryCoverage),
      pausedMarkets,
      stickySafetyBlockers,
      sessions: projected.data.sessions,
    }),
  })
}





/**
 * Project the application-owned durable stream into the existing canonical
 * recovery reducer. The Journal is not read or trusted here: this adapter
 * translates verified Operational State Store records into the reducer's domain-event vocabulary.
 *
 * This is a candidate projection only. It never performs broker reads, mutates
 * orders, or opens the trading-readiness gate. Exchange and history completeness
 * remain mandatory independent reconciliation steps.
 *
 * @param {object} options
 * @param {object[]} options.records Verified, globally ordered Operational State Store record records.
 * @returns {object} Candidate recovery projection.
 */
export function projectHarvesterOperationalState({ records,
  strategyProjectors = [],
  validateStrategySubmissionOwnership } = {}) {
  try {
    if (!Array.isArray(records)) {
      throw new TypeError("Operational State Store projection requires a verified records array")
    }
    const strategyIds = strategyProjectors.map((projector) => projector.strategyId)
    if (strategyIds.some((strategyId) => typeof strategyId !== "string" || !strategyId.trim()) ||
        new Set(strategyIds).size !== strategyIds.length ||
        strategyProjectors.some((projector) => typeof projector.createState !== "function")) {
      throw new TypeError("Operational State Store projection requires unique strategy-owned projector contracts")
    }
    const state = createOperationalProjectionState({ strategyProjectors })
    for (const [index, rawRecord] of records.entries()) {
      processOperationalStateRecord({ rawRecord,
index,
state,
strategyProjectors })
    }
    const syntheticRecords = createSyntheticJournalRecords({ state,
strategyProjectors })
    const projected = projectHarvesterJournalRecovery({
      records: syntheticRecords,
      validateStrategySubmissionOwnership,
    })
    if (projected?.ok !== true) {
      return projected
    }
    return createOperationalProjectionResult({ projected,
state,
strategyProjectors })
  } catch (error) {
    return toResult({ error })
  }
}
