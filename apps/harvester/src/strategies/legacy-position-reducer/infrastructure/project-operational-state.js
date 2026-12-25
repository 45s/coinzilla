import { StrategyId, normalizeStrategyId } from "../../../shared/domain/strategy-ids.js"
import { createLegacyPositionReducerAccountingError } from "../domain/accounting-error.js"

// Read-only persisted identifiers from the former Recovery Seller naming; these identify LPR facts, not a strategy.
const LEGACY_LPR_STOP_PRODUCER = "RECOVERY_SELLER_STOP_WORKFLOW"
const LEGACY_LPR_STOP_REASON = "RECOVERY_SELLER_UNEXPECTED_CONDITION"
const LEGACY_LPR_MIXED_SELL_RECONCILED_FACT_TYPE = "RECOVERY_SELLER_MIXED_SELL_RECONCILED"

function isLegacyPositionReducerStrategyId(strategyId) {
  try {
    return normalizeStrategyId({ strategyId }) === StrategyId.LEGACY_POSITION_REDUCER
  } catch {
    return false
  }
}

function assertIntentMatches({ intent,
  data,
  fields,
  context }) {
  for (const field of fields) {
    const expected = field === "strategyId" && intent[field] !== undefined
      ? normalizeStrategyId({ strategyId: intent[field] })
      : intent[field]
    const actual = field === "strategyId" && data[field] !== undefined
      ? normalizeStrategyId({ strategyId: data[field] })
      : data[field]
    if (expected !== actual) {
      throw createLegacyPositionReducerAccountingError({ reason: "PROJECTION_INTENT_MISMATCH",
message: `${context} conflicts with its original durable order intent: ${field}`,
context: { context,
field } })
    }
  }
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
    throw createLegacyPositionReducerAccountingError({ reason: "STOP_RESOLUTION_METADATA_INVALID",
message: "Legacy Position Reducer STOP resolution requires structured authenticated OS-account action metadata" })
  }
}

function validateLegacyPositionReducerStopResolution(resolution) {
  const validLegacyActor = typeof resolution.resolvedBy === "string" &&
    /^operator:[A-Za-z0-9][A-Za-z0-9._@-]{2,127}:[A-Za-z0-9][A-Za-z0-9._:@-]{7,127}$/.test(resolution.resolvedBy)
  if (!validLegacyActor) {
    throw createLegacyPositionReducerAccountingError({ reason: "STOP_OPERATOR_IDENTITY_INVALID",
message: "Legacy Position Reducer STOP resolution requires its dedicated operator-action identity" })
  }
}

function classifyLegacyPositionReducerStopBlocker({ raisedBlocker }) {
  if (raisedBlocker.reason === "LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION") {
    return raisedBlocker.producer === "LEGACY_POSITION_REDUCER_STOP_WORKFLOW"
      ? "CANONICAL"
      : "AMBIGUOUS"
  }
  if (raisedBlocker.reason === LEGACY_LPR_STOP_REASON) {
    return raisedBlocker.producer === LEGACY_LPR_STOP_PRODUCER ||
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
    throw createLegacyPositionReducerAccountingError({ reason: "STOP_RESOLUTION_OWNER_INVALID",
message: "Legacy Position Reducer STOP must remain exclusively owned by its operator-action resolver" })
  }
  const hasOperatorMetadata = hasStructuredOperatorActionMetadata(resolution)
  if (blockerKind === "CANONICAL" && !hasOperatorMetadata) {
    throw createLegacyPositionReducerAccountingError({ reason: "STOP_OPERATOR_METADATA_REQUIRED",
message: "Canonical Legacy Position Reducer STOP resolution requires structured OS-account action metadata" })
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
    throw createLegacyPositionReducerAccountingError({ reason: "SUBMISSION_INTENT_OWNERSHIP_INVALID",
message: "Legacy Position Reducer durable order intent has missing, contradictory or reused ownership" })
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

function updateLegacyPositionReducerOrderFromFact({ record,
  state,
  fields,
  context,
  patch }) {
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
      throw createLegacyPositionReducerAccountingError({ reason: "EXECUTION_FILL_WITHOUT_INTENT",
message: "Legacy Position Reducer execution fill has no preceding durable owned order intent" })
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
    throw createLegacyPositionReducerAccountingError({ reason: "EXECUTION_FILL_ACKNOWLEDGEMENT_MISMATCH",
message: "Legacy Position Reducer execution fill has no matching acknowledged broker order ownership" })
  }
  const fills = state.legacyPositionReducerFillsByCycle.get(intent.cycleId) ?? []
  if (fills.some((fill) => fill.fillId === record.data.fillId)) {
    throw createLegacyPositionReducerAccountingError({ reason: "DUPLICATE_CYCLE_FILL",
message: "Legacy Position Reducer cycle contains a duplicate canonical fill identity" })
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

function hasMatchingLegacyPositionReducerReconciledIntent({ data,
  intent }) {
  return isLegacyPositionReducerStrategyId(intent?.strategyId) &&
    intent.purpose === "RECOVERY_SELL" &&
    intent.cycleId === data.cycleId &&
    intent.marketId === data.marketId &&
    intent.venue === data.venue &&
    intent.symbol === data.symbol &&
    intent.baseAssetId === data.baseAssetId &&
    intent.quoteAssetId === data.quoteAssetId
}

function hasMatchingLegacyPositionReducerReconciledOrder({ data,
  ownedOrder }) {
  return ownedOrder?.brokerOrderId === data.sellOrderBrokerOrderId &&
    ownedOrder.submissionOutcome === "ACKNOWLEDGED" &&
    (ownedOrder.status === data.terminalStatus || ownedOrder.status === "OPEN")
}

function hasUncommittedLegacyPositionReducerReconciliation({ data,
  state }) {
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

function assertLegacyPositionReducerReconciledSellOrder({ data,
  state }) {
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

function assertLegacyPositionReducerReconciledFillSet({ data,
  state }) {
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

function supportsLegacyPositionReducerFactType(factType) {
  return factType === "LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED" ||
    factType === LEGACY_LPR_MIXED_SELL_RECONCILED_FACT_TYPE
}

function createLegacyPositionReducerProjectionState() {
  return {
    createLegacyPositionReducerAccountingError,
    legacyPositionReducerOrdersByCycle: new Map(),
    legacyPositionReducerFillsByCycle: new Map(),
    reconciledLegacyPositionReducerSellOrderClientIds: new Set(),
    legacyPositionReducerMixedSellReconciliations: [],
  }
}

function ownsLegacyPositionReducerSafetyBlocker({ raisedBlocker } = {}) {
  return classifyLegacyPositionReducerStopBlocker({ raisedBlocker }) !== "OTHER"
}

function validateLegacyPositionReducerSafetyBlockerResolution({ raisedBlocker, resolution } = {}) {
  const blockerKind = classifyLegacyPositionReducerStopBlocker({ raisedBlocker })
  if (blockerKind === "AMBIGUOUS") {
    throw createLegacyPositionReducerAccountingError({ reason: "STOP_PROVENANCE_AMBIGUOUS",
message: "Legacy Position Reducer STOP reason has ambiguous producer provenance; it is read-only and must remain blocking" })
  }
  if (blockerKind === "OTHER") {
    return false
  }
  validateLegacyPositionReducerStopResolutionOwnership({
    raisedBlocker,
    resolution,
    blockerKind,
  })
  return true
}

function projectLegacyPositionReducerSubmissionIntentRecord({ record, state }) {
  if (!isLegacyPositionReducerStrategyId(record.data.strategyId)) {
    return false
  }
  projectLegacyPositionReducerSubmissionIntent({
    record,
    state,
  })
  return true
}

function projectLegacyPositionReducerSubmissionOutcomeRecord({ record, state, intent }) {
  if (!isLegacyPositionReducerStrategyId(intent?.strategyId)) {
    return false
  }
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
  return true
}

function projectLegacyPositionReducerCancellationOutcomeRecord({ record, state, intent }) {
  if (!isLegacyPositionReducerStrategyId(intent?.strategyId)) {
    return false
  }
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
  return true
}

function projectLegacyPositionReducerExecutionFillRecord({ record, state, intent }) {
  const owner = intent?.strategyId ?? record.data.strategyId
  if (!isLegacyPositionReducerStrategyId(owner)) {
    return false
  }
  projectLegacyPositionReducerExecutionFill({
    record,
    state,
    intent,
  })
  return true
}

function projectLegacyPositionReducerMixedSellRecord({ record, state }) {
  if (!supportsLegacyPositionReducerFactType(record.factType)) {
    return false
  }
  projectLegacyPositionReducerMixedSellReconciledFact({
    record,
    state,
  })
  return true
}

const LEGACY_POSITION_REDUCER_RECORD_PROJECTORS = Object.freeze({
  ORDER_SUBMISSION_INTENT: projectLegacyPositionReducerSubmissionIntentRecord,
  ORDER_SUBMISSION_OUTCOME: projectLegacyPositionReducerSubmissionOutcomeRecord,
  ORDER_CANCELLATION_OUTCOME: projectLegacyPositionReducerCancellationOutcomeRecord,
  EXECUTION_FILL_APPLIED: projectLegacyPositionReducerExecutionFillRecord,
  LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED: projectLegacyPositionReducerMixedSellRecord,
  RECOVERY_SELLER_MIXED_SELL_RECONCILED: projectLegacyPositionReducerMixedSellRecord,
})

function projectLegacyPositionReducerRecord({ record, projectionState, strategyState } = {}) {
  const state = {
    ...strategyState,
    orderIntents: projectionState.orderIntents,
  }
  const { clientOrderId } = record.data
  const intent = clientOrderId == null ? undefined : projectionState.orderIntents.get(clientOrderId)
  const projector = LEGACY_POSITION_REDUCER_RECORD_PROJECTORS[record.factType]
  return projector?.({
    record,
    state,
    intent,
  }) ?? false
}

function isLegacyPositionReducerOwnedOperationalRecord({ record, orderIntents } = {}) {
  const clientOrderId = record.data.clientOrderId ?? record.data.sellOrderClientId
  const intent = clientOrderId == null ? undefined : orderIntents.get(clientOrderId)
  return isLegacyPositionReducerStrategyId(record.data.strategyId) ||
    isLegacyPositionReducerStrategyId(intent?.strategyId)
}

function createLegacyPositionReducerProjection({ strategyState } = {}) {
  return {
    legacyPositionReducerLifecycle: createLegacyPositionReducerLifecycleProjection({
      state: strategyState,
    }),
  }
}

export function isLegacyPositionReducerOrder({ order } = {}) {
  return isLegacyPositionReducerStrategyId(order?.strategyId)
}

export function createLegacyPositionReducerOperationalStateProjector() {
  return Object.freeze({
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    createState: createLegacyPositionReducerProjectionState,
    supportsFactType: supportsLegacyPositionReducerFactType,
    ownsSafetyBlocker: ownsLegacyPositionReducerSafetyBlocker,
    validateSafetyBlockerResolution: validateLegacyPositionReducerSafetyBlockerResolution,
    projectRecord: projectLegacyPositionReducerRecord,
    isOwnedOperationalRecord: isLegacyPositionReducerOwnedOperationalRecord,
    createProjection: createLegacyPositionReducerProjection,
  })
}
