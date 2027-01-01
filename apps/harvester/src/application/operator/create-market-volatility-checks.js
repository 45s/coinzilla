import { isTimestamp, ageMs } from "./readiness-report-primitives.js"
import { createMarketCheck } from "./create-market-stream-checks.js"


function getVolatilitySnapshotStatus(snapshot) {
  if (snapshot?.ok !== true) {
    return null
  }
  return snapshot.data?.status ?? null
}


function isVolatilityProtectionReady({ market, snapshotStatus } = {}) {
  const historyReady = Number.isSafeInteger(snapshotStatus?.historyCount) &&
    Number.isSafeInteger(snapshotStatus?.requiredHistoryCount) &&
    snapshotStatus.historyCount >= snapshotStatus.requiredHistoryCount
  const protectionInitialized = market.volatilityProtection !== null &&
    typeof market.volatilityProtection === "object"
  return snapshotStatus?.isReady === true &&
    snapshotStatus.isFresh === true &&
    Array.isArray(snapshotStatus.blockers) &&
    snapshotStatus.blockers.length === 0 &&
    historyReady &&
    protectionInitialized
}


function getVolatilityPossibleCauses({ snapshot, snapshotStatus } = {}) {
  const possibleCauses = []
  if (snapshot?.ok !== true) {
    possibleCauses.push("The candle-history service did not provide a usable snapshot.")
  } else if (Array.isArray(snapshotStatus?.blockers)) {
    possibleCauses.push(...snapshotStatus.blockers)
  }
  return possibleCauses
}


function safeIntegerOrNull(value) {
  return Number.isSafeInteger(value) ? value : null
}


function timestampOrNull(value) {
  return isTimestamp(value) ? value : null
}


function arrayOrEmpty(value) {
  return Array.isArray(value) ? value : []
}


function nullableValueOrNull(value) {
  return value ?? null
}


function getVolatilityProtectionMode({ market } = {}) {
  return market.volatilityProtection?.mode ?? null
}


function createVolatilityDetails({ market, snapshotStatus, observedAt } = {}) {
  const status = snapshotStatus ?? {}
  return {
    enabled: true,
    isReady: status.isReady === true,
    isFresh: status.isFresh === true,
    subscriptionReady: status.subscriptionReady === true,
    historyCount: safeIntegerOrNull(status.historyCount),
    requiredHistoryCount: safeIntegerOrNull(status.requiredHistoryCount),
    lastEventAt: timestampOrNull(status.lastEventAt),
    lastEventAgeMs: ageMs({ observedAt,
timestamp: status.lastEventAt }),
    freshnessThresholdMs: nullableValueOrNull(status.freshnessThresholdMs),
    reason: nullableValueOrNull(status.reason),
    blockers: arrayOrEmpty(status.blockers),
    protectionMode: getVolatilityProtectionMode({ market }),
  }
}


function createVolatilityApplicabilityCheck({ volatility, runtime, observedAt } = {}) {
  if (!volatility && runtime.startupBoundary !== true) {
    return createMarketCheck({
      id: "market.volatility",
      status: "NOT_APPLICABLE",
      code: "VOLATILITY_SNAPSHOT_NOT_IN_OPERATOR_READ",
      message: "The candle-history service snapshot is not part of this operator read; engine protection remains authoritative.",
      expected: "Startup verifies candle-history completeness and freshness for enabled volatility protection.",
      remediation: "Inspect startup diagnostics for the authoritative candle-history result.",
      observedAt,
      blocksTrading: false,
    })
  }
  if (!volatility) {
    return createMarketCheck({
      id: "market.volatility",
      status: "BLOCKED",
      code: "VOLATILITY_REQUIREMENT_UNKNOWN",
      message: "The startup snapshot does not identify whether volatility protection is required for this market.",
      expected: "The effective market configuration explicitly identifies volatility protection as enabled or disabled.",
      remediation: "Restore the market configuration and candle-history service snapshot; do not assume unavailable protection is disabled.",
      observedAt,
    })
  }
  if (volatility.enabled !== true) {
    return createMarketCheck({
      id: "market.volatility",
      status: "NOT_APPLICABLE",
      code: "VOLATILITY_PROTECTION_DISABLED",
      message: "Volatility protection is disabled for this market.",
      expected: "Volatility protection is either disabled by configuration or fully initialized.",
      remediation: "No volatility action is required for a market with protection explicitly disabled.",
      observedAt,
      details: {
        enabled: false,
      },
    })
  }
  return null
}


export function createMarketVolatilityCheck({ market, input, runtime, observedAt } = {}) {
  const applicabilityCheck = createVolatilityApplicabilityCheck({
    volatility: input.volatility,
    runtime,
    observedAt,
  })
  if (applicabilityCheck) {
    return applicabilityCheck
  }
  const snapshotStatus = getVolatilitySnapshotStatus(input.volatility.snapshot)
  const ready = isVolatilityProtectionReady({ market,
snapshotStatus })
  return createMarketCheck({
    id: "market.volatility",
    status: ready ? "PASS" : "BLOCKED",
    code: ready ? "VOLATILITY_PROTECTION_READY" : "VOLATILITY_PROTECTION_NOT_READY",
    message: ready
      ? "Required candle history and live volatility inputs are fresh; engine protection is initialized."
      : "Required candle history or live volatility protection is unavailable, stale or incomplete.",
    expected: "Required candle history is complete and the live 1-minute candle event is fresh within the service-owned threshold.",
    remediation: "Restore the configured candle-history route, obtain complete history and a fresh live candle event, then verify engine protection initialization.",
    observedAt,
    possibleCauses: getVolatilityPossibleCauses({
      snapshot: input.volatility.snapshot,
      snapshotStatus,
    }),
    details: createVolatilityDetails({ market,
snapshotStatus,
observedAt }),
  })
}
