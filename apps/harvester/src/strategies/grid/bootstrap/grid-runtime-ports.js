import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
} from "../domain/runtime-error.js"
import { resolveGridSubmissionResult } from "../use-cases/resolve-submission-result.js"
import { traceGridOrder } from "../use-cases/trace-order.js"

function isGridTerminalOrder(order) {
  return [
    "FILLED",
    "CANCELED",
    "CANCELLED",
    "REJECTED",
    "EXPIRED",
  ].includes(order?.status)
}

function getAllGridOwnedOrders({ engine, symbol }) {
  return engine.getOrders()
    .filter((order) => order.market?.symbol === symbol)
    .filter((order) => engine.getOrderOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })?.strategyId === StrategyId.GRID)
}

function getGridOwnedOrders({ engine, symbol }) {
  return getAllGridOwnedOrders({ engine, symbol })
    .filter((order) => !isGridTerminalOrder(order))
}

function traceGridSubmissionInput({ logger, settings, order, startedAt }) {
  traceGridOrder({
    logger,
    stage: "broker_submission.input",
    details: {
      symbol: settings.symbol,
      settingsId: settings.settingsId,
      side: order.side,
      type: order.type,
      timeInForce: order.timeInForce,
      price: order.price,
      quantity: order.quantity,
      startedAt,
    },
  })
}

function traceGridSubmissionMarketMetadata({ logger, settings, marketMetadata }) {
  traceGridOrder({
    logger,
    stage: "broker_submission.market_metadata",
    details: {
      symbol: settings.symbol,
      marketMetadataAvailable: marketMetadata !== undefined && marketMetadata !== null,
      supportedOrderTypeCount: marketMetadata?.supportedOrderTypes?.length ?? 0,
    },
  })
}

function createGridSubmissionAction({ settings, order }) {
  return {
    side: order.side,
    type: order.type,
    quantity: order.quantity,
    price: order.price,
    strategyId: StrategyId.GRID,
    positionId: settings.settingsId,
    purpose: order.side === "BUY" ? "GRID_BUY" : "GRID_SELL",
  }
}

function getGridSubmissionOutcome(resolved) {
  if (resolved?.unknown === true) {
    return "UNKNOWN"
  }
  if (resolved?.rejected === true) {
    return "REJECTED"
  }
  if (resolved?.deferred === true) {
    return "DEFERRED"
  }
  return "ACKNOWLEDGED"
}

function traceGridSubmissionEngineResult({ logger, settings, order, result, startedAt, now }) {
  traceGridOrder({
    logger,
    stage: "broker_submission.engine_result",
    details: {
      symbol: settings.symbol,
      side: order.side,
      price: order.price,
      quantity: order.quantity,
      brokerResultOk: result?.ok === true,
      deferred: result?.data?.deferred === true,
      rejected: result?.data?.rejected === true,
      reasonCode: result?.data?.reasonCode ?? result?.data?.reason,
      reason: result?.data?.explanation ?? result?.data?.reason,
      submittedOrderCount: result?.data?.submittedOrders?.length ?? 0,
      error: result?.errors?.[0],
      durationMs: Math.max(0, now() - startedAt),
    },
  })
}

function traceGridSubmissionResolved({ logger, settings, order, resolved, startedAt, now }) {
  traceGridOrder({
    logger,
    stage: "broker_submission.resolved",
    details: {
      symbol: settings.symbol,
      side: order.side,
      price: order.price,
      quantity: order.quantity,
      outcome: getGridSubmissionOutcome(resolved),
      reasonCode: resolved?.reasonCode ?? resolved?.error?.code,
      reason: resolved?.reason ?? resolved?.error?.message,
      clientOrderId: resolved?.clientOrderId,
      brokerOrderId: resolved?.brokerOrderId,
      orderId: resolved?.brokerOrderId ?? resolved?.orderId ?? resolved?.id,
      error: resolved?.error,
      durationMs: Math.max(0, now() - startedAt),
    },
  })
}

function traceGridSubmissionFailure({ logger, settings, order, error, startedAt, now }) {
  traceGridOrder({
    logger,
    stage: "broker_submission.failure",
    details: {
      symbol: settings.symbol,
      side: order.side,
      price: order.price,
      quantity: order.quantity,
      outcome: "FAILED",
      errorCode: error?.code,
      errorName: error?.name,
      errorMessage: error?.message,
      error,
      durationMs: Math.max(0, now() - startedAt),
    },
  })
}

export function createGridSubmissionPort({ engine, settings, logger, now = Date.now }) {
  return async function submitGridOrder(order) {
    const startedAt = now()
    traceGridSubmissionInput({ logger, settings, order, startedAt })
    try {
      const marketMetadata = engine.getCurrentMarketMetadata({
        symbol: settings.symbol,
      })
      traceGridSubmissionMarketMetadata({ logger, settings, marketMetadata })
      const result = await engine.submitStrategyDecision({
        decision: {
          actions: [createGridSubmissionAction({ settings, order })],
        },
        marketMetadata,
      })
      traceGridSubmissionEngineResult({
        logger,
        settings,
        order,
        result,
        startedAt,
        now,
      })
      const resolved = resolveGridSubmissionResult(result)
      traceGridSubmissionResolved({
        logger,
        settings,
        order,
        resolved,
        startedAt,
        now,
      })
      return resolved
    } catch (error) {
      traceGridSubmissionFailure({
        logger,
        settings,
        order,
        error,
        startedAt,
        now,
      })
      throw error
    }
  }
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
      details: {
        symbol,
        brokerResultOk: result?.ok === true,
        outcome: result?.ok === true ? "RECONCILED" : "FAILED",
        reasonCode: result?.reasonCode ?? result?.errors?.[0]?.code,
        error: result?.errors?.[0],
      },
    })
    return result
  } catch (error) {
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
    return {
      ok: false,
      errors: [error],
    }
  }
}

function getGridCancellationOrderIdentity({ symbol, order }) {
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

function traceGridCancellationOrderInput({ logger, orderIdentity }) {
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

function createGridCancellationIdentityFailure({ symbol, order }) {
  return createGridRuntimeError({
    code: GRID_RUNTIME_ERROR_CODES.CANCELLATION_NOT_ACKNOWLEDGED,
    message: "Grid-owned order has no broker identity and cannot be safely cancelled.",
    context: {
      symbol,
      clientOrderId: order.clientOrderId ?? null,
    },
  })
}

function traceGridCancellationOrderOutput({ logger, orderIdentity, result }) {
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

function traceGridCancellationOrderFailure({ logger, orderIdentity, error }) {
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

function traceGridCancellationIdentityBlocked({ logger, orderIdentity, error }) {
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

async function cancelGridOwnedOrder({ engine, symbol, logger, order }) {
  const orderIdentity = getGridCancellationOrderIdentity({ symbol, order })
  traceGridCancellationOrderInput({ logger, orderIdentity })
  if (!order.brokerOrderId) {
    const error = createGridCancellationIdentityFailure({ symbol, order })
    traceGridCancellationIdentityBlocked({ logger, orderIdentity, error })
    return { order, error }
  }
  try {
    const result = await engine.cancelOwnedOrder({
      order,
      strategyId: StrategyId.GRID,
      reason: "GRID_SHUTDOWN",
    })
    traceGridCancellationOrderOutput({ logger, orderIdentity, result })
    if (result?.ok === true) {
      return undefined
    }
    return {
      order,
      error: result?.errors?.[0],
    }
  } catch (error) {
    traceGridCancellationOrderFailure({ logger, orderIdentity, error })
    return { order, error }
  }
}

async function cancelActiveGridOrders({ engine, symbol, logger }) {
  const failedCancellations = []
  for (const order of getGridOwnedOrders({ engine, symbol })) {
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
  const remainingOrders = getGridOwnedOrders({
    engine,
    symbol,
  })
  const unresolvedOrders = remainingOrders.filter((order) =>
    !order.brokerOrderId ||
    ["PENDING", "UNKNOWN", "CANCEL_PENDING", "CANCEL_UNKNOWN"].includes(order.status))
  const errors = getGridCancellationErrors({
    symbol,
    failedCancellations,
    remainingOrders,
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
  if (unresolvedSubmissionRemaining) {
    errors.push(createGridRuntimeError({
      code: GRID_RUNTIME_ERROR_CODES.ORDER_SUBMISSION_OUTCOME_UNKNOWN,
      message: "Grid shutdown cannot prove the unresolved submission reached a terminal broker state.",
      context: { symbol },
    }))
  }
  const remainingFillReconciliation = getRemainingGridFillReconciliation({
    getRuntime,
    fillReconciliationPending,
    pendingFilledOrders,
  })
  if (remainingFillReconciliation.length > 0) {
    errors.push(createGridRuntimeError({
      code: GRID_RUNTIME_ERROR_CODES.FILL_RECONCILIATION_INCOMPLETE,
      message: "Grid shutdown cannot complete with unresolved canonical fill evidence.",
      context: { symbol,
        pendingFillReconciliationCount: remainingFillReconciliation.length },
    }))
  }
  const confirmed = errors.length === 0 && !unresolvedSubmissionRemaining
  return {
    ok: confirmed,
    reconciled: confirmed,
    remainingOrders,
    unresolvedOrders,
    remainingFillReconciliation,
    unresolvedSubmission: unresolvedSubmissionRemaining,
    errors,
  }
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

function traceGridInitialCancellationReconciliation({ logger, symbol, result }) {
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

function traceGridCancellationResult({ logger, symbol, result, blocked = false }) {
  traceGridOrder({
    logger,
    stage: "cancellation.output",
    details: {
      symbol,
      outcome: blocked ? "BLOCKED" : result.ok ? "CONFIRMED" : "BLOCKED",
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
  traceGridCancellationResult({ logger, symbol, result: blocked, blocked: true })
  return blocked
}

async function cancelGridOwnedOrders({ engine, symbol, getRuntime, logger, options = {} }) {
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
  traceGridCancellationResult({ logger, symbol, result })
  return result
}

export function createGridCancellationPort({ engine, symbol, getRuntime, logger }) {
  return (options = {}) => cancelGridOwnedOrders({
    engine,
    symbol,
    getRuntime,
    logger,
    options,
  })
}
