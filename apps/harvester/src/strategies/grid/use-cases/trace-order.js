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
    const { reason, REASON, ...safeDetails } = details
    const humanReason = REASON ?? reason
    const record = {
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
      ...safeDetails,
    }
    const requiresHumanReason = /(?:decision|output)$/.test(stage)
    if (typeof humanReason === "string" && humanReason.length > 0) {
      record.REASON = humanReason.startsWith("REASON:")
        ? humanReason
        : `REASON: ${humanReason}`
    } else if (requiresHumanReason) {
      const outcome = typeof details.outcome === "string" ? details.outcome : "RECORDED"
      const reasonCode = typeof details.reasonCode === "string" ? ` (${details.reasonCode})` : ""
      record.REASON = `REASON: Grid recorded ${outcome.toLowerCase().replaceAll("_", " ")} at ${stage}${reasonCode}.`
    }
    target.debug?.(record)
  } catch {
    // Trace emission must never change an order decision or runtime transition.
  }
}
