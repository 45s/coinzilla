import { ShutdownSafetyProofError } from "../diagnostics/shutdown-errors.js"

const TERMINAL_ORDER_STATUSES = new Set([
  "FILLED",
  "CANCELED",
  "EXPIRED",
  "REJECTED",
])

function getUnresolvedOwnedOrders({ tradingEngine } = {}) {
  if (typeof tradingEngine?.getOrders !== "function") {
    throw new ShutdownSafetyProofError({
      code: "OWNED_ORDER_REGISTRY_UNAVAILABLE",
      message: "Trading is enabled but the shared owned-order registry is unavailable; shutdown cannot prove that every strategy order is terminal",
    })
  }
  const orders = tradingEngine.getOrders()
  if (!Array.isArray(orders)) {
    throw new ShutdownSafetyProofError({
      code: "OWNED_ORDER_REGISTRY_INVALID",
      message: "The shared owned-order registry did not return a complete order collection",
    })
  }
  const unresolvedOrders = []
  for (const order of orders) {
    if (TERMINAL_ORDER_STATUSES.has(order?.status)) {
      continue
    }
    let ownership
    try {
      ownership = tradingEngine.getOrderOwnership?.({
        clientOrderId: order?.clientOrderId,
        brokerOrderId: order?.brokerOrderId,
      })
    } catch {
      ownership = undefined
    }
    unresolvedOrders.push(Object.freeze({
      strategyId: ownership?.strategyId ?? null,
      market: order?.market?.symbol ?? null,
      side: order?.side ?? null,
      clientOrderId: order?.clientOrderId ?? null,
      brokerOrderId: order?.brokerOrderId ?? null,
      status: order?.status ?? null,
      reason: ownership?.strategyId
        ? "OWNED_ORDER_NOT_TERMINAL"
        : "ORDER_OWNERSHIP_UNPROVEN",
    }))
  }
  return Object.freeze(unresolvedOrders)
}

function assertNoUnresolvedOwnedOrders(context) {
  if (!context.tradingEnabled) {
    return
  }
  const unresolvedOrders = getUnresolvedOwnedOrders({
    tradingEngine: context.tradingEngine,
  })
  if (unresolvedOrders.length > 0) {
    throw new ShutdownSafetyProofError({
      code: "UNRESOLVED_OWNED_ORDERS_REMAIN",
      message: `Shutdown safety proof found ${unresolvedOrders.length} bot-owned or ownership-ambiguous exchange order(s) that are not terminal: ${JSON.stringify(unresolvedOrders)}`,
      unresolvedOrders,
    })
  }
}

async function proveStrategySafety(context) {
  const participants = context.strategyShutdownCoordinator.getSafetySnapshot()
  if (context.tradingEnabled && participants.length === 0) {
    throw new ShutdownSafetyProofError({
      code: "NO_STRATEGY_SHUTDOWN_PARTICIPANTS",
      message: "Trading is enabled but no strategy shutdown participant is registered",
    })
  }
  const result = await context.failureRecorder.runPhaseSafely({
    phase: "STRATEGY_SHUTDOWN_SAFETY",
    operation: () => context.strategyShutdownCoordinator.waitUntilSafe(),
    timeoutMs: null,
    stage: "STRATEGY_SHUTDOWN_SAFETY",
    message: "Strategy shutdown safety could not be proven",
    auditReason: "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN",
  })
  if (result?.ok === false) {
    throw result.errors?.[0] ?? new Error("Strategy shutdown safety could not be proven")
  }
  if (!context.strategyShutdownCoordinator.isSafeToShutdown()) {
    throw new ShutdownSafetyProofError({
      code: "STRATEGY_SHUTDOWN_SAFETY_INVALIDATED",
      message: "At least one strategy invalidated its shutdown safety marker",
    })
  }
  // Strategy participants may have strategy-specific gaps. The shared registry
  // is the final cross-strategy barrier: no owner may leave an active or unknown
  // exchange order behind, and an unclassifiable registered order fails closed.
  assertNoUnresolvedOwnedOrders(context)
}
export { proveStrategySafety }
