import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
  GridRuntimeError,
} from "../domain/runtime-error.js"
import { traceGridOrder } from "./trace-order.js"

function getOwnedOrders(context) {
  return [...context.levelsInfo.values()]
    .flatMap((level) => level.orders)
}

function hasPendingWork({
      context,
      ownedOrders,
    }) {
  return ownedOrders.length > 0 ||
    context.submissionUnresolved ||
    context.pendingFilledOrders.size > 0 ||
    context.pendingFillReconciliation.size > 0
}

function isCancellationConfirmed({
  result,
  requiresFillReconciliation,
  requiresSubmissionReconciliation,
}) {
  return result?.ok === true &&
    result.reconciled === true &&
    Array.isArray(result.remainingOrders) &&
    result.remainingOrders.length === 0 &&
    Array.isArray(result.unresolvedOrders) &&
    result.unresolvedOrders.length === 0 &&
    (!requiresSubmissionReconciliation || result.unresolvedSubmission === false) &&
    (!requiresFillReconciliation ||
      (Array.isArray(result.remainingFillReconciliation) &&
        result.remainingFillReconciliation.length === 0))
}

function clearRuntimeOrderState(context) {
  context.submissionUnresolved = false
  context.unresolvedSubmissionOrder = undefined
  context.pendingFillReconciliation.clear()
  context.pendingFillIdsByOrder.clear()
  context.pendingFilledOrders.clear()
  context.accumulatedFills.clear()
  context.seenFillIds.clear()
  for (const level of context.levelsInfo.values()) {
    level.orders = []
  }
}

function traceShutdownInput({ context,
  ownedOrders }) {
  traceGridOrder({
    context,
    stage: "shutdown.input",
    details: {
      outcome: "STARTED",
      activeOrderCount: ownedOrders.length,
      unresolvedOrderCount: context.submissionUnresolved ? 1 : 0,
      fillReconciliationPendingCount: context.pendingFillReconciliation.size,
      pendingFilledOrderCount: context.pendingFilledOrders.size,
    },
  })
}

function traceShutdownOutput({ context,
  startedAt,
  reasonCode,
  reason }) {
  traceGridOrder({
    context,
    stage: "shutdown.output",
    details: {
      outcome: "STOPPED",
      activeOrderCount: 0,
      durationMs: Math.max(0, context.now() - startedAt),
      reasonCode,
      reason,
    },
  })
}

function createShutdownCancellationInput({ context, orders }) {
  return {
    strategyId: StrategyId.GRID,
    symbol: context.settings.symbol,
    orders: orders.map((order) => ({ ...order })),
    unresolvedSubmission: context.submissionUnresolved,
    unresolvedSubmissionOrder: context.unresolvedSubmissionOrder,
    fillReconciliationPending: [...context.pendingFillReconciliation],
    pendingFilledOrders: [...context.pendingFilledOrders.keys()],
  }
}

function traceShutdownCancellationInput({ context,
  cancellationInput }) {
  traceGridOrder({
    context,
    stage: "shutdown.cancellation.input",
    details: {
      outcome: "CANCEL_AND_RECONCILE",
      activeOrderCount: cancellationInput.orders.length,
      unresolvedOrderCount: cancellationInput.unresolvedSubmission ? 1 : 0,
      fillReconciliationPendingCount: cancellationInput.fillReconciliationPending.length,
      pendingFilledOrderCount: cancellationInput.pendingFilledOrders.length,
    },
  })
}

function createShutdownCancellationFailure({ context,
  error }) {
  if (error instanceof GridRuntimeError) {
    return error
  }
  return createGridRuntimeError({
    code: GRID_RUNTIME_ERROR_CODES.RECONCILIATION_NOT_ACKNOWLEDGED,
    message: "Grid shutdown cancellation/reconciliation failed before terminal broker state could be confirmed.",
    cause: error,
    context: { symbol: context.settings.symbol },
  })
}

function traceShutdownCancellationFailure({ context,
  failure,
  startedAt }) {
  traceGridOrder({
    context,
    stage: "shutdown.cancellation.failure",
    details: {
      outcome: "FAILED",
      reasonCode: failure.code,
      reason: `REASON: ${failure.message}`,
      errorCode: failure.code,
      errorName: failure.name,
      errorMessage: failure.message,
      error: failure,
      durationMs: Math.max(0, context.now() - startedAt),
    },
  })
}

async function cancelAndReconcileGridOrders({ context,
  cancellationInput,
  startedAt }) {
  try {
    return await context.cancelOwnedOrders(cancellationInput)
  } catch (error) {
    const failure = createShutdownCancellationFailure({ context,
      error })
    traceShutdownCancellationFailure({ context,
      failure,
      startedAt })
    throw failure
  }
}

function getShutdownCancellationOutcome(confirmed) {
  return confirmed ? "CONFIRMED" : "BLOCKED"
}

function getShutdownCancellationStatus(result) {
  return {
    reconciled: result?.reconciled === true,
    fillReconciliationComplete: result?.remainingFillReconciliation?.length === 0,
    submissionReconciliationComplete: result?.unresolvedSubmission === false,
  }
}

function getShutdownCancellationCounts(result) {
  return {
    remainingOrderCount: result?.remainingOrders?.length ?? -1,
    unresolvedOrderCount: result?.unresolvedOrders?.length ?? -1,
  }
}

function getShutdownCancellationReason(confirmed) {
  if (confirmed) {
    return {
      reasonCode: "GRID_SHUTDOWN_TERMINAL_STATE_CONFIRMED",
      reason: "REASON: Every owned order is terminal and all submission/fill reconciliation obligations are complete.",
    }
  }
  return {
    reasonCode: "GRID_SHUTDOWN_TERMINAL_STATE_UNCONFIRMED",
    reason: "REASON: Shutdown remains blocked because terminal broker state or canonical fill/submission reconciliation is not proven.",
  }
}

function traceShutdownCancellationOutput({ context, result, confirmed }) {
  traceGridOrder({
    context,
    stage: "shutdown.cancellation.output",
    details: {
      outcome: getShutdownCancellationOutcome(confirmed),
      ...getShutdownCancellationStatus(result),
      ...getShutdownCancellationCounts(result),
      ...getShutdownCancellationReason(confirmed),
      error: result?.errors?.[0],
    },
  })
}

function assertShutdownTerminalState({ context,
  result,
  confirmed }) {
  if (confirmed) {
    return
  }
  throw result?.errors?.[0] ?? createGridRuntimeError({
    code: GRID_RUNTIME_ERROR_CODES.SHUTDOWN_NOT_TERMINAL,
    message: "Grid shutdown could not confirm terminal order state, submission outcomes and fill reconciliation.",
    context: {
      symbol: context.settings.symbol,
      remainingOrderCount: result?.remainingOrders?.length ?? -1,
      unresolvedOrderCount: result?.unresolvedOrders?.length ?? -1,
    },
  })
}

async function waitForGridSubmissionsToSettle(context) {
  context.stopping = true
  if (context.startPromise) {
    await context.startPromise.catch(() => {})
  }
  await Promise.allSettled([...context.inFlightSubmissions])
}

async function stopGridRuntime(context) {
  const startedAt = context.now()
  const ownedOrders = getOwnedOrders(context)
  traceShutdownInput({ context,
    ownedOrders })
  await waitForGridSubmissionsToSettle(context)
  const settledOwnedOrders = getOwnedOrders(context)
  if (!hasPendingWork({ context,
    ownedOrders: settledOwnedOrders })) {
    traceShutdownOutput({
      context,
      startedAt,
      reasonCode: "GRID_SHUTDOWN_NO_PENDING_WORK",
      reason: "REASON: No owned orders, unresolved submissions or pending fill reconciliation remained.",
    })
    return { stopped: true,
      canceledOrders: 0 }
  }
  const cancellationInput = createShutdownCancellationInput({
    context,
    orders: settledOwnedOrders,
  })
  traceShutdownCancellationInput({ context,
    cancellationInput })
  const result = await cancelAndReconcileGridOrders({
    context,
    cancellationInput,
    startedAt,
  })
  const requiresFillReconciliation = context.pendingFillReconciliation.size > 0 ||
    context.pendingFilledOrders.size > 0
  const confirmed = isCancellationConfirmed({
    result,
    requiresFillReconciliation,
    requiresSubmissionReconciliation: context.submissionUnresolved,
  })
  traceShutdownCancellationOutput({ context,
    result,
    confirmed })
  assertShutdownTerminalState({ context,
    result,
    confirmed })
  clearRuntimeOrderState(context)
  traceShutdownOutput({
    context,
    startedAt,
    reasonCode: "GRID_SHUTDOWN_CONFIRMED",
    reason: "REASON: Grid shutdown completed after broker terminality and canonical reconciliation were confirmed.",
  })
  return {
    stopped: true,
    canceledOrders: settledOwnedOrders.length,
  }
}

export function createGridShutdownManager({ context } = {}) {
  return Object.freeze({
    stop: () => stopGridRuntime(context),
  })
}
