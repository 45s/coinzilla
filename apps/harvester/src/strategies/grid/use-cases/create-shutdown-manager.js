import { StrategyId } from "../../../shared/domain/strategy-ids.js"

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
    context.stopping = true
    if (context.startPromise) {
      await context.startPromise.catch(() => {})
    }
    await Promise.allSettled([...context.inFlightSubmissions])
    const ownedOrders = getOwnedOrders(context)
    if (!hasPendingWork({
      context,
      ownedOrders,
    })) {
      return {
        stopped: true,
        canceledOrders: 0,
      }
    }
    const result = await context.cancelOwnedOrders({
      strategyId: StrategyId.GRID,
      symbol: context.settings.symbol,
      orders: ownedOrders.map((order) => ({ ...order })),
      unresolvedSubmission: context.submissionUnresolved,
      unresolvedSubmissionOrder: context.unresolvedSubmissionOrder,
      fillReconciliationPending: [...context.pendingFillReconciliation],
      pendingFilledOrders: [...context.pendingFilledOrders.keys()],
    })
    const requiresFillReconciliation = context.pendingFillReconciliation.size > 0 ||
      context.pendingFilledOrders.size > 0
    const requiresSubmissionReconciliation = context.submissionUnresolved
    if (!isCancellationConfirmed({
      result,
      requiresFillReconciliation,
      requiresSubmissionReconciliation,
    })) {
      throw result?.errors?.[0] ??
        new Error("Grid shutdown could not confirm terminal order state, submission outcomes and fill reconciliation")
    }
    clearRuntimeOrderState(context)
    return {
      stopped: true,
      canceledOrders: ownedOrders.length,
    }
  }
  return Object.freeze({ stop })
}
