import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
} from "../domain/runtime-error.js"
import { traceGridOrder } from "../use-cases/trace-order.js"
import {
  buildGridCancellationResult,
  getGridOwnedOrders,
} from "./grid-cancellation-evidence.js"

function getGridReconciliationOutputDetails({ symbol,
  result }) {
  return {
    symbol,
    brokerResultOk: result?.ok === true,
    outcome: result?.ok === true ? "RECONCILED" : "FAILED",
    reasonCode: result?.reasonCode ?? result?.errors?.[0]?.code,
    error: result?.errors?.[0],
  }
}

function traceGridReconciliationFailure({ logger,
  symbol,
  error }) {
  traceGridOrder({
    logger,
    stage: "reconciliation.failure",
    details: {
      symbol,
      outcome: "FAILED",
      errorCode: error?.code,
      errorName: error?.name,
      errorMessage: error?.message,
      error,
    },
  })
}

async function reconcileGridOrders({ engine,
  symbol,
  logger,
  phase }) {
  traceGridOrder({
    logger,
    stage: "reconciliation.input",
    details: {
      symbol,
      outcome: "REQUESTED",
      reasonCode: "GRID_OWNED_ORDER_RECONCILIATION_REQUESTED",
      reason: `Grid requested canonical owned-order and fill reconciliation (${phase ?? "unspecified phase"}).`,
    },
  })
  try {
    const result = await engine.reconcileOwnedOrders({
      symbol,
      strategyId: StrategyId.GRID,
      activeOnly: false,
    })
    traceGridOrder({
      logger,
      stage: "reconciliation.output",
      details: getGridReconciliationOutputDetails({ symbol,
        result }),
    })
    return result
  } catch (error) {
    traceGridReconciliationFailure({ logger,
      symbol,
      error })
    return {
      ok: false,
      errors: [error],
    }
  }
}

function getGridCancellationOrderIdentity({ symbol,
  order }) {
  return {
    symbol,
    orderId: order.brokerOrderId ?? order.orderId ?? order.id,
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    side: order.side,
    price: order.price?.amount ?? order.price,
    quantity: order.quantity?.amount ?? order.quantity,
    status: order.status,
  }
}

function traceGridCancellationOrderInput({ logger,
  orderIdentity }) {
  traceGridOrder({
    logger,
    stage: "cancellation.order.input",
    details: {
      ...orderIdentity,
      outcome: "REQUESTED",
      reason: "Grid shutdown requested cancellation of this exact strategy-owned broker order.",
    },
  })
}

function createGridCancellationIdentityFailure({ symbol,
  order }) {
  return createGridRuntimeError({
    code: GRID_RUNTIME_ERROR_CODES.CANCELLATION_NOT_ACKNOWLEDGED,
    message: "Grid-owned order has no broker identity and cannot be safely cancelled.",
    context: {
      symbol,
      clientOrderId: order.clientOrderId ?? null,
    },
  })
}

function traceGridCancellationOrderOutput({ logger,
  orderIdentity,
  result }) {
  traceGridOrder({
    logger,
    stage: "cancellation.order.output",
    details: {
      ...orderIdentity,
      outcome: result?.ok === true ? "ACKNOWLEDGED" : "NOT_ACKNOWLEDGED",
      brokerResultOk: result?.ok === true,
      reasonCode: result?.reasonCode ?? result?.errors?.[0]?.code,
      error: result?.errors?.[0],
    },
  })
}

function traceGridCancellationOrderFailure({ logger,
  orderIdentity,
  error }) {
  traceGridOrder({
    logger,
    stage: "cancellation.order.failure",
    details: {
      ...orderIdentity,
      outcome: "FAILED",
      errorCode: error?.code,
      errorName: error?.name,
      errorMessage: error?.message,
      error,
    },
  })
}

function traceGridCancellationIdentityBlocked({ logger,
  orderIdentity,
  error }) {
  traceGridOrder({
    logger,
    stage: "cancellation.order.output",
    details: {
      ...orderIdentity,
      outcome: "BLOCKED",
      reasonCode: error.code,
      reason: "REASON: Grid cannot cancel an order without its canonical broker order identity.",
      error,
    },
  })
}

async function cancelGridOwnedOrder({ engine,
  symbol,
  logger,
  order }) {
  const orderIdentity = getGridCancellationOrderIdentity({ symbol,
    order })
  traceGridCancellationOrderInput({ logger,
    orderIdentity })
  if (!order.brokerOrderId) {
    const error = createGridCancellationIdentityFailure({ symbol,
      order })
    traceGridCancellationIdentityBlocked({ logger,
      orderIdentity,
      error })
    return { order,
      error }
  }
  try {
    const result = await engine.cancelOwnedOrder({
      order,
      strategyId: StrategyId.GRID,
      reason: "GRID_SHUTDOWN",
    })
    traceGridCancellationOrderOutput({ logger,
      orderIdentity,
      result })
    if (result?.ok === true) {
      return undefined
    }
    return {
      order,
      error: result?.errors?.[0],
    }
  } catch (error) {
    traceGridCancellationOrderFailure({ logger,
      orderIdentity,
      error })
    return { order,
      error }
  }
}

async function cancelActiveGridOrders({ engine,
  symbol,
  logger }) {
  const failedCancellations = []
  for (const order of getGridOwnedOrders({ engine,
    symbol })) {
    const failure = await cancelGridOwnedOrder({
      engine,
      symbol,
      logger,
      order,
    })
    if (failure) {
      failedCancellations.push(failure)
    }
  }
  return failedCancellations
}

function traceGridCancellationInput({
  logger,
  symbol,
  options,
  unresolvedSubmission,
  fillReconciliationPending,
  pendingFilledOrders,
}) {
  traceGridOrder({
    logger,
    stage: "cancellation.input",
    details: {
      symbol,
      outcome: "STARTED",
      unresolvedOrderCount: unresolvedSubmission ? 1 : 0,
      activeOrderCount: options.orders?.length ?? 0,
      pendingFilledOrderCount: pendingFilledOrders.length,
      pendingFillReconciliationCount: fillReconciliationPending.length,
    },
  })
}

function traceGridInitialCancellationReconciliation({ logger,
  symbol,
  result }) {
  traceGridOrder({
    logger,
    stage: "cancellation.initial_reconciliation.output",
    details: {
      symbol,
      brokerResultOk: result?.ok === true,
      error: result?.errors?.[0],
    },
  })
}

function getGridCancellationOutcome({ result,
  blocked }) {
  if (blocked || !result.ok) {
    return "BLOCKED"
  }
  return "CONFIRMED"
}

function traceGridCancellationResult({ logger,
  symbol,
  result,
  blocked = false }) {
  traceGridOrder({
    logger,
    stage: "cancellation.output",
    details: {
      symbol,
      outcome: getGridCancellationOutcome({ result,
        blocked }),
      reconciled: result.reconciled,
      remainingOrderCount: result.remainingOrders.length,
      unresolvedOrderCount: result.unresolvedOrders.length,
      pendingFillReconciliationCount: result.remainingFillReconciliation.length,
      error: result.errors[0],
    },
  })
}

async function buildBlockedGridCancellationResult({
  engine,
  symbol,
  getRuntime,
  initialReconciliation,
  unresolvedSubmission,
  unresolvedSubmissionOrder,
  fillReconciliationPending,
  pendingFilledOrders,
  logger,
}) {
  const blocked = buildGridCancellationResult({
    engine,
    symbol,
    getRuntime,
    failedCancellations: [],
    reconciliation: initialReconciliation,
    unresolvedSubmission,
    unresolvedSubmissionOrder,
    fillReconciliationPending,
    pendingFilledOrders,
  })
  traceGridCancellationResult({ logger,
    symbol,
    result: blocked,
    blocked: true })
  return blocked
}

async function cancelGridOrdersAfterReconciliation({
  engine,
  symbol,
  getRuntime,
  logger,
  unresolvedSubmission,
  unresolvedSubmissionOrder,
  fillReconciliationPending,
  pendingFilledOrders,
}) {
  const failedCancellations = await cancelActiveGridOrders({
    engine,
    symbol,
    logger,
  })
  const reconciliation = await reconcileGridOrders({
    engine,
    symbol,
    logger,
    phase: "after_cancellation",
  })
  const result = buildGridCancellationResult({
    engine,
    symbol,
    getRuntime,
    failedCancellations,
    reconciliation,
    unresolvedSubmission,
    unresolvedSubmissionOrder,
    fillReconciliationPending,
    pendingFilledOrders,
  })
  traceGridCancellationResult({ logger,
    symbol,
    result })
  return result
}

async function cancelGridOwnedOrders({ engine,
  symbol,
  getRuntime,
  logger,
  options = {} }) {
  const {
    unresolvedSubmission = false,
    unresolvedSubmissionOrder,
    fillReconciliationPending = [],
    pendingFilledOrders = [],
  } = options
  traceGridCancellationInput({
    logger,
    symbol,
    options,
    unresolvedSubmission,
    fillReconciliationPending,
    pendingFilledOrders,
  })
  const initialReconciliation = await reconcileGridOrders({
    engine,
    symbol,
    logger,
    phase: "before_cancellation",
  })
  traceGridInitialCancellationReconciliation({
    logger,
    symbol,
    result: initialReconciliation,
  })
  if (initialReconciliation?.ok !== true) {
    return buildBlockedGridCancellationResult({
      engine,
      symbol,
      getRuntime,
      initialReconciliation,
      unresolvedSubmission,
      unresolvedSubmissionOrder,
      fillReconciliationPending,
      pendingFilledOrders,
      logger,
    })
  }
  return cancelGridOrdersAfterReconciliation({
    engine,
    symbol,
    getRuntime,
    logger,
    unresolvedSubmission,
    unresolvedSubmissionOrder,
    fillReconciliationPending,
    pendingFilledOrders,
  })
}

export function createGridCancellationPort({ engine,
  symbol,
  getRuntime,
  logger }) {
  return (options = {}) => cancelGridOwnedOrders({
    engine,
    symbol,
    getRuntime,
    logger,
    options,
  })
}
