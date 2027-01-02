import { classifySubmissionFailure } from "../../../use-cases/submission-failure-handling.js"
import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
  GridRuntimeError,
} from "../domain/runtime-error.js"
import { traceGridOrder } from "./trace-order.js"

function createUnresolvedSubmissionOrder({
  error,
  side,
  price,
}) {
  const clientOrderId = error.clientOrderId ?? error.order?.clientOrderId
  const brokerOrderId = error.brokerOrderId ?? error.order?.brokerOrderId
  return {
    side,
    price,
    ...(clientOrderId === undefined ? {} : { clientOrderId }),
    ...(brokerOrderId === undefined ? {} : { brokerOrderId }),
  }
}

function isDefiniteGridSubmissionRejection({ error,
  order }) {
  return classifySubmissionFailure({ error,
    order }).definiteRejection === true
}

function createGridSubmissionFailure({ context,
  error,
  order,
  side,
  price,
  definiteRejection }) {
  if (error instanceof GridRuntimeError) {
    return error
  }
  return createGridRuntimeError({
    code: definiteRejection
      ? GRID_RUNTIME_ERROR_CODES.ORDER_SUBMISSION_REJECTED
      : GRID_RUNTIME_ERROR_CODES.ORDER_SUBMISSION_OUTCOME_UNKNOWN,
    message: definiteRejection
      ? "Grid broker definitively rejected the submitted order."
      : "Grid order submission failed before a broker acknowledgement could be confirmed; exact reconciliation is required.",
    cause: error,
    context: {
      symbol: context.settings.symbol,
      side,
      price,
      orderType: order?.type ?? null,
      brokerErrorCode: error?.code ?? null,
    },
  })
}

function getGridSubmissionFailureIdentity(error) {
  return {
    clientOrderId: error?.clientOrderId ?? error?.order?.clientOrderId,
    brokerOrderId: error?.brokerOrderId ?? error?.order?.brokerOrderId,
  }
}

function getGridSubmissionFailureBrokerDetails(error) {
  const wrappedRuntimeError = error instanceof GridRuntimeError
  return {
    brokerErrorCode: error?.cause?.code ?? (wrappedRuntimeError ? undefined : error?.code),
    brokerErrorMessage: error?.cause?.message ?? (wrappedRuntimeError ? undefined : error?.message),
  }
}

function markGridSubmissionUnresolved({ context,
  failure,
  side,
  price }) {
  context.submissionUnresolved = true
  context.unresolvedSubmissionOrder = createUnresolvedSubmissionOrder({
    error: failure,
    side,
    price,
  })
}

function enrichGridSubmissionFailure({ context,
  failure,
  error,
  side,
  price,
  definiteRejection }) {
  failure.outcomeUnknown = !definiteRejection
  Object.assign(
    failure,
    getGridSubmissionFailureIdentity(error),
    getGridSubmissionFailureBrokerDetails(error),
  )
  if (!definiteRejection) {
    markGridSubmissionUnresolved({
      context,
      failure,
      side,
      price,
    })
  }
}

function traceGridSubmissionFailureResult({ context,
  failure,
  side,
  price,
  definiteRejection }) {
  traceGridOrder({
    context,
    stage: "order.submission.failure",
    details: {
      side,
      price,
      outcome: definiteRejection ? "REJECTED" : "UNKNOWN",
      rejected: definiteRejection,
      unknown: !definiteRejection,
      reasonCode: failure.code,
      reason: `REASON: ${failure.message}`,
      errorName: failure.name,
      errorCode: failure.code,
      errorMessage: failure.message,
      brokerErrorCode: failure.brokerErrorCode,
      brokerErrorMessage: failure.brokerErrorMessage,
      clientOrderId: failure.clientOrderId,
      brokerOrderId: failure.brokerOrderId,
      error: failure,
    },
  })
}

function createGridSubmissionFailureResult({ failure,
  definiteRejection }) {
  return {
    ...(definiteRejection ? { rejected: true } : { unknown: true,
      deferred: true }),
    error: failure,
    reasonCode: failure.code,
    reason: failure.message,
  }
}

function handleGridOrderSubmissionFailure({ context,
  error,
  order,
  side,
  price }) {
  const definiteRejection = isDefiniteGridSubmissionRejection({ error,
    order })
  const failure = createGridSubmissionFailure({
    context,
    error,
    order,
    side,
    price,
    definiteRejection,
  })
  enrichGridSubmissionFailure({
    context,
    failure,
    error,
    side,
    price,
    definiteRejection,
  })
  traceGridSubmissionFailureResult({
    context,
    failure,
    side,
    price,
    definiteRejection,
  })
  context.logger.error({
    message: "Grid order submission failed",
    symbol: context.settings.symbol,
    side,
    price,
    error: failure,
  })
  return createGridSubmissionFailureResult({ failure,
    definiteRejection })
}


function getSubmittedGridOrderFailureCode(definiteRejection) {
  return definiteRejection
    ? GRID_RUNTIME_ERROR_CODES.ORDER_SUBMISSION_REJECTED
    : GRID_RUNTIME_ERROR_CODES.ORDER_SUBMISSION_OUTCOME_UNKNOWN
}

function getSubmittedGridOrderFailureMessage(definiteRejection) {
  return definiteRejection
    ? "Grid broker definitively rejected the submitted order."
    : "Grid submission port returned an unknown outcome; exact broker/client order identity reconciliation is required."
}

function attachSubmittedGridOrderFailureMetadata({ failure,
  submitted }) {
  failure.outcomeUnknown = submitted.rejected !== true
  failure.clientOrderId = submitted.clientOrderId ?? failure.clientOrderId
  failure.brokerOrderId = submitted.brokerOrderId ?? failure.brokerOrderId
  failure.brokerErrorCode = submitted.error?.code ?? failure.cause?.code
  failure.brokerErrorMessage = submitted.error?.message ?? failure.cause?.message
}

function createSubmittedGridOrderFailure({ context,
  submitted,
  order,
  side,
  price }) {
  const definiteRejection = submitted.rejected === true
  const failure = submitted.error instanceof GridRuntimeError
    ? submitted.error
    : createGridRuntimeError({
        code: getSubmittedGridOrderFailureCode(definiteRejection),
        message: getSubmittedGridOrderFailureMessage(definiteRejection),
        ...(submitted.error === undefined ? {} : { cause: submitted.error }),
        context: {
          symbol: context.settings.symbol,
          side,
          price,
          orderType: order.type,
          brokerErrorCode: submitted.error?.code ?? null,
        },
      })
  attachSubmittedGridOrderFailureMetadata({ failure,
    submitted })
  if (!definiteRejection) {
    markGridSubmissionUnresolved({
      context,
      failure,
      side,
      price,
    })
  }
  context.logger.error({
    message: "Grid order submission failed",
    symbol: context.settings.symbol,
    side,
    price,
    error: failure,
  })
  return {
    ...submitted,
    error: failure,
    reasonCode: failure.code,
    reason: failure.message,
  }
}

export { createSubmittedGridOrderFailure,
  handleGridOrderSubmissionFailure }
