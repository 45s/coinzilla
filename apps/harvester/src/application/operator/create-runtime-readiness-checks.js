import { createProcessReadinessChecks, createEngineSnapshotCheck, createStartupFailureCheck } from "./create-process-readiness-checks.js"
import { createAccountReadinessChecks } from "./create-account-readiness-checks.js"
import { createCheck } from "./readiness-report-primitives.js"

export function createRuntimeReadinessChecks({ runtime, readinessInputs, marketCount, observedAt } = {}) {
  const checks = [
    ...createProcessReadinessChecks({
      runtime,
      inputs: readinessInputs,
      observedAt,
    }),
    ...createAccountReadinessChecks({
      runtime,
      inputs: readinessInputs,
      observedAt,
    }),
  ]
  const enabledMarkets = readinessInputs.configuration?.enabledMarkets
  const configuredMarketsExist = Array.isArray(enabledMarkets) && enabledMarkets.length > 0
  const marketSnapshotRequired = readinessInputs.configuration?.marketSnapshotRequired !== false
  const snapshotsMissing = marketSnapshotRequired && (
    readinessInputs.marketSnapshotAvailable === false ||
    (configuredMarketsExist && marketCount === 0)
  )
  if (snapshotsMissing) {
    checks.push(createEngineSnapshotCheck({
      readinessInputs,
      observedAt,
    }))
  }
  if (!marketSnapshotRequired && configuredMarketsExist) {
    checks.push(createCheck({
      id: "runtime.conservative-market-snapshot",
      scope: "RUNTIME",
      status: "WARNING",
      code: "CONSERVATIVE_MARKET_SNAPSHOT_NOT_APPLICABLE",
      message: "No Conservative execution route is configured; the Conservative engine market snapshot is not required. Existing non-Conservative strategy admission remains authoritative.",
      expected: "A Conservative engine market snapshot when a Conservative execution route is enabled.",
      remediation: "Use the existing strategy-owned readiness and safety diagnostics for non-Conservative routes; do not infer Conservative engine readiness.",
      observedAt,
      blocksTrading: false,
      details: {
        enabledMarkets,
        marketSnapshotRequired: false,
      },
    }))
  }
  if (readinessInputs.startupFailure) {
    checks.push(createStartupFailureCheck({
      startupFailure: readinessInputs.startupFailure,
      observedAt,
    }))
  }
  return checks
}
