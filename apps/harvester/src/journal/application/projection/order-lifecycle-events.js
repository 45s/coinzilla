import {
     JournalProjectionError,
    JOURNAL_PROJECTION_ERROR_CODES 
  } from "../journal-projection-error.js"
import { compareDecimal } from "@coinzilla/utils"
import {
     requireString,
    requireDecimal,
    requireProjectedOrder,
    assertJournalOrderFieldsMatch,
    normalizeJournalStrategyId,
    requireJournalOrderOwnership 
  } from "./projection-primitives.js"
import { ORDER_SIDES } from "./event-contracts.js"

const SUBMISSION_OUTCOMES = new Set(["REJECTED", "REJECTED_OR_UNKNOWN", "UNKNOWN"])

const CANCEL_OUTCOMES = new Set(["ORDER_STATE_UNKNOWN", "UNCONFIRMED", "NOT_REGISTERED", "NOT_CANCELED"])


function requireOrderIntent({
     data,
    validateStrategySubmissionOwnership 
  }) {
  const clientOrderId = requireString({
     value: data.clientOrderId,
field: "clientOrderId" 
  })
  const providerFields = ["providerInstanceId", "providerType", "accountId"]
  const providerValues = providerFields.map((field) => data[field])
  if (providerValues.some((value) => value !== undefined) && providerValues.some((value) => typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value))) {
    throw new TypeError("Journal order provenance must contain all three stable provider identifiers")
  }
  const providerIdentity = providerValues.every((value) => value === undefined) ? {} : {
    providerInstanceId: data.providerInstanceId,
    providerType: data.providerType,
    accountId: data.accountId,
  }
  const symbol = requireString({
     value: data.symbol,
field: "symbol" 
  })
  if (!ORDER_SIDES.has(data.side)) {throw new TypeError("order side must be BUY or SELL")}
  const type = requireString({
     value: data.type,
field: "type" 
  })
  const price = requireDecimal({
    value: data.price,
    field: "price",
    positive: true,
  })
  const quantity = requireDecimal({
    value: data.quantity,
    field: "quantity",
    positive: true,
  })
  const ownership = requireJournalOrderOwnership({
    data,
    validateStrategySubmissionOwnership,
  })
  return {
    clientOrderId,
    ...providerIdentity,
    symbol,
    side: data.side,
    type,
    price,
    quantity,
    ...ownership,
  }
}


function assertSameIntent({
     current,
    next 
  }) {
  for (const field of ["clientOrderId", "providerInstanceId", "providerType", "accountId", "symbol", "side", "type", "price", "quantity", "purpose", "strategyId", "positionId", "cycleId"]) {
    const currentValue = field === "strategyId"
      ? normalizeJournalStrategyId(current[field])
      : current[field]
    const nextValue = field === "strategyId"
      ? normalizeJournalStrategyId(next[field])
      : next[field]
    if (currentValue !== nextValue) {
      throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: `Journal order event changed immutable ${  field  } for ${  current.clientOrderId}`,
    })
    }
  }
}


export function handleSubmissionRequestedEvent({
     data,
    sequence,
    state 
  }) {
  const intent = requireOrderIntent({
    data,
    validateStrategySubmissionOwnership: state.validateStrategySubmissionOwnership,
  })
  if (data.status !== "PENDING") {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: "Submission intent must record PENDING status",
    })
  }
  const existing = state.ordersByClientId.get(intent.clientOrderId)
  if (existing) {
    assertSameIntent({
     current: existing,
next: intent 
  })
    if (existing.submissionRequested) {
      return
    }
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: `Conflicting duplicate submission intent for ${intent.clientOrderId}`,
    })
  }
  const unresolvedCancellation = [...state.ordersByClientId.values()].find((order) =>
    order.symbol === intent.symbol && ["REQUESTED", "UNKNOWN"].includes(order.cancellationState)
  )
  if (unresolvedCancellation) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: `New order submission is journaled while a prior cancellation remains UNKNOWN for ${intent.symbol}`,
    })
  }
  state.ordersByClientId.set(intent.clientOrderId, {
    ...intent,
    submissionSequence: sequence,
    brokerOrderId: undefined,
    submissionRequested: true,
    submissionOutcome: "PENDING",
    exchangeStatusHint: "PENDING",
    cancellationState: "NONE",
    cancellationExecutedQuantity: undefined,
    cumulativeFillQuantity: "0",
    fillIds: [],
    requiresExchangeReconciliation: true,
  })
}


export function handleSubmittedEvent({
     data,
    name,
    state 
  }) {
  const intent = requireOrderIntent({
    data,
    validateStrategySubmissionOwnership: state.validateStrategySubmissionOwnership,
  })
  const order = requireProjectedOrder({
    state,
    clientOrderId: intent.clientOrderId,
    eventName: name,
  })
  assertSameIntent({
    current: order,
    next: intent,
  })
  const brokerOrderId = requireString({
     value: data.brokerOrderId,
field: "brokerOrderId" 
  })
  const status = requireString({
     value: data.status,
field: "status" 
  })
  const existingOwner = state.clientIdByBrokerId.get(brokerOrderId)
  if (existingOwner && existingOwner !== order.clientOrderId) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: `Broker order ID is assigned to multiple Harvester client order IDs: ${brokerOrderId}`,
    })
  }
  if (order.brokerOrderId !== undefined && order.brokerOrderId !== brokerOrderId) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: `Journal acknowledgement changed brokerOrderId for ${order.clientOrderId}`,
    })
  }
  if (order.submissionOutcome === "REJECTED") {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: `Rejected submission later received an acknowledgement for ${order.clientOrderId}`,
    })
  }
  order.brokerOrderId = brokerOrderId
  order.submissionOutcome = "ACKNOWLEDGED"
  order.exchangeStatusHint = status
  order.recoveryStatus = "UNKNOWN"
  order.requiresExchangeReconciliation = true
  state.clientIdByBrokerId.set(brokerOrderId, order.clientOrderId)
}


export function handleSubmissionFailedEvent({
     data,
    name,
    state 
  }) {
  const clientOrderId = requireString({
     value: data.clientOrderId,
field: "clientOrderId" 
  })
  const order = requireProjectedOrder({
    state,
    clientOrderId,
    eventName: name,
  })
  const intent = requireOrderIntent({
    data: {
      ...data,
      price: order.price,
      quantity: order.quantity,
      type: order.type,
    },
    validateStrategySubmissionOwnership: state.validateStrategySubmissionOwnership,
  })
  assertSameIntent({
     current: order,
next: intent 
  })
  if (!SUBMISSION_OUTCOMES.has(data.outcome)) {
    throw new TypeError("Invalid order submission outcome")
  }
  if (order.brokerOrderId !== undefined && data.outcome === "REJECTED") {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: "Acknowledged order cannot later have a definite submission rejection",
    })
  }
  order.submissionOutcome = data.outcome
  order.recoveryStatus = data.outcome === "REJECTED" ? "REJECTED" : "UNKNOWN"
  order.exchangeStatusHint = data.outcome === "REJECTED" ? "REJECTED" : "UNKNOWN"
  order.requiresExchangeReconciliation = data.outcome !== "REJECTED"
}


function registerCancellationBrokerIdentity({
     data,
    order,
    state 
  }) {
  const brokerOrderId = requireString({
     value: data.brokerOrderId,
    field: "brokerOrderId" 
  })
  if (order.brokerOrderId === undefined) {
    const existingOwner = state.clientIdByBrokerId.get(brokerOrderId)
    if (existingOwner && existingOwner !== order.clientOrderId) {
      throw new JournalProjectionError({
        code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
        message: "Cancellation intent brokerOrderId is already owned by another clientOrderId",
      })
    }
    order.brokerOrderId = brokerOrderId
    order.submissionOutcome = "ACKNOWLEDGED"
    order.exchangeStatusHint = "UNKNOWN"
    order.recoveryStatus = "UNKNOWN"
    state.clientIdByBrokerId.set(brokerOrderId, order.clientOrderId)
  } else if (order.brokerOrderId !== brokerOrderId) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: "Cancellation intent brokerOrderId conflicts with submission acknowledgement",
    })
  }
}


function validateCancellationIntentFacts({ data, order }) {
  assertJournalOrderFieldsMatch({
    data,
    order,
    fields: ["providerInstanceId", "providerType", "accountId", "symbol", "side", "type", "price", "quantity"],
    message: "Cancellation intent changed immutable order facts",
  })
  if (!["OPEN", "PARTIALLY_FILLED"].includes(data.status)) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: "Cancellation intent must record an active order status",
    })
  }
  const executedQuantity = requireDecimal({
    value: data.executedQuantity,
    field: "executedQuantity",
  })
  if (compareDecimal({
    left: executedQuantity,
    right: order.quantity,
  }) > 0) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: "Cancellation intent executed quantity exceeds original order quantity",
    })
  }
  if (compareDecimal({
    left: executedQuantity,
    right: order.cumulativeFillQuantity,
  }) < 0) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: "Cancellation intent executed quantity is behind journaled fills",
    })
  }
  return executedQuantity
}


function recordCancellationIntent({ data, sequence, executedQuantity, order }) {
  order.cancellationState = "REQUESTED"
  order.cancellationReason = requireString({
    value: data.reason,
    field: "cancellation reason",
  })
  order.cancellationSequence = sequence
  order.cancellationExecutedQuantity = executedQuantity
  order.requiresExchangeReconciliation = true
}


export function handleCancelRequestedEvent({ data, name, sequence, state }) {
  const clientOrderId = requireString({
    value: data.clientOrderId,
    field: "clientOrderId",
  })
  const order = requireProjectedOrder({
    state,
    clientOrderId,
    eventName: name,
  })
  if (order.submissionOutcome === "REJECTED") {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: `Cancellation intent references a definitively rejected submission: ${clientOrderId}`,
    })
  }
  if (order.cancellationState !== "NONE") {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: `Cancellation intent cannot be retried or duplicated before prior cancellation resolution: ${clientOrderId}`,
    })
  }
  registerCancellationBrokerIdentity({
     data,
    order,
    state 
  })
  const executedQuantity = validateCancellationIntentFacts({
     data,
    order 
  })
  recordCancellationIntent({
     data,
    sequence,
    executedQuantity,
    order 
  })
}


function validateConfirmedCancellationFacts({ data, order }) {
  assertJournalOrderFieldsMatch({
    data,
    order,
    fields: ["providerInstanceId", "providerType", "accountId", "brokerOrderId", "symbol", "side", "type", "price", "quantity"],
    message: "Confirmed cancellation conflicts with the owned order identity",
  })
  if (data.status !== "CANCELED") {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: "Confirmed cancellation conflicts with the owned order identity",
    })
  }
  const executedQuantity = requireDecimal({
    value: data.executedQuantity,
    field: "executedQuantity",
  })
  if (compareDecimal({
    left: executedQuantity,
    right: order.quantity,
  }) > 0) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: "Confirmed cancellation executed quantity exceeds original order quantity",
    })
  }
  if (compareDecimal({
    left: executedQuantity,
    right: order.cumulativeFillQuantity,
  }) < 0) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: "Confirmed cancellation executed quantity is behind journaled fills",
    })
  }
  return executedQuantity
}


export function handleCancelledEvent({ data, name, sequence, state }) {
  const clientOrderId = requireString({
    value: data.clientOrderId,
    field: "clientOrderId",
  })
  const order = requireProjectedOrder({
    state,
    clientOrderId,
    eventName: name,
  })
  if (order.cancellationState !== "REQUESTED") {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: "Confirmed cancellation has no preceding durable cancellation intent",
    })
  }
  const executedQuantity = validateConfirmedCancellationFacts({
     data,
    order 
  })
  order.cancellationState = "CANCELED"
  order.cancellationSequence = sequence
  order.cancellationExecutedQuantity = executedQuantity
  order.exchangeStatusHint = "CANCELED"
  order.recoveryStatus = "UNKNOWN"
  order.requiresExchangeReconciliation = true
}


function reconcileFailedCancellationBrokerIdentity({ data, order, state }) {
  if (data.brokerOrderId === undefined) {
    return
  }
  const brokerOrderId = requireString({
    value: data.brokerOrderId,
    field: "brokerOrderId",
  })
  if (order.brokerOrderId === undefined) {
    const existingOwner = state.clientIdByBrokerId.get(brokerOrderId)
    if (existingOwner && existingOwner !== order.clientOrderId) {
      throw new JournalProjectionError({
        code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
        message: "Cancellation failure brokerOrderId is already owned by another clientOrderId",
      })
    }
    order.brokerOrderId = brokerOrderId
    order.submissionOutcome = "ACKNOWLEDGED"
    order.exchangeStatusHint = "UNKNOWN"
    state.clientIdByBrokerId.set(brokerOrderId, order.clientOrderId)
  } else if (order.brokerOrderId !== brokerOrderId) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: "Cancellation failure changed brokerOrderId",
    })
  }
}


export function handleCancelFailedEvent({ data, name, sequence, state }) {
  const clientOrderId = requireString({
    value: data.clientOrderId,
    field: "clientOrderId",
  })
  const order = requireProjectedOrder({
    state,
    clientOrderId,
    eventName: name,
  })
  if (order.submissionOutcome === "REJECTED") {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: `Cancellation failure references a definitively rejected submission: ${clientOrderId}`,
    })
  }
  if (order.cancellationState !== "REQUESTED") {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
      message: `Cancellation failure has no preceding durable cancellation intent: ${clientOrderId}`,
    })
  }
  if (!CANCEL_OUTCOMES.has(data.outcome)) {
    throw new TypeError("Invalid order cancellation outcome")
  }
  assertJournalOrderFieldsMatch({
    data,
    order,
    fields: ["providerInstanceId", "providerType", "accountId", "symbol", "side"],
    message: "Cancellation failure conflicts with the owned order identity",
  })
  reconcileFailedCancellationBrokerIdentity({
     data,
    order,
    state 
  })
  order.cancellationState = "UNKNOWN"
  order.cancellationSequence = sequence
  order.recoveryStatus = "UNKNOWN"
  order.requiresExchangeReconciliation = true
}
