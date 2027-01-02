import { traceGridOrder } from "./trace-order.js"

function getGridSubmissionOutcome(result) {
  if (result?.unknown === true) {
    return "UNKNOWN"
  }
  if (result?.rejected === true) {
    return "REJECTED"
  }
  if (result?.deferred === true) {
    return "DEFERRED"
  }
  return "PORT_RETURNED"
}

export function traceGridSubmissionInput({ context,
  order,
  startedAt }) {
  traceGridOrder({
    context,
    stage: "order.submission.input",
    details: {
      side: order.side,
      type: order.type,
      timeInForce: order.timeInForce,
      price: order.price,
      quantity: order.quantity,
      startedAt,
      outcome: "DISPATCHING",
      reason: "REASON: Grid order passed local validation and duplicate checks; the ownership-aware submission port is being invoked.",
    },
  })
}

function getGridSubmissionStatusDetails(result) {
  return {
    outcome: getGridSubmissionOutcome(result),
    deferred: result?.deferred === true,
    rejected: result?.rejected === true,
    unknown: result?.unknown === true,
  }
}

function getGridSubmissionReasonDetails(result) {
  return {
    reasonCode: result?.reasonCode ?? result?.error?.code,
    reason: result?.reason ?? result?.error?.message,
    error: result?.error,
  }
}

function getGridSubmissionIdentityDetails(result) {
  return {
    clientOrderId: result?.clientOrderId,
    brokerOrderId: result?.brokerOrderId,
    orderId: result?.brokerOrderId ?? result?.orderId ?? result?.id,
  }
}

export function traceGridSubmissionOutput({ context,
  order,
  result,
  startedAt }) {
  traceGridOrder({
    context,
    stage: "order.submission.output",
    details: {
      side: order.side,
      type: order.type,
      price: order.price,
      quantity: order.quantity,
      ...getGridSubmissionStatusDetails(result),
      ...getGridSubmissionReasonDetails(result),
      ...getGridSubmissionIdentityDetails(result),
      durationMs: Math.max(0, context.now() - startedAt),
    },
  })
}

export function traceGridSubmissionFailure({ context,
  order,
  error,
  startedAt }) {
  traceGridOrder({
    context,
    stage: "order.submission.threw",
    details: {
      side: order.side,
      price: order.price,
      quantity: order.quantity,
      outcome: "THREW",
      errorName: error?.name,
      errorCode: error?.code,
      errorMessage: error?.message,
      error,
      durationMs: Math.max(0, context.now() - startedAt),
    },
  })
}

