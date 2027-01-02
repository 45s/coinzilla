import { StrategyId } from "../../../shared/domain/strategy-ids.js"

function countActiveOrders({ context }) {
  let count = 0
  for (const level of context?.levelsInfo?.values?.() ?? []) {
    count += level.orders?.length ?? 0
  }
  return count
}

function createGridOrderTraceRecord({ context, stage, details }) {
  const record = {
    message: `GRID_ORDER_TRACE ${stage}`,
    strategyId: StrategyId.GRID,
    symbol: resolveTraceSymbol({
      context,
      details,
    }),
    settingsId: resolveTraceSettingsId({
      context,
      details,
    }),
    currentPrice: context?.currentPrice,
    running: context?.running,
    stopped: context?.stopped,
    stopping: context?.stopping,
    submissionUnresolved: context?.submissionUnresolved,
    activeOrderCount: context ? countActiveOrders({ context }) : undefined,
    pendingFilledOrderCount: context?.pendingFilledOrders?.size,
    pendingFillReconciliationCount: context?.pendingFillReconciliation?.size,
    ...getSafeDetails(details),
  }
  addHumanReadableReason({
    record,
    stage,
    details,
    reason: details.REASON ?? details.reason,
  })
  return record
}

function getSafeDetails(details) {
  return Object.fromEntries(Object.entries(details)
    .filter(([key]) => key !== "reason" && key !== "REASON"))
}

function resolveTraceSymbol({ context, details }) {
  return context?.settings?.symbol ?? details.symbol
}

function resolveTraceSettingsId({ context, details }) {
  return context?.settings?.settingsId ?? details.settingsId
}

function addHumanReadableReason({ record, stage, details, reason }) {
  if (typeof reason === "string" && reason.length > 0) {
    record.REASON = reason.startsWith("REASON:") ? reason : `REASON: ${reason}`
    return
  }
  if (!/(?:decision|output)$/.test(stage)) {
    return
  }
  const outcome = typeof details.outcome === "string" ? details.outcome : "RECORDED"
  const reasonCode = typeof details.reasonCode === "string" ? ` (${details.reasonCode})` : ""
  record.REASON = `REASON: Grid recorded ${outcome.toLowerCase().replaceAll("_", " ")} at ${stage}${reasonCode}.`
}

/** Emit a bounded Grid-owned trace without allowing diagnostics to affect trading. */
export function traceGridOrder({
  context,
  logger,
  stage,
  details = {},
} = {}) {
  const target = logger ?? context?.logger
  if (!target || typeof stage !== "string") {
    return
  }
  try {
    target.debug?.(createGridOrderTraceRecord({
      context,
      stage,
      details,
    }))
  } catch {
    // Trace emission must never change an order decision or runtime transition.
  }
}
