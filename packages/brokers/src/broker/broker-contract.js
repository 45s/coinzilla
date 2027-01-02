/** @typedef {"NOT_SENT"|"REJECTED"|"CONFIRMED"|"OUTCOME_UNKNOWN"} BrokerMutationOutcome */

/**
 * @template T
 * @typedef {object} BrokerOperationResult
 * @property {boolean} ok
 * @property {T} [data]
 * @property {Error[]} [errors]
 * @property {BrokerMutationOutcome} [mutationOutcome]
 */

/** @typedef {object} BrokerSubscription
 * @property {() => Promise<void>} unsubscribe
 */

/**
 * Exact provider-owned manual-order projection for workflows that must verify and
 * recreate an existing order without relying on the legacy numeric Order entity.
 *
 * @typedef {object} BrokerManualOrderSnapshot
 * @property {string} brokerOrderId - Unique only within the returned symbol; retain the symbol as part of the order identity.
 * @property {string} clientOrderId
 * @property {string} symbol
 * @property {"BUY"|"SELL"} side
 * @property {string} type
 * @property {string} status
 * @property {string} originalQuantity
 * @property {string} executedQuantity
 * @property {string} remainingQuantity
 * @property {string} limitPrice
 * @property {string} timeInForce
 * @property {string} [expiryTime]
 * @property {{selfTradePreventionMode?: string}} [executionPolicy]
 */

/**
 * Current provider-verified price bounds for one symbol and order side.
 *
 * @typedef {object} BrokerOrderPriceBounds
 * @property {"SUPPORTED"|"NOT_APPLICABLE"} status
 * @property {string} symbol
 * @property {"BUY"|"SELL"} side
 * @property {string} [minPrice]
 * @property {string} [maxPrice]
 * @property {number} [observedAt]
 * @property {string} [source]
 */

/**
 * Exchange-neutral operations required from every Broker implementation.
 *
 * @typedef {object} Broker
 * @property {() => Promise<void>} connect
 * @property {() => Promise<void>} disconnect
 * @property {(input?: object) => Promise<BrokerOperationResult<unknown>>} getBalances
 * @property {(input?: object) => Promise<BrokerOperationResult<unknown>>} getAccountSnapshot
 * @property {() => Promise<BrokerOperationResult<unknown>>} getServerTime
 * @property {() => Promise<BrokerOperationResult<unknown>>} getExchangeMarkets
 * @property {(input?: object) => Promise<BrokerOperationResult<unknown>>} getOpenOrders
 * @property {(input: {symbol: string}) => Promise<BrokerOperationResult<BrokerManualOrderSnapshot[]>>} [getManualOpenOrders]
 * @property {(input: {symbol: string, orderId: string|number}) => Promise<BrokerOperationResult<BrokerManualOrderSnapshot|null>>} [getManualOrder]
 * @property {(input?: object) => Promise<BrokerOperationResult<unknown>>} getCanonicalOrder
 * @property {(input?: object) => Promise<BrokerOperationResult<unknown>>} getCanonicalOrderHistory
 * @property {(input?: object) => Promise<BrokerOperationResult<unknown>>} getFills
 * @property {(input: object) => Promise<BrokerOperationResult<unknown>>} getPrices
 * @property {(input?: object) => Promise<BrokerOperationResult<unknown>>} getCandles
 * @property {(input: object) => Promise<BrokerOperationResult<unknown>>} createCanonicalOrder
 * @property {(input: {symbol: string, side: "BUY"|"SELL"}) => Promise<BrokerOperationResult<BrokerOrderPriceBounds>>} [getOrderPriceBounds]
 * @property {(input: object) => Promise<BrokerOperationResult<unknown>>} cancelOrder
 * @property {(input: object) => Promise<BrokerOperationResult<unknown>>} cancelAllOpenOrders
 * @property {(input: object) => Promise<BrokerOperationResult<unknown>>} subscribeForPrices
 * @property {(input: object) => Promise<BrokerOperationResult<unknown>>} subscribeForCandles
 * @property {(input: object) => Promise<BrokerOperationResult<unknown>>} subscribeForBookTicker
 * @property {(input: object) => Promise<BrokerOperationResult<unknown>>} subscribeForUserData
 */

export const BROKER_METHODS = Object.freeze([
  "connect",
  "disconnect",
  "getBalances",
  "getAccountSnapshot",
  "getServerTime",
  "getExchangeMarkets",
  "getOpenOrders",
  "getCanonicalOrder",
  "getCanonicalOrderHistory",
  "getFills",
  "getPrices",
  "getCandles",
  "createCanonicalOrder",
  "cancelOrder",
  "cancelAllOpenOrders",
  "subscribeForPrices",
  "subscribeForCandles",
  "subscribeForBookTicker",
  "subscribeForUserData",
])

/**
 * Existing public methods retained for compatibility. These methods are not
 * aliases for canonical operations unless explicitly documented in BROKER_API.md.
 */
export const BROKER_OPTIONAL_METHODS = Object.freeze([
  "getOrderPriceBounds",
  "getManualOpenOrders",
  "getManualOrder",
])

export const BROKER_COMPATIBILITY_METHODS = Object.freeze([
  "getAssets",
  "getOrder",
  "getOrderHistory",
  "getMyTrades",
  "getPrice",
  "createOrder",
  "getSymbolFilters",
])

/** Stable semantic order errors; each provider adapter maps its native protocol into this vocabulary. */
export const BROKER_ERROR_CODES = Object.freeze({
  DEFINITE_EXCHANGE_FILTER_REJECTED: "DEFINITE_EXCHANGE_FILTER_REJECTED",
  POST_ONLY_WOULD_TAKE: "POST_ONLY_WOULD_TAKE",
  ORDER_PRICE_BOUNDS_UNAVAILABLE: "ORDER_PRICE_BOUNDS_UNAVAILABLE",
})

export const BROKER_MUTATION_OUTCOMES = Object.freeze([
  "NOT_SENT",
  "REJECTED",
  "CONFIRMED",
  "OUTCOME_UNKNOWN",
])

/**
 * Validate a structural Broker implementation.
 *
 * @param {{broker: object}} input
 * @returns {Broker}
 */
export function assertBrokerContract({ broker } = {}) {
  if (broker === null || typeof broker !== "object" || Array.isArray(broker)) {
    throw new TypeError("Broker implementation must be an object")
  }

  const requiredMethods = [
    ...BROKER_METHODS,
    ...BROKER_COMPATIBILITY_METHODS,
  ]
  const missingMethods = requiredMethods.filter((method) =>
    typeof broker[method] !== "function",
  )
  if (missingMethods.length > 0) {
    throw new TypeError(`Broker implementation is missing required methods: ${missingMethods.join(", ")}`)
  }
  const invalidOptionalMethods = BROKER_OPTIONAL_METHODS.filter((method) =>
    broker[method] !== undefined && typeof broker[method] !== "function",
  )
  if (invalidOptionalMethods.length > 0) {
    throw new TypeError(`Broker implementation has invalid optional methods: ${invalidOptionalMethods.join(", ")}`)
  }
  return broker
}

function isAmbiguousMutationStatus({ status }) {
  return Number.isInteger(status) &&
    (status === 408 || status === 409 || status >= 500)
}

function isRejectedMutationStatus({ status }) {
  return Number.isInteger(status) && status >= 400
}

/**
 * Classify a failed mutation using transport evidence, never by guessing from message text.
 *
 * @param {{error?: Error & {status?: number|null, outcomeUnknown?: boolean}, requestDispatched?: boolean}} input
 * @returns {BrokerMutationOutcome}
 */
export function getBrokerMutationOutcome({ error, requestDispatched = false } = {}) {
  if (error?.outcomeUnknown === true || isAmbiguousMutationStatus({ status: error?.status })) {
    return "OUTCOME_UNKNOWN"
  }
  if (isRejectedMutationStatus({ status: error?.status })) {
    return "REJECTED"
  }
  if (error?.outcomeUnknown === false) {
    return "NOT_SENT"
  }
  return requestDispatched ? "OUTCOME_UNKNOWN" : "NOT_SENT"
}
