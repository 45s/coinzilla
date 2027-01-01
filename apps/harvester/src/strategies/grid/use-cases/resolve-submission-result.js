import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
} from "../domain/runtime-error.js"

function isUnknownGridSubmissionOutcome(error) {
  return error?.outcomeUnknown === true ||
    /UNKNOWN|UNCONFIRMED/.test(error?.code ?? "")
}

function isDefiniteGridSubmissionRejection(error) {
  return error?.outcomeUnknown !== true &&
    (error?.code === "DEFINITE_EXCHANGE_FILTER_REJECTED" ||
      error?.code === "POST_ONLY_WOULD_TAKE")
}

function createUnknownGridSubmissionError(error) {
  const unknownError = createGridRuntimeError({
    code: GRID_RUNTIME_ERROR_CODES.ORDER_SUBMISSION_OUTCOME_UNKNOWN,
    message: "Grid order submission outcome is unknown; exact broker reconciliation is required before retrying.",
    context: {
      brokerErrorCode: typeof error?.code === "string" ? error.code : null,
      clientOrderId: typeof error?.clientOrderId === "string" ? error.clientOrderId : null,
      brokerOrderId: typeof error?.brokerOrderId === "string" ? error.brokerOrderId : null,
    },
    ...(error === undefined ? {} : { cause: error }),
  })
  unknownError.outcomeUnknown = true
  unknownError.clientOrderId = error?.clientOrderId
  unknownError.brokerOrderId = error?.brokerOrderId
  unknownError.order = error?.order
  return unknownError
}

function resolveFailedGridSubmission(result) {
  const error = result?.errors?.[0]
  if (isDefiniteGridSubmissionRejection(error)) {
    return {
      rejected: true,
      error,
    }
  }
  throw createUnknownGridSubmissionError(error)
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
  throw createUnknownGridSubmissionError()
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
