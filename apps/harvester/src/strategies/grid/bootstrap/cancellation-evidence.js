import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
} from "../domain/runtime-error.js"

function isGridTerminalOrder(order) {
  return [
    "FILLED",
    "CANCELED",
    "CANCELLED",
    "REJECTED",
    "EXPIRED",
  ].includes(order?.status)
}

function getAllGridOwnedOrders({ engine,
  symbol }) {
  return engine.getOrders()
    .filter((order) => order.market?.symbol === symbol)
    .filter((order) => engine.getOrderOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })?.strategyId === StrategyId.GRID)
}

function getGridOwnedOrders({ engine,
  symbol }) {
  return getAllGridOwnedOrders({ engine,
    symbol })
    .filter((order) => !isGridTerminalOrder(order))
}


function findReconciledGridSubmission({ engine,
  symbol,
  unresolvedSubmissionOrder }) {
  const { clientOrderId,
    brokerOrderId } = unresolvedSubmissionOrder ?? {}
  const hasClientOrderId = clientOrderId !== undefined && clientOrderId !== null
  const hasBrokerOrderId = brokerOrderId !== undefined && brokerOrderId !== null
  if (!hasClientOrderId && !hasBrokerOrderId) {
    return undefined
  }
  return getAllGridOwnedOrders({
    engine,
    symbol,
  }).find((order) => (
    (!hasClientOrderId || order.clientOrderId === clientOrderId) &&
    (!hasBrokerOrderId || order.brokerOrderId === brokerOrderId)
  ))
}

function getGridCancellationErrors({
  symbol,
  failedCancellations,
  remainingOrders,
  reconciliation,
}) {
  const remainingOrderIds = new Set(remainingOrders.map((order) =>
    order.brokerOrderId ?? order.clientOrderId))
  const errors = failedCancellations
    .filter(({ order }) => remainingOrderIds.has(order.brokerOrderId ?? order.clientOrderId))
    .map(({ error }) => error ?? createGridRuntimeError({
      code: GRID_RUNTIME_ERROR_CODES.CANCELLATION_NOT_ACKNOWLEDGED,
      message: "Grid-owned order cancellation was not acknowledged.",
      context: { symbol },
    }))
  if (reconciliation?.ok !== true) {
    errors.push(...(reconciliation?.errors ?? [
      createGridRuntimeError({
        code: GRID_RUNTIME_ERROR_CODES.RECONCILIATION_NOT_ACKNOWLEDGED,
        message: "Grid-owned order and fill reconciliation was not acknowledged.",
        context: { symbol },
      }),
    ]))
  }
  if (remainingOrders.length > 0) {
    errors.push(createGridRuntimeError({
      code: GRID_RUNTIME_ERROR_CODES.SHUTDOWN_NOT_TERMINAL,
      message: "Grid shutdown left owned orders active.",
      context: { symbol,
        remainingOrderCount: remainingOrders.length },
    }))
  }
  return errors
}

function isGridSubmissionReconciled({
  engine,
  symbol,
  getRuntime,
  unresolvedSubmissionOrder,
  unresolvedSubmission,
  reconciliation,
  unresolvedOrders,
}) {
  if (!unresolvedSubmission) {
    return false
  }
  const reconciledSubmission = findReconciledGridSubmission({
    engine,
    symbol,
    unresolvedSubmissionOrder,
  })
  const confirmed = reconciliation?.ok === true &&
    reconciledSubmission?.brokerOrderId &&
    isGridTerminalOrder(reconciledSubmission) &&
    unresolvedOrders.length === 0
  if (confirmed) {
    getRuntime()?.confirmSubmissionReconciled()
    return false
  }
  return true
}

function getRemainingGridFillReconciliation({
  getRuntime,
  fillReconciliationPending,
  pendingFilledOrders,
}) {
  const runtimeSnapshot = getRuntime()?.getSnapshot()
  return [...new Set([
    ...(runtimeSnapshot?.pendingFillReconciliation ?? fillReconciliationPending),
    ...(runtimeSnapshot?.pendingFilledOrderIds ?? pendingFilledOrders),
  ])]
}

function getUnresolvedGridOrders(remainingOrders) {
  return remainingOrders.filter((order) =>
    !order.brokerOrderId ||
    ["PENDING", "UNKNOWN", "CANCEL_PENDING", "CANCEL_UNKNOWN"].includes(order.status))
}

function addGridCancellationSubmissionError({ errors, symbol, unresolvedSubmissionRemaining }) {
  if (!unresolvedSubmissionRemaining) {
    return
  }
  errors.push(createGridRuntimeError({
    code: GRID_RUNTIME_ERROR_CODES.ORDER_SUBMISSION_OUTCOME_UNKNOWN,
    message: "Grid shutdown cannot prove the unresolved submission reached a terminal broker state.",
    context: { symbol },
  }))
}

function addGridCancellationFillError({ errors, symbol, remainingFillReconciliation }) {
  if (remainingFillReconciliation.length === 0) {
    return
  }
  errors.push(createGridRuntimeError({
    code: GRID_RUNTIME_ERROR_CODES.FILL_RECONCILIATION_INCOMPLETE,
    message: "Grid shutdown cannot complete with unresolved canonical fill evidence.",
    context: {
      symbol,
      pendingFillReconciliationCount: remainingFillReconciliation.length,
    },
  }))
}

function collectGridCancellationErrors({
  engine,
  symbol,
  getRuntime,
  failedCancellations,
  reconciliation,
  unresolvedSubmission,
  unresolvedSubmissionOrder,
  unresolvedOrders,
  fillReconciliationPending,
  pendingFilledOrders,
}) {
  const errors = getGridCancellationErrors({
    symbol,
    failedCancellations,
    remainingOrders: getGridOwnedOrders({ engine,
      symbol }),
    reconciliation,
  })
  const unresolvedSubmissionRemaining = isGridSubmissionReconciled({
    engine,
    symbol,
    getRuntime,
    unresolvedSubmissionOrder,
    unresolvedSubmission,
    reconciliation,
    unresolvedOrders,
  })
  addGridCancellationSubmissionError({
    errors,
    symbol,
    unresolvedSubmissionRemaining,
  })
  const remainingFillReconciliation = getRemainingGridFillReconciliation({
    getRuntime,
    fillReconciliationPending,
    pendingFilledOrders,
  })
  addGridCancellationFillError({
    errors,
    symbol,
    remainingFillReconciliation,
  })
  return {
    errors,
    unresolvedSubmissionRemaining,
    remainingFillReconciliation,
  }
}

function buildGridCancellationResult({
  engine,
  symbol,
  getRuntime,
  failedCancellations,
  reconciliation,
  unresolvedSubmission,
  unresolvedSubmissionOrder,
  fillReconciliationPending,
  pendingFilledOrders,
}) {
  const remainingOrders = getGridOwnedOrders({ engine,
    symbol })
  const unresolvedOrders = getUnresolvedGridOrders(remainingOrders)
  const state = collectGridCancellationErrors({
    engine,
    symbol,
    getRuntime,
    failedCancellations,
    reconciliation,
    unresolvedSubmission,
    unresolvedSubmissionOrder,
    unresolvedOrders,
    fillReconciliationPending,
    pendingFilledOrders,
  })
  const confirmed = state.errors.length === 0 && !state.unresolvedSubmissionRemaining
  return {
    ok: confirmed,
    reconciled: confirmed,
    remainingOrders,
    unresolvedOrders,
    remainingFillReconciliation: state.remainingFillReconciliation,
    unresolvedSubmission: state.unresolvedSubmissionRemaining,
    errors: state.errors,
  }
}


export { buildGridCancellationResult, getGridOwnedOrders }
