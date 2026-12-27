import { createStrategyHealthReports } from "./create-strategy-health-report.js"
import { createRuntimeReadinessChecks } from "./create-runtime-readiness-checks.js"
import { createMarketReports } from "./create-market-readiness-report.js"
import { createAccountReadinessSummary, createReportFacts, createHarvesterReadinessReportStatus, createHarvesterReadinessReportSummary, createMarketBlockerSummary } from "./create-readiness-report-summary.js"
import { freezeValue } from "./readiness-report-primitives.js"


/**
 * Build an immutable, read-only startup readiness projection from authoritative runtime snapshots.
 *
 * The report never mutates the engine, authorizes trading, restores process state or performs
 * broker operations. The existing user-data readiness flag and per-market engine submission
 * guards remain the only trading admission controls.
 *
 * @param {object} options
 * @param {object} options.runtime - Current Harvester process/runtime snapshot.
 * @param {Array<object>} options.markets - Current engine market snapshots.
 * @param {object} options.readinessInputs - Bootstrap-owned snapshots from existing services.
 * @param {number} [options.observedAt] - Observation time in epoch milliseconds.
 * @returns {Readonly<object>} Immutable global and per-market readiness report.
 */
function createHarvesterReadinessReportContext({
  runtime,
  normalizedMarkets,
  readinessInputs,
  observedAt,
} = {}) {
  const runtimeChecks = createRuntimeReadinessChecks({
    runtime,
    readinessInputs,
    marketCount: normalizedMarkets.length,
    observedAt,
  })
  const accountReadiness = createAccountReadinessSummary({ runtimeChecks })
  const strategies = createStrategyHealthReports({
    strategies: readinessInputs.strategies,
    accountReadiness,
  })
  const marketReports = createMarketReports({
    markets: normalizedMarkets,
    readinessInputs,
    runtime,
    observedAt,
    accountReadiness,
  })
  const facts = createReportFacts({
    runtimeChecks,
    marketReports,
    strategies,
  })
  return { runtimeChecks,
strategies,
marketReports,
facts }
}


/**
 * Build an immutable, read-only startup readiness projection from authoritative runtime snapshots.
 *
 * The report never mutates the engine, authorizes trading, restores process state or performs
 * broker operations. The existing user-data readiness flag and per-market engine submission
 * guards remain the only trading admission controls.
 *
 * @param {object} options
 * @param {object} options.runtime - Current Harvester process/runtime snapshot.
 * @param {Array<object>} options.markets - Current engine market snapshots.
 * @param {object} options.readinessInputs - Bootstrap-owned snapshots from existing services.
 * @param {number} [options.observedAt] - Observation time in epoch milliseconds.
 * @returns {Readonly<object>} Immutable global and per-market readiness report.
 */
export function createHarvesterReadinessReport({
  runtime = {},
  markets = [],
  readinessInputs = {},
  observedAt = runtime.observedAt ?? Date.now(),
} = {}) {
  const normalizedMarkets = Array.isArray(markets) ? markets : []
  const context = createHarvesterReadinessReportContext({
    runtime,
    normalizedMarkets,
    readinessInputs,
    observedAt,
  })
  const { runtimeChecks, strategies, marketReports, facts } = context
  const status = createHarvesterReadinessReportStatus({ runtime,
readinessInputs,
facts })
  const summary = createHarvesterReadinessReportSummary({
    runtimeChecks,
    marketReports,
    strategies,
    facts,
  })
  const marketBlockers = createMarketBlockerSummary(facts.blockedMarkets)
  return freezeValue({
    observedAt,
    status,
    tradingEnabled: runtime.tradingEnabled === true,
    tradingGateOpen: runtime.userData?.ready === true,
    authorizationGrantedByReport: false,
    restorationEnabled: readinessInputs.processContinuity?.restorationEnabled === true,
    checks: runtimeChecks,
    markets: marketReports,
    runtimeBlockers: facts.runtimeBlockers,
    marketBlockers,
    strategyBlockers: facts.strategyBlockers,
    strategies,
    blockers: facts.runtimeBlockers,
    warnings: facts.warnings,
    summary,
  })
}
