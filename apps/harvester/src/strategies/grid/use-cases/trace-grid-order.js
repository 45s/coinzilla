import { StrategyId } from "../../../shared/domain/strategy-ids.js"

function countActiveOrders(context) {
  return [...(context?.levelsInfo?.values?.() ?? [])]
    .reduce((count, level) => count + (level.orders?.length ?? 0), 0)
}

/** Emit a bounded Grid-owned trace without allowing diagnostics to affect trading. */
export function traceGridOrder({ context, logger, stage, details = {} } = {}) {
  const target = logger ?? context?.logger
  if (!target || typeof stage !== "string") return
  try {
    target.debug?.({
      message: `GRID_ORDER_TRACE ${stage}`,
      strategyId: StrategyId.GRID,
      symbol: context?.settings?.symbol ?? details.symbol,
      settingsId: context?.settings?.settingsId ?? details.settingsId,
      currentPrice: context?.currentPrice,
      running: context?.running,
      stopped: context?.stopped,
      stopping: context?.stopping,
      submissionUnresolved: context?.submissionUnresolved,
      activeOrderCount: context ? countActiveOrders(context) : undefined,
      pendingFilledOrderCount: context?.pendingFilledOrders?.size,
      pendingFillReconciliationCount: context?.pendingFillReconciliation?.size,
      ...details,
    })
  } catch {
    // Trace emission must never change an order decision or runtime transition.
  }
}
