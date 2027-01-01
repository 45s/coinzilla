function isUnknownGridSubmissionOutcome(error) {
  return error?.outcomeUnknown === true ||
    /UNKNOWN|UNCONFIRMED/.test(error?.code ?? "")
}

function createUnknownGridSubmissionError(error) {
  const unknownError = new Error(error.message, { cause: error })
  unknownError.code = error.code
  unknownError.outcomeUnknown = true
  unknownError.clientOrderId = error.clientOrderId
  unknownError.brokerOrderId = error.brokerOrderId
  unknownError.order = error.order
  return unknownError
}

function resolveFailedGridSubmission(result) {
  const error = result?.errors?.[0] ?? new Error("Grid order submission was not acknowledged")
  if (isUnknownGridSubmissionOutcome(error)) {
    throw createUnknownGridSubmissionError(error)
  }
  return {
    rejected: true,
    error,
  }
}

function resolveDeferredGridSubmission(data) {
  return {
    deferred: true,
    reasonCode: data.reasonCode ?? data.reason ?? null,
    reason: data.explanation ?? data.reason ?? null,
  }
}

function resolveAcknowledgedGridSubmission(data) {
  const submittedOrder = data?.submittedOrders?.[0]
  if (submittedOrder) {
    return submittedOrder
  }
  const error = new Error(data?.explanation ??
    "Grid order submission returned no acknowledged order")
  error.outcomeUnknown = true
  throw error
}

export function resolveGridSubmissionResult(result) {
  if (result?.ok !== true) {
    return resolveFailedGridSubmission(result)
  }
  if (result.data?.deferred === true) {
    return resolveDeferredGridSubmission(result.data)
  }
  return resolveAcknowledgedGridSubmission(result.data)
}
