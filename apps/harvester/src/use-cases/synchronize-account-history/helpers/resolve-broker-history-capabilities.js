const REQUIRED_HISTORY_CAPABILITIES = Object.freeze([
  "READ_CANONICAL_ORDER_HISTORY",
  "READ_CANONICAL_ORDER",
  "READ_FILLS",
])

function readCapabilityStatus({ broker, type } = {}) {
  const getStatus = broker?.capabilities?.getStatus
  if (typeof getStatus === "function") {
    return getStatus.call(broker.capabilities, {
      type,
    })
  }
  const declaredCapability = broker?.capabilities?.capabilities?.find(
    (capability) => capability?.type === type,
  )
  if (typeof declaredCapability?.status === "string") {
    return declaredCapability.status
  }
  if (type === "READ_OPEN_ORDERS" && typeof broker?.getOpenOrders === "function") {
    return "SUPPORTED"
  }
  return "UNKNOWN"
}

export function resolveBrokerHistoryCapabilities({ broker } = {}) {
  return {
    missingRequired: REQUIRED_HISTORY_CAPABILITIES.filter((type) =>
      readCapabilityStatus({
      broker,
      type,
    }) !== "SUPPORTED"),
    skipOpenOrdersSnapshot: readCapabilityStatus({
      broker,
      type: "READ_OPEN_ORDERS",
    }) !== "SUPPORTED",
  }
}
