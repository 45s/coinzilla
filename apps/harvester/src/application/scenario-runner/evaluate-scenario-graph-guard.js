function isPlainRecord(value) {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
}

function evaluateInputEqualsGuard({
      guard,
      input,
    }) {
  return typeof guard.key === "string" &&
    isPlainRecord(input) &&
    Object.hasOwn(input, guard.key) &&
    Object.is(input[guard.key], guard.value)
}

function evaluateOrderStatusGuard({
      guard,
      businessState,
    }) {
  if (!["BUY", "SELL"].includes(guard.side) || typeof guard.status !== "string" ||
      !isPlainRecord(businessState)) {
    return false
  }
  if (guard.strategyId !== undefined) {
    if (typeof guard.strategyId !== "string" || !Array.isArray(businessState.orders)) {
      return false
    }
    const order = businessState.orders
      .filter((candidate) =>
        isPlainRecord(candidate) &&
        candidate.strategyId === guard.strategyId &&
        candidate.side === guard.side)
      .at(-1)
    return order?.status === guard.status
  }
  const statusKey = guard.side === "BUY" ? "buyOrderStatus" : "sellOrderStatus"
  return businessState[statusKey] === guard.status
}

/** Evaluate the bounded declarative guard language used by graph sessions. */
export function evaluateScenarioGraphGuard({ guard, input, businessState } = {}) {
  if (guard === undefined || guard === null) {
    return true
  }
  if (!isPlainRecord(guard)) {
    return false
  }
  if (guard.type === "input-equals") {
    return evaluateInputEqualsGuard({
      guard,
      input,
    })
  }
  if (guard.type === "order-status") {
    return evaluateOrderStatusGuard({
      guard,
      businessState,
    })
  }
  return false
}

/** Return only outgoing transition IDs whose declarative guards are currently satisfied. */
export function getAvailableScenarioGraphTransitionIds({
  graph,
  currentNodeId,
  input,
  businessState,
} = {}) {
  if (!isPlainRecord(graph) || !Array.isArray(graph.transitions) ||
      typeof currentNodeId !== "string") {
    return []
  }
  return graph.transitions
    .filter((transition) =>
      transition.from === currentNodeId &&
      evaluateScenarioGraphGuard({
        guard: transition.guard,
        input,
        businessState,
      }))
    .map((transition) => transition.id)
}
