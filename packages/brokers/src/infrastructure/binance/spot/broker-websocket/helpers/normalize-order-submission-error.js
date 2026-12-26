import { BROKER_ERROR_CODES } from "../../../../../broker/broker-contract.js"

function hasAmbiguousOrderSubmissionOutcome({ error } = {}) {
  const status = error?.status
  return error?.outcomeUnknown === true ||
    (Number.isInteger(status) && (status === 408 || status === 409 || status >= 500))
}

function isDefiniteBinanceFilterRejection({ error } = {}) {
  return error?.code === -1013 &&
    typeof error.message === "string" &&
    error.message.startsWith("Filter failure:")
}

function isDefiniteBinancePostOnlyRejection({ error, order } = {}) {
  return order?.type === "LIMIT_MAKER" &&
    error?.code === -2010 &&
    error.message === "Order would immediately match and take."
}

function resolveBinanceOrderSubmissionErrorCode({ error, order, requestDispatched }) {
  if (!requestDispatched || hasAmbiguousOrderSubmissionOutcome({ error })) {
    return undefined
  }
  if (isDefiniteBinanceFilterRejection({ error })) {
    return BROKER_ERROR_CODES.DEFINITE_EXCHANGE_FILTER_REJECTED
  }
  if (isDefiniteBinancePostOnlyRejection({
    error,
    order,
  })) {
    return BROKER_ERROR_CODES.POST_ONLY_WOULD_TAKE
  }
  return undefined
}

function createOrderSubmissionErrorContext({ order } = {}) {
  const symbol = order?.market?.symbol ?? order?.symbol
  return {
    provider: "binance",
    ...(typeof order?.clientOrderId === "string"
      ? { clientOrderId: order.clientOrderId }
      : {}),
    ...(typeof symbol === "string"
      ? { symbol }
      : {}),
  }
}

/**
 * Translate a definite Binance order rejection into the shared Broker error vocabulary.
 * Unknown outcomes and unrelated provider errors are returned unchanged.
 */
export function normalizeBinanceOrderSubmissionError({
  error,
  order,
  requestDispatched,
} = {}) {
  const code = resolveBinanceOrderSubmissionErrorCode({
    error,
    order,
    requestDispatched,
  })
  if (code === undefined) {
    return error
  }
  const normalizedError = new Error(error.message, { cause: error })
  normalizedError.code = code
  normalizedError.outcomeUnknown = false
  normalizedError.context = Object.freeze(createOrderSubmissionErrorContext({ order }))
  return normalizedError
}
