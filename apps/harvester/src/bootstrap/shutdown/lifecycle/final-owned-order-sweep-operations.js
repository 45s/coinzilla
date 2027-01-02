import { ShutdownSafetyProofError } from "../diagnostics/shutdown-errors.js"

const TERMINAL_ORDER_STATUSES = new Set([
  "FILLED",
  "CANCELED",
  "EXPIRED",
  "REJECTED",
])

function getFinalOwnedOrderOperationErrors(result) {
  if (result?.errors?.length > 0) {
    return result.errors
  }
  if (result?.error) {
    return [result.error]
  }
  return [new ShutdownSafetyProofError({
    code: "FINAL_OWNED_ORDER_OPERATION_OUTCOME_UNKNOWN",
    message: "The final owned-order shutdown operation returned no authoritative success result",
  })]
}
async function executeFinalOwnedOrderOperation({ tradingEngine,
  operationName } = {}) {
  const operation = tradingEngine?.[operationName]
  if (typeof operation !== "function") {
    return [{
      operation: operationName,
      error: new ShutdownSafetyProofError({
        code: "OWNED_ORDER_SHUTDOWN_WORKFLOW_UNAVAILABLE",
        message: `The final owned-order shutdown operation ${operationName} is unavailable`,
      }),
    }]
  }
  try {
    const result = await operation.call(tradingEngine)
    if (result?.ok === true) {
      return []
    }
    return getFinalOwnedOrderOperationErrors(result).map((error) => ({
      operation: operationName,
      error,
    }))
  } catch (error) {
    return [{
      operation: operationName,
      error,
    }]
  }
}
function matchesReportedOrderIdentity({
        report,
        order,
      }) {
  if (report.brokerOrderId) {
    return order.brokerOrderId === report.brokerOrderId
  }
  if (report.clientOrderId) {
    return order.clientOrderId === report.clientOrderId
  }
  return false
}
function getReportedUnresolvedOrders({ tradingEngine,
  failures,
  terminalOrderStatuses = TERMINAL_ORDER_STATUSES,
} = {}) {
  const reports = failures.flatMap(({ error }) =>
    Array.isArray(error?.unresolvedOrders) ? error.unresolvedOrders : [])
  let orders
  try {
    orders = tradingEngine.getOrders()
  } catch {
    return reports
  }
  if (!Array.isArray(orders)) {
    return reports
  }
  return reports.filter((report) => {
    const currentOrder = orders.find((order) =>
      matchesReportedOrderIdentity({
        report,
        order,
      }))
    return !currentOrder || !terminalOrderStatuses.has(currentOrder.status)
  })
}
function mergeUnresolvedOrderReports({ reportedOrders,
  registryOrders } = {}) {
  const ordersByIdentity = new Map()
  for (const order of reportedOrders) {
    ordersByIdentity.set(JSON.stringify([
      order.clientOrderId ?? null,
      order.brokerOrderId ?? null,
    ]), order)
  }
  for (const order of registryOrders) {
    ordersByIdentity.set(JSON.stringify([
      order.clientOrderId ?? null,
      order.brokerOrderId ?? null,
    ]), order)
  }
  return [...ordersByIdentity.values()]
}
function createFinalOwnedOrderSweepError({
  failures,
  registryUnresolvedOrders = [],
  reportedUnresolvedOrders = [],
} = {}) {
  const unresolvedOrders = mergeUnresolvedOrderReports({
    reportedOrders: reportedUnresolvedOrders,
    registryOrders: registryUnresolvedOrders,
  })
  const attempts = failures.flatMap(({ error }) =>
    Array.isArray(error?.cancellationAttempts) ? error.cancellationAttempts : [])
  const report = failures.map(({ operation,
    error,
    pass }) => ({
    pass,
    operation,
    code: error?.code ?? "UNKNOWN_FAILURE",
    message: error?.message ?? String(error),
  }))
  const message = unresolvedOrders.length > 0
    ? `Shutdown safety could not be proven: the final owned-order sweep could not prove terminality for ${unresolvedOrders.length} order(s): ${JSON.stringify(unresolvedOrders)}. Operation failures: ${JSON.stringify(report)}`
    : `Shutdown safety could not be proven: the final owned-order sweep failed in ${failures.length} operation(s): ${JSON.stringify(report)}`
  const error = new ShutdownSafetyProofError({
    code: unresolvedOrders.length > 0
      ? "UNRESOLVED_OWNED_ORDERS_REMAIN"
      : "FINAL_OWNED_ORDER_SWEEP_FAILED",
    message,
    unresolvedOrders,
  })
  error.failures = Object.freeze(report.map((failure) => Object.freeze(failure)))
  error.unresolvedOrders = Object.freeze([...unresolvedOrders])
  error.cancellationAttempts = Object.freeze(attempts)
  return error
}



export {
  createFinalOwnedOrderSweepError,
  executeFinalOwnedOrderOperation,
  getReportedUnresolvedOrders,
}
