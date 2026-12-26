import { createOperationalStateIntegrityError } from "./operational-state-integrity-error.js"
import { normalizeStrategyId } from "../../shared/domain/strategy-ids.js"

export const EVENT = Object.freeze({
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
      throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_ORDER_INTENT_MISMATCH",
message: `${context} conflicts with its original durable order intent: ${field}`,
context: { context,
field } })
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

function mapOrderSubmissionIntentFact({ data,
  orderIntents }) {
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

function mapOrderSubmissionOutcomeFact({ data,
  orderIntents }) {
  const intent = orderIntents.get(data.clientOrderId)
  if (!intent) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_SUBMISSION_OUTCOME_WITHOUT_INTENT",
message: `Durable submission outcome has no preceding intent: ${data.clientOrderId}`,
context: { clientOrderId: data.clientOrderId } })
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

function mapOrderCancellationIntentFact({ data,
  orderIntents,
  cancellationIntents }) {
  const intent = orderIntents.get(data.clientOrderId)
  if (!intent) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_CANCELLATION_INTENT_WITHOUT_SUBMISSION",
message: `Durable cancellation intent has no preceding submission intent: ${data.clientOrderId}`,
context: { clientOrderId: data.clientOrderId } })
  }
  assertIntentMatches({
    intent,
    data,
    fields: ["providerInstanceId", "providerType", "accountId", "marketId", "venue", "symbol", "baseAssetId", "quoteAssetId", "side", "type", "price", "quantity"],
    context: "Durable cancellation intent",
  })
  if (cancellationIntents.has(data.clientOrderId)) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_DUPLICATE_PENDING_CANCELLATION",
message: `Durable cancellation intent was repeated before its prior outcome: ${data.clientOrderId}`,
context: { clientOrderId: data.clientOrderId } })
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

function mapOrderCancellationOutcomeEvent({ data, intent }) {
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
    throw createOperationalStateIntegrityError({
      code: "HARVESTER_OPERATIONAL_STATE_CANCELLATION_OUTCOME_UNSUPPORTED",
      message: `Unsupported durable cancellation outcome: ${data.outcome}`,
      context: { outcome: data.outcome },
    })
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

function mapOrderCancellationOutcomeFact({ data, orderIntents, cancellationIntents }) {
  const intent = orderIntents.get(data.clientOrderId)
  const cancellationIntent = cancellationIntents.get(data.clientOrderId)
  if (!intent || !cancellationIntent) {
    throw createOperationalStateIntegrityError({
      code: "HARVESTER_OPERATIONAL_STATE_CANCELLATION_OUTCOME_WITHOUT_INTENT",
      message: `Durable cancellation outcome has no preceding submission and cancellation intent: ${data.clientOrderId}`,
      context: { clientOrderId: data.clientOrderId },
    })
  }
  assertIntentMatches({
    intent,
    data,
    fields: ["providerInstanceId", "providerType", "accountId", "marketId", "venue", "symbol", "baseAssetId", "quoteAssetId", "side"],
    context: "Durable cancellation outcome",
  })
  if (cancellationIntent.reason !== data.reason || cancellationIntent.brokerOrderId !== data.brokerOrderId) {
    throw createOperationalStateIntegrityError({
      code: "HARVESTER_OPERATIONAL_STATE_CANCELLATION_OUTCOME_MISMATCH",
      message: "Durable cancellation outcome conflicts with its exact cancellation intent",
    })
  }
  cancellationIntents.delete(data.clientOrderId)
  return mapOrderCancellationOutcomeEvent({ data,
intent })
}

function mapExecutionFillFact({ data,
  orderIntents }) {
  const intent = data.clientOrderId == null ? undefined : orderIntents.get(data.clientOrderId)
  if (data.providerInstanceId !== undefined) {
    if (!intent) {
      throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_FILL_WITHOUT_INTENT",
message: `Provider-attributed execution fill has no preceding submission intent: ${data.clientOrderId}`,
context: { clientOrderId: data.clientOrderId } })
    }
    assertIntentMatches({
      intent,
      data,
      fields: ["providerInstanceId", "providerType", "accountId", "marketId", "venue", "symbol", "baseAssetId", "quoteAssetId", "side"],
      context: "Execution fill",
    })
  }
  return [{
    name: EVENT.FILL_APPLIED,
    data: mapFill({ data }),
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
})

export function mapFact({ record,
  orderIntents,
  cancellationIntents,
  strategyProjectors = [] }) {
  const mapper = FACT_EVENT_MAPPERS[record.factType]
  const genericEvents = mapper
    ? mapper({
      data: record.data,
      orderIntents,
      cancellationIntents,
    })
    : []
  for (const projector of strategyProjectors) {
    const strategyEvents = projector.mapFact?.({
      record,
      orderIntents,
      cancellationIntents,
    })
    if (Array.isArray(strategyEvents) && strategyEvents.length > 0) {
      return strategyEvents
    }
    const decoratedEvents = projector.decorateMappedFact?.({
      record,
      events: genericEvents,
      orderIntents,
      cancellationIntents,
    })
    if (Array.isArray(decoratedEvents)) {
      return decoratedEvents
    }
  }
  return genericEvents
}
