const NON_BLOCKING_HEALTH_STATUSES = new Set([
  "OBSERVING",
  "DEGRADED",
  "HEALTHY",
  "RECOVERED",
])

/**
 * Decide whether market-stream health evidence must hold market execution.
 *
 * Every routed source must declare the shared capability. Missing, unsupported,
 * unknown, or malformed capability evidence fails closed; only supported
 * providers with an allowed normalized health state can pass.
 */
export function isMarketStreamHealthBlocking({
  capabilityStatus,
  healthStatus,
} = {}) {
  if (capabilityStatus !== "SUPPORTED") {
    return true
  }
  return !NON_BLOCKING_HEALTH_STATUSES.has(healthStatus)
}
