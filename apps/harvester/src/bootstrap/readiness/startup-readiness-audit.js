import { SystemCustomError } from "@coinzilla/utils"
import { createHarvesterReadinessReport } from "../../application/operator/create-harvester-readiness-report.js"

function logHarvesterReadinessCheck({ logger, check, symbol } = {}) {
  let label = "FAIL"
  if (check.status === "PASS") {
    label = "PASS"
  } else if (check.status === "WARNING") {
    label = "WARN"
  } else if (check.status === "NOT_APPLICABLE") {
    label = "SKIP"
  }
  let writer = logger.error
  if (label === "WARN") {
    writer = logger.warn
  } else if (label !== "FAIL") {
    writer = logger.system ?? logger.info
  }
  const subject = symbol ? `${symbol} ` : ""
  writer?.call(logger, {
    message: `[HEALTH] [${label}] ${subject}${check.id}`,
    component: "harvester-startup-readiness",
    scope: check.scope,
    code: check.code,
    severity: check.severity,
    evidenceState: check.evidenceState,
    sourceOfTruth: check.sourceOfTruth,
    observedAt: check.observedAt,
    expected: check.expected,
    observed: check.observed,
    diagnosis: check.diagnosis,
    possibleCauses: check.possibleCauses,
    recovery: check.recovery,
    impact: check.impact,
    operatorAction: check.operatorAction,
    blocksTrading: check.blocksTrading,
  })
}

function logMarketReadiness({ logger, summaryWriter, market } = {}) {
  for (const check of market.checks) {
    logHarvesterReadinessCheck({
      logger,
      check,
      symbol: market.symbol,
    })
  }
  summaryWriter?.call(logger, {
    message: `[HEALTH] [${market.effectiveReadiness ?? market.readiness}] ${market.symbol}`,
    component: "harvester-startup-readiness",
    marketReadiness: market.readiness,
    effectiveReadiness: market.effectiveReadiness ?? market.readiness,
    accountScope: market.accountReadiness?.status ?? "NOT_REPORTED",
    accountBlockers: market.accountReadiness?.blockers ?? [],
    accountWarnings: market.accountReadiness?.warnings ?? [],
    blockers: market.blockers,
    warnings: market.warnings,
  })
}

function logStrategyReadiness({ logger, summaryWriter, strategy } = {}) {
  summaryWriter?.call(logger, {
    message: `[HEALTH] Strategy ${strategy.strategyId}: ${strategy.status}`,
    component: "harvester-startup-readiness",
    strategyId: strategy.strategyId,
    status: strategy.status,
    effectiveStatus: strategy.effectiveStatus,
    configured: strategy.configured,
    runtime: strategy.runtime,
    marketCount: strategy.marketCount,
    blockers: strategy.blockers,
    warnings: strategy.warnings,
  })
  for (const market of strategy.markets) {
    logStrategyMarketReadiness({
      logger,
      summaryWriter,
      strategy,
      market,
    })
  }
}

function logStrategyMarketReadiness({ logger, summaryWriter, strategy, market } = {}) {
  const reasonCode = market.decision.reasonCode ??
    market.evaluation.reasonCode ??
    market.eventDelivery.reasonCode
  summaryWriter?.call(logger, {
    message: `[HEALTH] [${market.effectiveStatus ?? market.status}] ${strategy.strategyId}/${market.symbol}`,
    component: "harvester-startup-readiness",
    strategyId: strategy.strategyId,
    symbol: market.symbol,
    status: market.status,
    effectiveStatus: market.effectiveStatus ?? market.status,
    receivedCount: market.eventDelivery.receivedCount,
    evaluationCount: market.evaluation.count,
    action: market.decision.action,
    reasonCode,
    accountScope: market.accountReadiness?.status ?? "NOT_REPORTED",
    accountBlockers: market.accountReadiness?.blockers ?? [],
    accountWarnings: market.accountReadiness?.warnings ?? [],
  })
}

function logHarvesterReadinessSummary({ logger, summaryWriter, report } = {}) {
  summaryWriter?.call(logger, {
    message: `[HEALTH] Result: ${report.status}`,
    component: "harvester-startup-readiness",
    summary: report.summary,
    tradingEnabled: report.tradingEnabled,
    tradingGateOpen: report.tradingGateOpen,
    authorizationGrantedByReport: false,
  })
}

function logHarvesterReadinessReport({ logger, report } = {}) {
  const summaryWriter = logger.system ?? logger.info
  summaryWriter?.call(logger, {
    message: " [HARVESTER] Startup Preflight Summary — readiness audit".trim(),
    component: "harvester-startup-readiness",
    observedAt: report.observedAt,
  })
  for (const check of report.checks) {
    logHarvesterReadinessCheck({ logger, check })
  }
  for (const market of report.markets) {
    logMarketReadiness({ logger, summaryWriter, market })
  }
  for (const strategy of report.strategies ?? []) {
    logStrategyReadiness({ logger, summaryWriter, strategy })
  }
  logHarvesterReadinessSummary({ logger, summaryWriter, report })
}

export async function runHarvesterStartupReadinessAudit({
  startup,
  resources,
  accountSnapshots,
  startupFailure,
  createReadinessReport = createHarvesterReadinessReport,
} = {}) {
  let marketResult
  try {
    marketResult = resources.tradingEngine?.getOperatorMarketSnapshots
      ? await resources.tradingEngine.getOperatorMarketSnapshots()
      : { ok: false }
  } catch {
    marketResult = { ok: false }
  }
  const runtime = accountSnapshots.getOperatorRuntimeSnapshot({ startupBoundary: true })
  const readinessInputs = {
    ...runtime.readinessInputs,
    marketSnapshotAvailable: marketResult?.ok === true &&
      Array.isArray(marketResult.data?.markets),
    ...(startupFailure ? { startupFailure } : {}),
  }
  const report = createReadinessReport({
    runtime,
    markets: readinessInputs.marketSnapshotAvailable ? marketResult.data.markets : [],
    readinessInputs,
    observedAt: runtime.observedAt,
  })
  logHarvesterReadinessReport({
    logger: startup.logger,
    report,
  })
  return report
}

class HarvesterStartupReadinessBlockedError extends SystemCustomError {
  constructor({ blockers = [] } = {}) {
    const safeBlockers = blockers.filter((code) => /^[A-Z0-9_]{1,80}$/.test(code))
    super(`Harvester startup readiness blocked: ${safeBlockers.join(", ")}`, {
      code: "HARVESTER_STARTUP_READINESS_BLOCKED",
      context: {
        blockerCount: safeBlockers.length,
        blockerCodes: safeBlockers.join(","),
      },
    })
  }
}

export function createStartupReadinessBlockedError({ report, blockers = report.runtimeBlockers } = {}) {
  return new HarvesterStartupReadinessBlockedError({ blockers })
}
