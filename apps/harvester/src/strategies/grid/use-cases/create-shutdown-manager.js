import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
  GridRuntimeError,
} from "../domain/runtime-error.js"
import { traceGridOrder } from "./trace-grid-order.js"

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

export function createGridShutdownManager({ context } = {}) {
  async function stop() {
    const startedAt = context.now()
    const ownedOrders = getOwnedOrders(context)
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
    context.stopping = true
    if (context.startPromise) {
      await context.startPromise.catch(() => {})
    }
    await Promise.allSettled([...context.inFlightSubmissions])
    const settledOwnedOrders = getOwnedOrders(context)
    if (!hasPendingWork({
      context,
      ownedOrders: settledOwnedOrders,
    })) {
      const result = { stopped: true, canceledOrders: 0 }
      traceGridOrder({
        context,
        stage: "shutdown.output",
        details: {
          outcome: "STOPPED",
          activeOrderCount: 0,
          durationMs: Math.max(0, context.now() - startedAt),
          reasonCode: "GRID_SHUTDOWN_NO_PENDING_WORK",
          reason: "REASON: No owned orders, unresolved submissions or pending fill reconciliation remained.",
        },
      })
      return result
    }
    const cancellationInput = {
      strategyId: StrategyId.GRID,
      symbol: context.settings.symbol,
      orders: settledOwnedOrders.map((order) => ({ ...order })),
      unresolvedSubmission: context.submissionUnresolved,
      unresolvedSubmissionOrder: context.unresolvedSubmissionOrder,
      fillReconciliationPending: [...context.pendingFillReconciliation],
      pendingFilledOrders: [...context.pendingFilledOrders.keys()],
    }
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
    let result
    try {
      result = await context.cancelOwnedOrders(cancellationInput)
    } catch (error) {
      const failure = error instanceof GridRuntimeError
        ? error
        : createGridRuntimeError({
            code: GRID_RUNTIME_ERROR_CODES.RECONCILIATION_NOT_ACKNOWLEDGED,
            message: "Grid shutdown cancellation/reconciliation failed before terminal broker state could be confirmed.",
            cause: error,
            context: { symbol: context.settings.symbol },
          })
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
      throw failure
    }
    const requiresFillReconciliation = context.pendingFillReconciliation.size > 0 ||
      context.pendingFilledOrders.size > 0
    const requiresSubmissionReconciliation = context.submissionUnresolved
    const confirmed = isCancellationConfirmed({
      result,
      requiresFillReconciliation,
      requiresSubmissionReconciliation,
    })
    traceGridOrder({
      context,
      stage: "shutdown.cancellation.output",
      details: {
        outcome: confirmed ? "CONFIRMED" : "BLOCKED",
        reconciled: result?.reconciled === true,
        remainingOrderCount: result?.remainingOrders?.length ?? -1,
        unresolvedOrderCount: result?.unresolvedOrders?.length ?? -1,
        fillReconciliationComplete: result?.remainingFillReconciliation?.length === 0,
        submissionReconciliationComplete: result?.unresolvedSubmission === false,
        reasonCode: confirmed ? "GRID_SHUTDOWN_TERMINAL_STATE_CONFIRMED" :
          "GRID_SHUTDOWN_TERMINAL_STATE_UNCONFIRMED",
        reason: confirmed
          ? "REASON: Every owned order is terminal and all submission/fill reconciliation obligations are complete."
          : "REASON: Shutdown remains blocked because terminal broker state or canonical fill/submission reconciliation is not proven.",
        error: result?.errors?.[0],
      },
    })
    if (!confirmed) {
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
    clearRuntimeOrderState(context)
    const stopped = {
      stopped: true,
      canceledOrders: settledOwnedOrders.length,
    }
    traceGridOrder({
      context,
      stage: "shutdown.output",
      details: {
        outcome: "STOPPED",
        activeOrderCount: 0,
        durationMs: Math.max(0, context.now() - startedAt),
        reasonCode: "GRID_SHUTDOWN_CONFIRMED",
        reason: "REASON: Grid shutdown completed after broker terminality and canonical reconciliation were confirmed.",
      },
    })
    return stopped
  }
  return Object.freeze({ stop })
}
