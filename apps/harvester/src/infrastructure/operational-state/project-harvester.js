import { toResult } from "@coinzilla/utils"
import { StrategyId, normalizeStrategyId } from "../../shared/domain/strategy-ids.js"
import { projectHarvesterJournalRecovery } from "../journal/project-harvester-journal-recovery.js"

function isLegacyPositionReducerStrategyId(strategyId) {
  try {
    return normalizeStrategyId({ strategyId }) === StrategyId.LEGACY_POSITION_REDUCER
  } catch {
    return false
  }
}

const EVENT = Object.freeze({
  STARTED: "harvester.started",
  STOPPED: "harvester.stopped",
  ACCOUNT_SNAPSHOT: "account.snapshot_captured",
  ACCOUNT_OPEN_ORDERS: "account.open_orders_captured",
  SUBMISSION_REQUESTED: "order.submission_requested",
  SUBMITTED: "order.submitted",
  SUBMISSION_FAILED: "order.submission_failed",
  CANCEL_REQUESTED: "order.cancel_requested",
  CANCELLED: "order.cancelled",
  CANCEL_FAILED: "order.cancel_failed",
  FILL_APPLIED: "execution.fill_applied",
  RECOVERY_COMPLETED: "recovery.cycle_completed",
  RECOVERY_NOT_COMPLETED: "recovery.cycle_not_completed",
  STRATEGY_PAUSED: "strategy.paused",
  EXECUTION_ACCOUNTING_FAILED: "execution.accounting_failed",
})

const CANCELLATION_FAILURE_OUTCOMES = new Map([
  ["NOT_CANCELED", "NOT_CANCELED"],
  ["NOT_REGISTERED", "NOT_REGISTERED"],
  ["NOT_SENT", "NOT_CANCELED"],
  ["UNCONFIRMED", "UNCONFIRMED"],
  ["OUTCOME_UNKNOWN", "UNCONFIRMED"],
  ["UNKNOWN", "UNCONFIRMED"],
  ["FILLED", "UNCONFIRMED"],
  ["REJECTED", "UNCONFIRMED"],
  ["EXPIRED", "UNCONFIRMED"],
])

function requireRecord({ record, index }) {
  if (!record || typeof record !== "object" || Array.isArray(record) ||
      typeof record.factId !== "string" || !record.factId.trim() ||
      typeof record.factType !== "string" || !record.factType.trim() ||
      typeof record.runtimeSessionId !== "string" || !record.runtimeSessionId.trim() ||
      typeof record.sequence !== "string" || !/^(0|[1-9][0-9]*)$/.test(record.sequence) ||
      !record.data || typeof record.data !== "object" || Array.isArray(record.data)) {
    throw new TypeError(`Operational State Store record record ${  index  } has an invalid committed envelope`)
  }
  return record
}

function requireSafeSequence({ sequence, factId }) {
  const numericSequence = Number(sequence)
  if (!Number.isSafeInteger(numericSequence) || numericSequence < 0 || String(numericSequence) !== sequence) {
    throw new RangeError(`Operational State record ${  factId  } exceeds the safe recovery sequence range`)
  }
  return numericSequence
}

function makeEventRecord({ sessionId, lineNumber, name, data }) {
  return {
    position: { fileName: sessionId,
lineNumber },
    payload: { source: "harvester",
name,
data },
  }
}

function mapFill({ data }) {
  return {
    fillId: data.fillId,
    tradeId: data.tradeId,
    brokerOrderId: data.brokerOrderId,
    ...(data.clientOrderId == null ? {} : { clientOrderId: data.clientOrderId }),
    ...(data.providerInstanceId === undefined ? {} : {
      providerInstanceId: data.providerInstanceId,
      providerType: data.providerType,
      accountId: data.accountId,
    }),
    symbol: data.symbol,
    side: data.side,
    price: data.price,
    quantity: data.quantity,
    quoteQuantity: data.quoteQuantity,
    liquidityRole: data.liquidityRole,
    ...(data.executedAt == null ? {} : { executedAt: data.executedAt }),
    commissionStatus: data.commissionStatus,
    commissions: data.commissions.map((commission) => ({
      amount: commission.amount,
      assetId: commission.assetId,
      asset: commission.assetCode,
      ...(commission.quoteValue == null ? {} : {
        quoteValue: {
          amount: commission.quoteValue.amount,
          assetId: commission.quoteValue.assetId,
          asset: commission.quoteValue.assetCode,
        },
      }),
    })),
  }
}

function assertIntentMatches({ intent, data, fields, context }) {
  for (const field of fields) {
    const expected = field === "strategyId" && intent[field] !== undefined
      ? normalizeStrategyId({ strategyId: intent[field] })
      : intent[field]
    const actual = field === "strategyId" && data[field] !== undefined
      ? normalizeStrategyId({ strategyId: data[field] })
      : data[field]
    if (expected !== actual) {
      throw new Error(`${context  } conflicts with its original durable order intent: ${  field}`)
    }
  }
}

function mapAccountSnapshotFact({ data }) {
  return [{ name: EVENT.ACCOUNT_SNAPSHOT,
data }]
}

function mapAccountOpenOrdersFact({ data }) {
  return [{ name: EVENT.ACCOUNT_OPEN_ORDERS,
data }]
}

function mapOrderSubmissionIntentFact({ data, orderIntents }) {
  orderIntents.set(data.clientOrderId, data)
  return [{
    name: EVENT.SUBMISSION_REQUESTED,
    data: {
      clientOrderId: data.clientOrderId,
      ...(data.providerInstanceId === undefined ? {} : {
        providerInstanceId: data.providerInstanceId,
        providerType: data.providerType,
        accountId: data.accountId,
      }),
      symbol: data.symbol,
      side: data.side,
      type: data.type,
      price: data.price,
      quantity: data.quantity,
      status: "PENDING",
      ...(data.strategyId === undefined ? {} : {
        strategyId: data.strategyId,
        positionId: data.positionId,
        cycleId: data.cycleId,
        purpose: data.purpose,
      }),
    },
  }]
}

function mapOrderSubmissionOutcomeFact({ data, orderIntents }) {
  const intent = orderIntents.get(data.clientOrderId)
  if (!intent) {
    throw new Error(`Durable submission outcome has no preceding intent: ${data.clientOrderId}`)
  }
  assertIntentMatches({
    intent,
    data,
    fields: ["providerInstanceId", "providerType", "accountId", "marketId", "venue", "symbol", "baseAssetId", "quoteAssetId", "side", "type", "price", "quantity", "purpose", "strategyId", "positionId", "cycleId"],
    context: "Durable submission outcome",
  })
  const immutableIntent = {
    clientOrderId: data.clientOrderId,
    ...(data.providerInstanceId === undefined ? {} : {
      providerInstanceId: data.providerInstanceId,
      providerType: data.providerType,
      accountId: data.accountId,
    }),
    symbol: data.symbol,
    side: data.side,
    type: data.type,
    price: data.price,
    quantity: data.quantity,
    ...(data.strategyId === undefined ? {} : {
      strategyId: data.strategyId,
      positionId: data.positionId,
      cycleId: data.cycleId,
      purpose: data.purpose,
    }),
  }
  if (data.outcome === "ACKNOWLEDGED") {
    return [{
      name: EVENT.SUBMITTED,
      data: {
        ...immutableIntent,
        brokerOrderId: data.brokerOrderId,
        status: data.status,
      },
    }]
  }
  return [{
    name: EVENT.SUBMISSION_FAILED,
    data: {
      ...immutableIntent,
      outcome: data.outcome,
    },
  }]
}

function mapOrderCancellationIntentFact({ data, orderIntents, cancellationIntents }) {
  const intent = orderIntents.get(data.clientOrderId)
  if (!intent) {
    throw new Error(`Durable cancellation intent has no preceding submission intent: ${data.clientOrderId}`)
  }
  assertIntentMatches({
    intent,
    data,
    fields: ["providerInstanceId", "providerType", "accountId", "marketId", "venue", "symbol", "baseAssetId", "quoteAssetId", "side", "type", "price", "quantity"],
    context: "Durable cancellation intent",
  })
  if (cancellationIntents.has(data.clientOrderId)) {
    throw new Error(`Durable cancellation intent was repeated before its prior outcome: ${data.clientOrderId}`)
  }
  cancellationIntents.set(data.clientOrderId, data)
  return [{
    name: EVENT.CANCEL_REQUESTED,
    data: {
      clientOrderId: data.clientOrderId,
      ...(data.providerInstanceId === undefined ? {} : {
        providerInstanceId: data.providerInstanceId,
        providerType: data.providerType,
        accountId: data.accountId,
      }),
      brokerOrderId: data.brokerOrderId,
      symbol: data.symbol,
      side: data.side,
      type: data.type,
      price: data.price,
      quantity: data.quantity,
      executedQuantity: data.executedQuantity,
      reason: data.reason,
      status: data.status,
    },
  }]
}

function mapOrderCancellationOutcomeFact({ data, orderIntents, cancellationIntents }) {
  const intent = orderIntents.get(data.clientOrderId)
  const cancellationIntent = cancellationIntents.get(data.clientOrderId)
  if (!intent || !cancellationIntent) {
    throw new Error(`Durable cancellation outcome has no preceding submission and cancellation intent: ${data.clientOrderId}`)
  }
  assertIntentMatches({
    intent,
    data,
    fields: ["providerInstanceId", "providerType", "accountId", "marketId", "venue", "symbol", "baseAssetId", "quoteAssetId", "side"],
    context: "Durable cancellation outcome",
  })
  if (cancellationIntent.reason !== data.reason || cancellationIntent.brokerOrderId !== data.brokerOrderId) {
    throw new Error("Durable cancellation outcome conflicts with its exact cancellation intent")
  }
  cancellationIntents.delete(data.clientOrderId)
  if (data.outcome === "CANCELED") {
    return [{
      name: EVENT.CANCELLED,
      data: {
        clientOrderId: data.clientOrderId,
        ...(data.providerInstanceId === undefined ? {} : {
          providerInstanceId: data.providerInstanceId,
          providerType: data.providerType,
          accountId: data.accountId,
        }),
        brokerOrderId: data.brokerOrderId,
        symbol: data.symbol,
        side: data.side,
        type: intent.type,
        price: intent.price,
        quantity: intent.quantity,
        status: "CANCELED",
        executedQuantity: data.executedQuantity,
      },
    }]
  }
  const outcome = CANCELLATION_FAILURE_OUTCOMES.get(data.outcome)
  if (!outcome) {
    throw new Error(`Unsupported durable cancellation outcome: ${data.outcome}`)
  }
  return [{
    name: EVENT.CANCEL_FAILED,
    data: {
      clientOrderId: data.clientOrderId,
      ...(data.providerInstanceId === undefined ? {} : {
        providerInstanceId: data.providerInstanceId,
        providerType: data.providerType,
        accountId: data.accountId,
      }),
      brokerOrderId: data.brokerOrderId,
      symbol: data.symbol,
      side: data.side,
      outcome,
    },
  }]
}

function mapExecutionFillFact({ data, orderIntents }) {
  const intent = data.clientOrderId == null ? undefined : orderIntents.get(data.clientOrderId)
  if (data.providerInstanceId !== undefined) {
    if (!intent) {
      throw new Error(`Provider-attributed execution fill has no preceding submission intent: ${data.clientOrderId}`)
    }
    assertIntentMatches({
      intent,
      data,
      fields: ["providerInstanceId", "providerType", "accountId", "marketId", "venue", "symbol", "baseAssetId", "quoteAssetId", "side"],
      context: "Execution fill",
    })
  }
  const ownership = isLegacyPositionReducerStrategyId(intent?.strategyId)
    ? {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        positionId: intent.positionId,
        cycleId: intent.cycleId,
        purpose: intent.purpose,
      }
    : {}
  return [{
    name: EVENT.FILL_APPLIED,
    data: {
      ...mapFill({ data }),
      ...ownership,
    },
  }]
}

function mapRecoveryCycleCompletedFact({ data }) {
  return [{
    name: EVENT.RECOVERY_COMPLETED,
    data: {
      symbol: data.symbol,
      marketId: data.marketId,
      freeQuantity: data.freeQuantity,
      keepQuantity: data.keepQuantity,
      minProfit: data.minProfit,
      realizedNetProfit: data.realizedNetProfit,
      sellOrderClientId: data.sellOrderClientId,
      sellOrderBrokerOrderId: data.sellOrderBrokerOrderId,
      ...(data.inventoryDisposition == null ? {} : { dust: data.inventoryDisposition }),
    },
  }]
}

function mapRecoveryCycleNotCompletedFact({ data }) {
  return [{
    name: EVENT.RECOVERY_NOT_COMPLETED,
    data: {
      symbol: data.symbol,
      marketId: data.marketId,
      sellOrderClientId: data.sellOrderClientId,
      sellOrderBrokerOrderId: data.sellOrderBrokerOrderId,
      outcome: data.outcome,
      reason: data.reason,
      realizedNetProfit: data.realizedNetProfit,
      activeQuantity: data.activeQuantity,
      keepQuantity: data.keepQuantity,
      minProfit: data.minProfit,
    },
  }]
}

const FACT_EVENT_MAPPERS = Object.freeze({
  ACCOUNT_SNAPSHOT_CAPTURED: mapAccountSnapshotFact,
  ACCOUNT_OPEN_ORDERS_CAPTURED: mapAccountOpenOrdersFact,
  ORDER_SUBMISSION_INTENT: mapOrderSubmissionIntentFact,
  ORDER_SUBMISSION_OUTCOME: mapOrderSubmissionOutcomeFact,
  ORDER_CANCELLATION_INTENT: mapOrderCancellationIntentFact,
  ORDER_CANCELLATION_OUTCOME: mapOrderCancellationOutcomeFact,
  EXECUTION_FILL_APPLIED: mapExecutionFillFact,
  RECOVERY_CYCLE_COMPLETED: mapRecoveryCycleCompletedFact,
  RECOVERY_CYCLE_NOT_COMPLETED: mapRecoveryCycleNotCompletedFact,
})

function mapFact({ record, orderIntents, cancellationIntents }) {
  const mapper = FACT_EVENT_MAPPERS[record.factType]
  if (!mapper) {
    return []
  }
  return mapper({
    data: record.data,
    orderIntents,
    cancellationIntents,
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
const TRADING_FACT_TYPES = new Set([
  "ACCOUNT_SNAPSHOT_CAPTURED",
  "ACCOUNT_OPEN_ORDERS_CAPTURED",
  "ORDER_SUBMISSION_INTENT",
  "ORDER_SUBMISSION_OUTCOME",
  "ORDER_CANCELLATION_INTENT",
  "ORDER_CANCELLATION_OUTCOME",
  "EXECUTION_FILL_APPLIED",
  "RECOVERY_CYCLE_COMPLETED",
  "RECOVERY_CYCLE_NOT_COMPLETED",
  "LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED",
  "RECOVERY_SELLER_MIXED_SELL_RECONCILED",
])

function createOperationalProjectionState({ createLegacyPositionReducerAccountingError } = {}) {
  return {
    createLegacyPositionReducerAccountingError,
    configurationBaselines: new Map(),
    sessions: new Map(),
    seenFactIds: new Set(),
    strategyPauses: new Map(),
    activeBlockers: new Map(),
    marketHistoryCoverage: [],
    marketHistoryCoverageBySymbol: new Map(),
    orderIntents: new Map(),
    cancellationIntents: new Map(),
    legacyPositionReducerOrdersByCycle: new Map(),
    legacyPositionReducerFillsByCycle: new Map(),
    reconciledLegacyPositionReducerSellOrderClientIds: new Set(),
    legacyPositionReducerMixedSellReconciliations: [],
    cycleFillIdsByMarket: new Map(),
    orderSubmissionOutcomes: [],
    orderCancellationOutcomes: [],
    recoveryCycleCompletedFacts: [],
    recoveryCycleNotCompletedFacts: [],
    previousSequence: -1n,
  }
}

function handleConfigurationBaselineFact({ record, state }) {
  const { fingerprint, strategyName, markets, schemaVersion } = record.data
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
    throw new TypeError("Durable configuration baseline is malformed")
  }
  const baseline = { strategyName,
markets }
  const existing = state.configurationBaselines.get(fingerprint)
  if (existing && JSON.stringify(existing) !== JSON.stringify(baseline)) {
    throw new Error("Configuration fingerprint was reused with conflicting strategy metadata")
  }
  state.configurationBaselines.set(fingerprint, baseline)
}

function handleProcessStartedFact({ record, sequence, state }) {
  if (state.sessions.has(record.runtimeSessionId)) {
    throw new Error("Runtime session has multiple PROCESS_STARTED facts")
  }
  const baseline = state.configurationBaselines.get(record.data.configurationFingerprint)
  if (
    !baseline ||
    baseline.strategyName !== record.data.strategyName ||
    JSON.stringify(baseline.markets) !== JSON.stringify(record.data.markets) ||
    typeof record.data.tradingEnabled !== "boolean"
  ) {
    throw new Error("Process-start fact does not match a preceding durable configuration baseline")
  }
  state.sessions.set(record.runtimeSessionId, {
    sessionId: record.runtimeSessionId,
    startedSequence: sequence,
    strategyMode: record.data.strategyName,
    tradingEnabled: record.data.tradingEnabled,
    facts: [],
    stopped: false,
  })
}

function requireKnownOperationalSession({ record, state, context }) {
  const session = state.sessions.get(record.runtimeSessionId)
  if (!session) {
    throw new Error(`${context} is not associated with a known process session`)
  }
  return session
}

function requireActiveOperationalSession({ record, state, context }) {
  const session = state.sessions.get(record.runtimeSessionId)
  if (!session || session.stopped) {
    throw new Error(`${context} is outside an active process session`)
  }
  return session
}

function handleProcessStoppedFact({ record, sequence, state }) {
  const session = state.sessions.get(record.runtimeSessionId)
  if (!session || session.stopped) {
    throw new Error("Process-stop fact has no unique preceding process-start fact")
  }
  session.stopped = true
  session.stop = record.data
  session.stopSequence = sequence
}

function handleMarketHistoryCoverageFact({ record, state }) {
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
    throw new Error("Market-history coverage facts must be monotonic and may never narrow a previously verified history window")
  }
  const coverage = Object.freeze({
    ...record.data,
    factId: record.factId,
    sequence: record.sequence,
  })
  state.marketHistoryCoverageBySymbol.set(record.data.symbol, coverage)
  state.marketHistoryCoverage.push(coverage)
}

function handleSafetyBlockerRaisedFact({ record, state }) {
  requireActiveOperationalSession({
    record,
    state,
    context: "Safety-blocker fact",
  })
  if (state.activeBlockers.has(record.data.blockerId)) {
    throw new Error("Safety blocker was raised more than once without an intervening resolution")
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


function validateStructuredLegacyPositionReducerStopResolution({
        raisedBlocker,
        resolution,
      }) {
  const validOperator = typeof resolution.operatorId === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._@-]{2,127}$/.test(resolution.operatorId) &&
    resolution.operatorAuthMethod === "OS_ACCOUNT"
  const validAction = typeof resolution.actionId === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._:@-]{7,127}$/.test(resolution.actionId) &&
    resolution.resolvedBy === `operator:${resolution.operatorId}:${resolution.actionId}`
  const validReason = typeof resolution.resolutionReason === "string" &&
    resolution.resolutionReason.trim() === resolution.resolutionReason &&
    resolution.resolutionReason.length >= 8 &&
    resolution.resolutionReason.length <= 512 &&
    !resolution.resolutionReason.split("").some((character) => {
      const code = character.charCodeAt(0)
      return code < 32 || code === 127
    })
  const validBlockerSet = Array.isArray(resolution.actionBlockerIds) &&
    resolution.actionBlockerIds.length === 1 &&
    resolution.actionBlockerIds[0] === raisedBlocker.blockerId
  if (!validOperator || !validAction || !validReason || !validBlockerSet) {
    throw new Error("Legacy Position Reducer STOP resolution requires structured authenticated OS-account action metadata")
  }
}

function validateLegacyPositionReducerStopResolution(resolution) {
  const validLegacyActor = typeof resolution.resolvedBy === "string" &&
    /^operator:[A-Za-z0-9][A-Za-z0-9._@-]{2,127}:[A-Za-z0-9][A-Za-z0-9._:@-]{7,127}$/.test(resolution.resolvedBy)
  if (!validLegacyActor) {
    throw new Error("Legacy Position Reducer STOP resolution requires its dedicated operator-action identity")
  }
}

function classifyLegacyPositionReducerStopBlocker({ raisedBlocker }) {
  if (raisedBlocker.reason === "LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION") {
    return raisedBlocker.producer === "LEGACY_POSITION_REDUCER_STOP_WORKFLOW"
      ? "CANONICAL"
      : "AMBIGUOUS"
  }
  if (raisedBlocker.reason === "RECOVERY_SELLER_UNEXPECTED_CONDITION") {
    return raisedBlocker.producer === "RECOVERY_SELLER_STOP_WORKFLOW" ||
      raisedBlocker.producer === undefined
      ? "HISTORICAL"
      : "AMBIGUOUS"
  }
  return "OTHER"
}

function validateLegacyPositionReducerStopResolutionOwnership({
  raisedBlocker,
  resolution,
  blockerKind,
}) {
  if (resolution.resolution !== "OPERATOR_ACTION") {
    throw new Error("Legacy Position Reducer STOP must remain exclusively owned by its operator-action resolver")
  }
  const hasOperatorMetadata = hasStructuredOperatorActionMetadata(resolution)
  if (blockerKind === "CANONICAL" && !hasOperatorMetadata) {
    throw new Error("Canonical Legacy Position Reducer STOP resolution requires structured OS-account action metadata")
  }
  if (hasOperatorMetadata) {
    validateStructuredLegacyPositionReducerStopResolution({
      raisedBlocker,
      resolution,
    })
  } else {
    validateLegacyPositionReducerStopResolution(resolution)
  }
}

function validateSafetyBlockerResolutionOwnership({ raisedBlocker, resolution }) {
  const blockerKind = classifyLegacyPositionReducerStopBlocker({ raisedBlocker })
  if (blockerKind === "AMBIGUOUS") {
    throw new Error("Legacy Position Reducer STOP reason has ambiguous producer provenance and must remain blocking")
  }
  if (blockerKind !== "OTHER") {
    validateLegacyPositionReducerStopResolutionOwnership({
      raisedBlocker,
      resolution,
      blockerKind,
    })
    return
  }
  if (raisedBlocker.scope === "ACCOUNT") {
    if (raisedBlocker.producer !== "USER_DATA_EVENT_HANDLER" ||
        resolution.resolution !== "OPERATOR_ACTION" ||
        !hasStructuredOperatorActionMetadata(resolution)) {
      throw new Error("Account-wide user-data blockers require structured operator-action resolution metadata")
    }
    return
  }
  if (resolution.resolution === "OPERATOR_ACTION") {
    throw new Error("Operator-action resolution is restricted to account-wide user-data blockers and Legacy Position Reducer STOP")
  }
}

function handleSafetyBlockerResolvedFact({ record, state }) {
  requireKnownOperationalSession({
    record,
    state,
    context: "Safety-blocker resolution",
  })
  const raisedBlocker = state.activeBlockers.get(record.data.blockerId)
  if (!raisedBlocker) {
    throw new Error("Safety blocker resolution has no preceding active raised fact")
  }
  validateSafetyBlockerResolutionOwnership({
    raisedBlocker,
    resolution: record.data,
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
    throw new Error("Safety blocker resolution does not carry independent evidence and an explicit resolver identity")
  }
  state.activeBlockers.delete(record.data.blockerId)
}

function handleOperatorControlFact({ record, state, controlName }) {
  requireActiveOperationalSession({
    record,
    state,
    context: `Operator ${controlName} fact`,
  })
}

function handleStrategyMarketPausedFact({ record, state }) {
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

function handleStrategyMarketResumedFact({ record, state }) {
  requireActiveOperationalSession({
    record,
    state,
    context: "Strategy resume fact",
  })
  state.strategyPauses.delete(record.data.symbol)
}

function projectLegacyPositionReducerSubmissionIntent({
      record,
      state,
    }) {
  const intent = Object.freeze({
    ...record.data,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  })
  const expectedPurpose = intent.side === "BUY" ? "RECOVERY_BUY" : "RECOVERY_SELL"
  if (!intent.clientOrderId || !intent.cycleId || !intent.positionId ||
      intent.purpose !== expectedPurpose ||
      state.orderIntents.has(intent.clientOrderId)) {
    throw new Error("Legacy Position Reducer durable order intent has missing, contradictory or reused ownership")
  }
  state.orderIntents.set(intent.clientOrderId, intent)
  const orders = state.legacyPositionReducerOrdersByCycle.get(intent.cycleId) ?? []
  orders.push(Object.freeze({
    clientOrderId: intent.clientOrderId,
    marketId: intent.marketId,
    symbol: intent.symbol,
    side: intent.side,
    purpose: intent.purpose,
    positionId: intent.positionId,
    cycleId: intent.cycleId,
    sequence: record.sequence,
    status: "SUBMISSION_OUTCOME_PENDING",
  }))
  state.legacyPositionReducerOrdersByCycle.set(intent.cycleId, orders)
}

function updateLegacyPositionReducerOrderFromFact({ record, state, fields, context, patch }) {
  const intent = state.orderIntents.get(record.data.clientOrderId)
  if (!isLegacyPositionReducerStrategyId(intent?.strategyId)) {
    return
  }
  assertIntentMatches({
    intent,
    data: record.data,
    fields,
    context,
  })
  const orders = state.legacyPositionReducerOrdersByCycle.get(intent.cycleId) ?? []
  state.legacyPositionReducerOrdersByCycle.set(intent.cycleId, orders.map((order) =>
    order.clientOrderId === intent.clientOrderId
      ? Object.freeze({
          ...order,
          ...patch(record),
        })
      : order
  ))
}

function projectLegacyPositionReducerExecutionFill({
    record,
    state,
    intent,
  }) {
  if (!isLegacyPositionReducerStrategyId(intent?.strategyId)) {
    if (isLegacyPositionReducerStrategyId(record.data.strategyId)) {
      throw new Error("Legacy Position Reducer execution fill has no preceding durable owned order intent")
    }
    return
  }
  assertIntentMatches({
    intent,
    data: record.data,
    fields: ["marketId", "symbol", "side"],
    context: "Legacy Position Reducer execution fill",
  })
  const orders = state.legacyPositionReducerOrdersByCycle.get(intent.cycleId) ?? []
  const ownedOrder = orders.find((order) => order.clientOrderId === intent.clientOrderId)
  if (!record.data.brokerOrderId ||
      ownedOrder?.submissionOutcome !== "ACKNOWLEDGED" ||
      ownedOrder.brokerOrderId !== record.data.brokerOrderId) {
    throw new Error("Legacy Position Reducer execution fill has no matching acknowledged broker order ownership")
  }
  const fills = state.legacyPositionReducerFillsByCycle.get(intent.cycleId) ?? []
  if (fills.some((fill) => fill.fillId === record.data.fillId)) {
    throw new Error("Legacy Position Reducer cycle contains a duplicate canonical fill identity")
  }
  fills.push(Object.freeze({
    ...record.data,
    factId: record.factId,
    sequence: record.sequence,
    strategyId: intent.strategyId,
    positionId: intent.positionId,
    cycleId: intent.cycleId,
    purpose: intent.purpose,
  }))
  state.legacyPositionReducerFillsByCycle.set(intent.cycleId, fills)
}

function projectConservativeRecoveryFillBoundary({
      record,
      state,
    }) {
  const appliedFillIds = state.cycleFillIdsByMarket.get(record.data.marketId) ?? []
  if (appliedFillIds.includes(record.data.fillId)) {
    throw new Error(`Durable recovery cycle contains a duplicate applied fill identity: ${record.data.fillId}`)
  }
  appliedFillIds.push(record.data.fillId)
  state.cycleFillIdsByMarket.set(record.data.marketId, appliedFillIds)
}

function hasMatchingLegacyPositionReducerReconciledIntent({ data, intent }) {
  return isLegacyPositionReducerStrategyId(intent?.strategyId) &&
    intent.purpose === "RECOVERY_SELL" &&
    intent.cycleId === data.cycleId &&
    intent.marketId === data.marketId &&
    intent.venue === data.venue &&
    intent.symbol === data.symbol &&
    intent.baseAssetId === data.baseAssetId &&
    intent.quoteAssetId === data.quoteAssetId
}

function hasMatchingLegacyPositionReducerReconciledOrder({ data, ownedOrder }) {
  return ownedOrder?.brokerOrderId === data.sellOrderBrokerOrderId &&
    ownedOrder.submissionOutcome === "ACKNOWLEDGED" &&
    (ownedOrder.status === data.terminalStatus || ownedOrder.status === "OPEN")
}

function hasUncommittedLegacyPositionReducerReconciliation({ data, state }) {
  const zeroFillTerminal = data.accountingApplied === false &&
    data.terminalStatus !== "FILLED" &&
    ["CANCELED", "REJECTED", "EXPIRED"].includes(data.terminalStatus)
  return !state.reconciledLegacyPositionReducerSellOrderClientIds.has(data.sellOrderClientId) &&
    (data.accountingApplied === true || zeroFillTerminal) &&
    typeof data.eligible === "boolean"
}

function hasMatchingLegacyPositionReducerReconciledSellIdentity({
  data,
  intent,
  ownedOrder,
  state,
}) {
  return hasMatchingLegacyPositionReducerReconciledIntent({
    data,
    intent,
  }) &&
    hasMatchingLegacyPositionReducerReconciledOrder({
      data,
      ownedOrder,
    }) &&
    hasUncommittedLegacyPositionReducerReconciliation({
      data,
      state,
    })
}

function makeLegacyPositionReducerAccountingError({
  state,
  reason,
  message,
  context,
} = {}) {
  if (typeof state.createLegacyPositionReducerAccountingError !== "function") {
    throw new TypeError("Legacy Position Reducer projection requires its public accounting-error factory")
  }
  return state.createLegacyPositionReducerAccountingError({
    reason,
    message,
    context,
  })
}

function assertLegacyPositionReducerReconciledSellOrder({ data, state }) {
  const intent = state.orderIntents.get(data.sellOrderClientId)
  const orders = state.legacyPositionReducerOrdersByCycle.get(data.cycleId) ?? []
  const ownedOrder = orders.find((order) => order.clientOrderId === data.sellOrderClientId)
  if (!hasMatchingLegacyPositionReducerReconciledSellIdentity({
    data,
    intent,
    ownedOrder,
    state,
  })) {
    throw makeLegacyPositionReducerAccountingError({
      state,
      reason: "RECONCILIATION_INVALID",
      message: "Legacy Position Reducer mixed-SELL reconciliation does not match one acknowledged terminal owned SELL order",
      context: {
        marketId: data.marketId,
        cycleId: data.cycleId,
        sellOrderClientId: data.sellOrderClientId,
      },
    })
  }
  return { ownedOrder }
}

function assertLegacyPositionReducerReconciledFillSet({ data, state }) {
  const expectedFillIds = (state.legacyPositionReducerFillsByCycle.get(data.cycleId) ?? [])
    .filter((fill) =>
      fill.clientOrderId === data.sellOrderClientId && fill.side === "SELL"
    )
    .map((fill) => fill.fillId)
    .sort()
  const appliedFillIds = [...data.appliedFillIds].sort()
  const zeroFillTerminal = expectedFillIds.length === 0 &&
    appliedFillIds.length === 0 &&
    data.accountingApplied === false &&
    data.terminalStatus !== "FILLED" &&
    ["CANCELED", "REJECTED", "EXPIRED"].includes(data.terminalStatus)
  if (!zeroFillTerminal &&
      (expectedFillIds.length === 0 ||
       JSON.stringify(expectedFillIds) !== JSON.stringify(appliedFillIds))) {
    throw makeLegacyPositionReducerAccountingError({
      state,
      reason: "RECONCILIATION_INVALID",
      message: "Legacy Position Reducer mixed-SELL reconciliation does not match the exact canonical SELL fill set",
      context: {
        marketId: data.marketId,
        cycleId: data.cycleId,
        sellOrderClientId: data.sellOrderClientId,
      },
    })
  }
}

function projectLegacyPositionReducerMixedSellReconciledFact({
  record,
  state,
}) {
  const { data } = record
  const { ownedOrder } = assertLegacyPositionReducerReconciledSellOrder({
    data,
    state,
  })
  assertLegacyPositionReducerReconciledFillSet({
    data,
    state,
  })
  const orders = state.legacyPositionReducerOrdersByCycle.get(data.cycleId) ?? []
  state.legacyPositionReducerOrdersByCycle.set(data.cycleId, orders.map((order) =>
    order.clientOrderId === data.sellOrderClientId
      ? Object.freeze({
          ...order,
          status: data.terminalStatus,
          mixedSellReconciled: true,
          reconciliationSequence: record.sequence,
        })
      : order
  ))
  state.reconciledLegacyPositionReducerSellOrderClientIds.add(data.sellOrderClientId)
  state.legacyPositionReducerMixedSellReconciliations.push(Object.freeze({
    factId: record.factId,
    sequence: record.sequence,
    ...data,
    priorStatus: ownedOrder.status,
  }))
}

function projectRecoveryCycleOutcome({
      record,
      state,
    }) {
  const expectedFillIds = state.cycleFillIdsByMarket.get(record.data.marketId) ?? []
  if (JSON.stringify(expectedFillIds) !== JSON.stringify(record.data.appliedFillIds)) {
    throw new Error(`Durable recovery-cycle outcome does not match the exact applied-fill boundary for ${record.data.marketId}`)
  }
  const fact = Object.freeze({
    factId: record.factId,
    sequence: record.sequence,
    data: record.data,
  })
  if (record.factType === "RECOVERY_CYCLE_COMPLETED") {
    state.recoveryCycleCompletedFacts.push(fact)
    state.cycleFillIdsByMarket.set(record.data.marketId, [])
    return
  }
  state.recoveryCycleNotCompletedFacts.push(fact)
}

function projectSubmissionOutcomeFact({
      record,
      state,
    }) {
  updateLegacyPositionReducerOrderFromFact({
    record,
    state,
    fields: ["marketId", "symbol", "side", "purpose", "strategyId", "positionId", "cycleId"],
    context: "Legacy Position Reducer durable submission outcome",
    patch: (currentRecord) => ({
      brokerOrderId: currentRecord.data.brokerOrderId ?? null,
      submissionOutcome: currentRecord.data.outcome,
      status: currentRecord.data.status ?? currentRecord.data.outcome,
      outcomeSequence: currentRecord.sequence,
    }),
  })
  state.orderSubmissionOutcomes.push(Object.freeze({
    ...record.data,
    factId: record.factId,
    sequence: record.sequence,
  }))
}

function projectCancellationOutcomeFact({
      record,
      state,
    }) {
  updateLegacyPositionReducerOrderFromFact({
    record,
    state,
    fields: ["marketId", "symbol", "side"],
    context: "Legacy Position Reducer durable cancellation outcome",
    patch: (currentRecord) => ({
      status: currentRecord.data.status,
      cancellationOutcome: currentRecord.data.outcome,
      cancellationSequence: currentRecord.sequence,
    }),
  })
  state.orderCancellationOutcomes.push(Object.freeze({
    ...record.data,
    factId: record.factId,
    sequence: record.sequence,
  }))
}

function projectExecutionFillFact({
      record,
      state,
    }) {
  const intent = record.data.clientOrderId == null
    ? undefined
    : state.orderIntents.get(record.data.clientOrderId)
  projectLegacyPositionReducerExecutionFill({
    record,
    state,
    intent,
  })
  if (!isLegacyPositionReducerStrategyId(intent?.strategyId)) {
    projectConservativeRecoveryFillBoundary({
      record,
      state,
    })
  }
}

function handleTradingOperationalFact({ record, state }) {
  const session = requireActiveOperationalSession({
    record,
    state,
    context: `Durable trading fact ${record.factType}`,
  })
  if (!TRADING_FACT_TYPES.has(record.factType)) {
    throw new Error(`Unsupported Operational State Store projection type: ${record.factType}`)
  }
  if (record.factType === "ORDER_SUBMISSION_INTENT" &&
      isLegacyPositionReducerStrategyId(record.data.strategyId)) {
    projectLegacyPositionReducerSubmissionIntent({
      record,
      state,
    })
  }
  if (record.factType === "ORDER_SUBMISSION_OUTCOME") {
    projectSubmissionOutcomeFact({
      record,
      state,
    })
  }
  if (record.factType === "ORDER_CANCELLATION_OUTCOME") {
    projectCancellationOutcomeFact({
      record,
      state,
    })
  }
  if (record.factType === "EXECUTION_FILL_APPLIED") {
    projectExecutionFillFact({
      record,
      state,
    })
  }
  if (
    record.factType === "RECOVERY_CYCLE_COMPLETED" ||
    record.factType === "RECOVERY_CYCLE_NOT_COMPLETED"
  ) {
    projectRecoveryCycleOutcome({
      record,
      state,
    })
  }
  if (
    record.factType === "LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED" ||
    record.factType === "RECOVERY_SELLER_MIXED_SELL_RECONCILED"
  ) {
    projectLegacyPositionReducerMixedSellReconciledFact({
      record,
      state,
    })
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

function processOperationalStateRecord({ rawRecord, index, state }) {
  const record = requireRecord({ record: rawRecord,
index })
  const sequence = BigInt(record.sequence)
  if (sequence <= state.previousSequence) {
    throw new Error("Operational State Store record sequence must be strictly increasing")
  }
  state.previousSequence = sequence
  if (state.seenFactIds.has(record.factId)) {
    throw new Error(`Operational State Store record stream contains duplicate factId ${record.factId}`)
  }
  state.seenFactIds.add(record.factId)
  if (record.factType === "LEDGER_INITIALIZED") {
    return
  }
  const handler = FACT_RECORD_HANDLERS[record.factType]
  if (handler) {
    handler({ record,
sequence,
state })
    return
  }
  handleTradingOperationalFact({ record,
state })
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

function emitSessionPreflight({ session, emit }) {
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
    data: {
      tradingEnabled: session.tradingEnabled,
      strategyMode: session.strategyMode,
    },
  })
  return remaining
}

function emitLatestSessionState({ session, latestSession, state, emit }) {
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

function isLegacyPositionReducerOperationalRecord({ record, state }) {
  const clientOrderId = record.data.clientOrderId ?? record.data.sellOrderClientId
  const intent = clientOrderId == null
    ? undefined
    : state.orderIntents.get(clientOrderId)
  return isLegacyPositionReducerStrategyId(record.data.strategyId) ||
    isLegacyPositionReducerStrategyId(intent?.strategyId)
}

function createSessionSyntheticRecords({ session, latestSession, state }) {
  const syntheticRecords = []
  let lineNumber = 0
  const emit = ({ name, data }) => {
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
    if (isLegacyPositionReducerOperationalRecord({
      record,
      state,
    })) {
      continue
    }
    const events = mapFact({
      record,
      orderIntents: state.orderIntents,
      cancellationIntents: state.cancellationIntents,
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

function createSyntheticJournalRecords({ state }) {
  const sessions = sortSessionsByStartedSequence({ sessions: [...state.sessions.values()] })
  const latestSession = sessions[sessions.length - 1]
  const syntheticRecords = []
  for (const session of sessions) {
    syntheticRecords.push(...createSessionSyntheticRecords({
      session,
      latestSession,
      state,
    }))
  }
  return syntheticRecords
}

function mapCompletedRecoveryCycles({ cycles, facts }) {
  const mappedCycles = []
  for (const cycle of cycles) {
    const fact = facts.find(({ data }) =>
      data.sellOrderClientId === cycle.completedOrderClientId &&
      data.sellOrderBrokerOrderId === cycle.completedOrderBrokerOrderId &&
      data.marketId === cycle.marketId &&
      data.symbol === cycle.symbol
    )
    if (!fact) {
      throw new Error(`Canonical recovery-cycle projection has no matching durable completion fact for ${cycle.symbol}`)
    }
    mappedCycles.push(Object.freeze({
      ...cycle,
      cycleId: fact.data.cycleId,
      appliedFillIds: Object.freeze([...fact.data.appliedFillIds]),
      buyCost: fact.data.buyCost,
      spent: fact.data.spent,
      netSellProceeds: fact.data.netSellProceeds,
      realizedNetProfit: fact.data.realizedNetProfit,
      minProfit: fact.data.minProfit,
      activeQuantity: fact.data.activeQuantity,
      keepQuantity: fact.data.keepQuantity,
      freeQuantity: fact.data.freeQuantity,
      inventoryDisposition: fact.data.inventoryDisposition,
      sellOrderClientId: fact.data.sellOrderClientId,
      sellOrderBrokerOrderId: fact.data.sellOrderBrokerOrderId,
      factId: fact.factId,
      // Keep the synthetic replay sequence in the same ordering domain as
      // projected fills. The durable stream sequence is separate metadata.
      durableSequence: requireSafeSequence({ sequence: fact.sequence,
factId: fact.factId }),
    }))
  }
  if (mappedCycles.length !== facts.length) {
    throw new Error("Durable recovery-cycle completion facts do not map one-to-one to canonical completed cycles")
  }
  return Object.freeze(mappedCycles)
}

function mapRecoveryCycleEvaluations({ evaluations, facts }) {
  const mappedEvaluations = []
  for (const evaluation of evaluations) {
    const fact = facts.find(({ data }) =>
      data.sellOrderClientId === evaluation.sellOrderClientId &&
      data.sellOrderBrokerOrderId === evaluation.sellOrderBrokerOrderId &&
      data.marketId === evaluation.marketId &&
      data.symbol === evaluation.symbol &&
      data.outcome === evaluation.outcome &&
      data.reason === evaluation.reason
    )
    if (!fact) {
      throw new Error(`Canonical recovery-cycle evaluation has no matching durable NOT_COMPLETED fact for ${evaluation.symbol}`)
    }
    mappedEvaluations.push(Object.freeze({
      ...evaluation,
      evaluationId: fact.data.evaluationId,
      appliedFillIds: Object.freeze([...fact.data.appliedFillIds]),
      buyCost: fact.data.buyCost,
      spent: fact.data.spent,
      netSellProceeds: fact.data.netSellProceeds,
      realizedNetProfit: fact.data.realizedNetProfit,
      minProfit: fact.data.minProfit,
      activeQuantity: fact.data.activeQuantity,
      keepQuantity: fact.data.keepQuantity,
      sellOrderClientId: fact.data.sellOrderClientId,
      sellOrderBrokerOrderId: fact.data.sellOrderBrokerOrderId,
      factId: fact.factId,
      // Keep the synthetic replay sequence in the same ordering domain as
      // projected fills. The durable stream sequence is separate metadata.
      durableSequence: requireSafeSequence({ sequence: fact.sequence,
factId: fact.factId }),
    }))
  }
  if (mappedEvaluations.length !== facts.length) {
    throw new Error("Durable recovery-cycle NOT_COMPLETED facts do not map one-to-one to canonical evaluations")
  }
  return Object.freeze(mappedEvaluations)
}

function createLegacyPositionReducerLifecycleProjection({ state }) {
  const ordersByCycle = [...state.legacyPositionReducerOrdersByCycle].map(([cycleId, orders]) => {
    const projectedOrders = orders.map((order) => Object.freeze({
      ...order,
      reconciled: state.reconciledLegacyPositionReducerSellOrderClientIds.has(order.clientOrderId),
    }))
    const reservedSellOrders = projectedOrders.filter((order) =>
      order.side === "SELL" && !order.reconciled
    )
    return Object.freeze({
      cycleId,
      orders: Object.freeze(projectedOrders),
      reservedSellOrders: Object.freeze(reservedSellOrders),
    })
  })
  const appliedFillsByCycle = [...state.legacyPositionReducerFillsByCycle].map(([cycleId, fills]) =>
    Object.freeze({
      cycleId,
      fills: Object.freeze(fills),
    })
  )
  return Object.freeze({
    candidateOnly: true,
    restorationEnabled: false,
    requiresExchangeReconciliation: true,
    ordersByCycle: Object.freeze(ordersByCycle),
    appliedFillsByCycle: Object.freeze(appliedFillsByCycle),
    reconciledSellOrders: Object.freeze(state.legacyPositionReducerMixedSellReconciliations),
  })
}

function createOperationalProjectionResult({ projected, state }) {
  const recoveryCycles = mapCompletedRecoveryCycles({
    cycles: projected.data.recoveryCycles,
    facts: state.recoveryCycleCompletedFacts,
  })
  const recoveryCycleEvaluations = mapRecoveryCycleEvaluations({
    evaluations: projected.data.recoveryCycleEvaluations,
    facts: state.recoveryCycleNotCompletedFacts,
  })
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
      recoveryCycles,
      recoveryCycleEvaluations,
      orderSubmissionOutcomes: Object.freeze(state.orderSubmissionOutcomes),
      orderCancellationOutcomes: Object.freeze(state.orderCancellationOutcomes),
      legacyPositionReducerLifecycle: createLegacyPositionReducerLifecycleProjection({ state }),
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
export function projectHarvesterOperationalState({ records, createLegacyPositionReducerAccountingError, validateStrategySubmissionOwnership } = {}) {
  try {
    if (!Array.isArray(records)) {
      throw new TypeError("Operational State Store projection requires a verified records array")
    }
    const state = createOperationalProjectionState({ createLegacyPositionReducerAccountingError })
    for (const [index, rawRecord] of records.entries()) {
      processOperationalStateRecord({ rawRecord,
index,
state })
    }
    const syntheticRecords = createSyntheticJournalRecords({ state })
    const projected = projectHarvesterJournalRecovery({
      records: syntheticRecords,
      validateStrategySubmissionOwnership,
    })
    if (projected?.ok !== true) {
      return projected
    }
    return createOperationalProjectionResult({ projected,
state })
  } catch (error) {
    return toResult({ error })
  }
}
