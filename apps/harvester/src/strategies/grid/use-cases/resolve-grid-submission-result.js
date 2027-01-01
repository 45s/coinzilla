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

export function resolveGridSubmissionResult(result) {
  if (result?.ok !== true) {
    const error = result?.errors?.[0] ?? new Error("Grid order submission was not acknowledged")
    if (isUnknownGridSubmissionOutcome(error)) {
      throw createUnknownGridSubmissionError(error)
    }
    return {
      rejected: true,
      error,
    }
  }
  if (result.data?.deferred === true) {
    return {
      deferred: true,
      reasonCode: result.data.reasonCode ?? result.data.reason ?? null,
      reason: result.data.explanation ?? result.data.reason ?? null,
    }
  }
  const submittedOrder = result.data?.submittedOrders?.[0]
  if (submittedOrder) {
    return submittedOrder
  }
  const error = new Error(result.data?.explanation ??
    "Grid order submission returned no acknowledged order")
  error.outcomeUnknown = true
  throw error
}
