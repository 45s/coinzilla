
function hasHealthyStrategyMarkets(strategyMarkets) {
  return strategyMarkets.some((market) => ["READY", "IDLE"].includes(market.status))
}


function hasStrategyHealthWarnings({ strategyBlockers, strategyWarnings } = {}) {
  return strategyBlockers.length > 0 || strategyWarnings.length > 0
}


function resolveReportStatus({
  runtime,
  runtimeBlockers,
  enabledMarkets,
  readyMarkets,
  blockedMarkets,
  strategyMarkets,
  strategyBlockers,
  strategyWarnings,
  warnings,
  marketSnapshotRequired = true,
} = {}) {
  if (runtimeBlockers.length > 0) {
    return "BLOCKED"
  }
  if (runtime.tradingEnabled !== true) {
    return "OBSERVATION_ONLY"
  }
  if (enabledMarkets.length === 0 && marketSnapshotRequired === false) {
    return hasHealthyStrategyMarkets(strategyMarkets) &&
      !hasStrategyHealthWarnings({ strategyBlockers,
strategyWarnings })
      ? "HEALTHY"
      : "DEGRADED"
  }
  if (enabledMarkets.length === 0 || readyMarkets.length === 0) {
    if (marketSnapshotRequired === false) {
      return "DEGRADED"
    }
    return "BLOCKED"
  }
  if (blockedMarkets.length > 0 || hasStrategyHealthWarnings({ strategyBlockers,
strategyWarnings }) ||
      warnings.length > 0) {
    return "DEGRADED"
  }
  return "HEALTHY"
}


function createReportSummary({
  runtimeChecks,
  marketReports,
  strategies,
  runtimeBlockers,
  blockedMarkets,
  readyMarkets,
  strategyBlockers,
  strategyWarnings,
  warnings,
} = {}) {
  const marketChecks = marketReports.flatMap((market) => market.checks)
  const allChecks = [...runtimeChecks, ...marketChecks]
  const passed = allChecks.filter((check) => check.status === "PASS").length
  const skipped = allChecks.filter((check) => check.status === "NOT_APPLICABLE").length
  const enabledMarkets = marketReports.filter((market) => market.enabled)
  const strategyMarkets = strategies.flatMap((strategy) => strategy.markets)
  return {
    passed,
    warnings: warnings.length,
    blocked: runtimeBlockers.length + blockedMarkets.length + strategyBlockers.length,
    skipped,
    configuredMarkets: marketReports.length,
    enabledMarkets: enabledMarkets.length,
    readyMarkets: readyMarkets.length,
    blockedMarkets: blockedMarkets.length,
    configuredStrategies: strategies.length,
    strategyMarkets: strategyMarkets.length,
    readyStrategyMarkets: strategyMarkets.filter((market) => market.status === "READY").length,
    idleStrategyMarkets: strategyMarkets.filter((market) => market.status === "IDLE").length,
    waitingStrategyMarkets: strategyMarkets.filter((market) => market.status === "WAITING").length,
    blockedStrategyMarkets: strategyBlockers.length,
    skippedStrategyMarkets: strategyWarnings.length,
  }
}


function resolveAccountReadinessStatus({ blockers, warnings } = {}) {
  if (blockers.length > 0) {
    return "BLOCKED"
  }
  if (warnings.length > 0) {
    return "WARNING"
  }
  return "READY"
}


export function createAccountReadinessSummary({ runtimeChecks } = {}) {
  const checks = runtimeChecks.filter((check) =>
    check.scope === "ACCOUNT" && ["BLOCKED", "WARNING"].includes(check.status))
  const blockers = checks
    .filter((check) => check.status === "BLOCKED")
    .map((check) => check.code)
  const warnings = checks
    .filter((check) => check.status === "WARNING")
    .map((check) => check.code)
  return {
    scope: "ACCOUNT",
    status: resolveAccountReadinessStatus({ blockers,
warnings }),
    blocksTrading: checks.some((check) => check.status === "BLOCKED" && check.blocksTrading === true),
    blockers,
    warnings,
  }
}


export function createReportFacts({ runtimeChecks, marketReports, strategies = [] } = {}) {
  const runtimeBlockers = runtimeChecks
    .filter((check) => check.status === "BLOCKED" && check.blocksTrading)
    .map((check) => check.code)
  const runtimeWarnings = runtimeChecks
    .filter((check) => check.status === "WARNING")
    .map((check) => check.code)
  const enabledMarkets = marketReports.filter((market) => market.enabled)
  const blockedMarkets = enabledMarkets.filter((market) => market.readiness === "BLOCKED")
  const readyMarkets = enabledMarkets.filter((market) => market.readiness === "READY")
  const marketWarnings = marketReports.flatMap((market) => market.warnings)
  const strategyMarkets = strategies.flatMap((strategy) => strategy.markets)
  const strategyBlockers = strategyMarkets
    .filter((market) => ["BLOCKED", "FAILED"].includes(market.status))
    .map((market) => ({
      strategyId: market.strategyId,
      symbol: market.symbol,
      status: market.status,
      reasonCode: market.decision.reasonCode ?? market.evaluation.reasonCode,
    }))
  const strategyWarnings = strategyMarkets
    .filter((market) => ["WAITING", "SKIPPED"].includes(market.status))
    .map((market) => ({
      strategyId: market.strategyId,
      symbol: market.symbol,
      status: market.status,
      reasonCode: market.decision.reasonCode ?? market.evaluation.reasonCode ??
        market.eventDelivery.reasonCode,
    }))
  return {
    runtimeBlockers,
    enabledMarkets,
    blockedMarkets,
    readyMarkets,
    strategyMarkets,
    strategyBlockers,
    strategyWarnings,
    warnings: [...runtimeWarnings, ...marketWarnings, ...strategyWarnings.map(({ reasonCode }) => reasonCode).filter(Boolean)],
  }
}


export function createHarvesterReadinessReportStatus({ runtime, readinessInputs, facts } = {}) {
  return resolveReportStatus({
    runtime,
    runtimeBlockers: facts.runtimeBlockers,
    enabledMarkets: facts.enabledMarkets,
    readyMarkets: facts.readyMarkets,
    blockedMarkets: facts.blockedMarkets,
    strategyMarkets: facts.strategyMarkets,
    strategyBlockers: facts.strategyBlockers,
    strategyWarnings: facts.strategyWarnings,
    warnings: facts.warnings,
    marketSnapshotRequired: readinessInputs.configuration?.marketSnapshotRequired !== false,
  })
}


export function createHarvesterReadinessReportSummary({ runtimeChecks, marketReports, strategies, facts } = {}) {
  return createReportSummary({
    runtimeChecks,
    marketReports,
    strategies,
    runtimeBlockers: facts.runtimeBlockers,
    blockedMarkets: facts.blockedMarkets,
    readyMarkets: facts.readyMarkets,
    strategyBlockers: facts.strategyBlockers,
    strategyWarnings: facts.strategyWarnings,
    warnings: facts.warnings,
  })
}


export function createMarketBlockerSummary(blockedMarkets) {
  return blockedMarkets.map((market) => ({
    symbol: market.symbol,
    blockers: market.blockers,
  }))
}
