export const BROKER_PORT_METHODS = Object.freeze([
  "connect",
  "disconnect",
  "placeOrder",
  "cancelOrder",
  "getOpenOrders",
  "getFills",
  "getCanonicalOrderHistory",
  "getCanonicalOrder",
  "getAccountSnapshot",
  "getSymbolFilters",
  "getExchangeMarkets",
  "getPrices",
  "getCandles",
  "subscribeForPrices",
  "subscribeForCandles",
  "subscribeForBookTicker",
  "subscribeForUserData",
])

export const BROKER_PORT_OPTIONAL_METHODS = Object.freeze([
  "getOrderPriceBounds",
])

/**
 * Validate the structural application port at the composition boundary.
 * The application owns this contract; infrastructure supplies its implementation.
 */
export function assertBrokerPort({ broker } = {}) {
  if (broker === null || typeof broker !== "object") {
    throw new TypeError("Harvester broker port must be an object")
  }

  const missing = BROKER_PORT_METHODS.filter(
    (method) => typeof broker[method] !== "function",
  )

  if (missing.length > 0) {
    throw new TypeError(`Harvester broker port is missing methods: ${missing.join(", ")}`)
  }
  const invalidOptionalMethods = BROKER_PORT_OPTIONAL_METHODS.filter((method) =>
    broker[method] !== undefined && typeof broker[method] !== "function",
  )
  if (invalidOptionalMethods.length > 0) {
    throw new TypeError(`Harvester broker port has invalid optional methods: ${invalidOptionalMethods.join(", ")}`)
  }

  return broker
}
