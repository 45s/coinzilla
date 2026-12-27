import { StrategyId } from "../../../../../shared/domain/strategy-ids.js"
import { awaitWithShutdownSignal, getAbortStageStatus, throwIfShutdownAborted, createStageBlocker, updateStageDiagnostics, getStageBlockerDetails } from "./stage-execution.js"
import { refreshStaleRecoveryCoveragePrice } from "./recovery-sell-reconciliation.js"



function appendRecoverySellCoverageBlockers({ result,
  blockers,
  failureStage,
} = {}) {
  const findings = result?.data?.findings ?? []
  if (findings.length === 0) {
    blockers.push(`${failureStage}_UNVERIFIED`)
    return
  }
  const errorDetails = getStageBlockerDetails(result?.errors?.[0])
    .filter((detail) => detail !== result?.errors?.[0]?.reason)
  const detailSuffix = errorDetails.length > 0 ? `:${errorDetails.join(":")}` : ""
  for (const finding of findings) {
    blockers.push(`${failureStage}:${finding.reason}${detailSuffix}`)
  }
}

function recordRecoverySellCoverageResult({
  result,
  blockers,
  symbol,
  stageDiagnostics,
  stage,
} = {}) {
  const covered = result?.ok === true && result.data?.covered === true
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: covered ? "COMPLETED" : "FAILED",
    ...(covered ? {} : {
      error: result?.errors?.[0] ?? new Error("Owned SELL terminality was not confirmed"),
    }),
  })
  if (!covered) {
    appendRecoverySellCoverageBlockers({
      result,
      blockers,
      failureStage: result?.data?.failureStage ?? "RECOVERY_SELL_COVERAGE",
    })
  }
  return result
}


function createBlockedRecoverySellCoverageResult({ symbol,
  stageDiagnostics,
  stage } = {}) {
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: "BLOCKED",
    error: new Error("Prior reconciliation blockers prevent recovery SELL coverage verification"),
  })
  return {
    ok: false,
    data: {
      covered: false,
      findings: [],
    },
  }
}


function handleRecoverySellCoverageError({
  error,
  blockers,
  signal,
  symbol,
  stageDiagnostics,
  stage,
} = {}) {
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: signal?.aborted ? getAbortStageStatus(signal) : "FAILED",
    error: signal?.reason ?? error,
  })
  if (signal?.aborted) {
    throw signal.reason ?? error
  }
  blockers.push(createStageBlocker({
    stage,
    error,
  }))
  return {
    ok: false,
    data: {
      covered: false,
      findings: [],
    },
  }
}



function createUnavailableSellAuditResult({ code,
  message } = {}) {
  return {
    ok: false,
    errors: [Object.assign(new Error(message), { code })],
    data: {
      covered: false,
      findings: [],
    },
  }
}


function isSellAuditCovered(result) {
  return result?.ok === true && result.data?.covered === true
}


function getShutdownBuyEvidenceSignature({ engine,
  symbol } = {}) {
  if (typeof engine.getOrders !== "function" ||
      typeof engine.getOrderOwnership !== "function") {
    return null
  }
  const evidence = engine.getOrders()
    .filter((order) => {
      if (order.side !== "BUY" || order.market?.symbol !== symbol) {
        return false
      }
      const ownership = engine.getOrderOwnership({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      })
      return ownership?.strategyId === StrategyId.COIN_GRABBER
    })
    .map((order) => [
      order.clientOrderId ?? null,
      order.brokerOrderId ?? null,
      order.executedQuantity?.amount ?? order.executedQuantity ?? null,
    ])
    .sort((...orders) => {
      const [left, right] = orders
      return String(left[0]).localeCompare(String(right[0]))
    })
  return JSON.stringify(evidence)
}


function createBuyEvidenceChangedFailure({ symbol } = {}) {
  return {
    ok: false,
    data: {
      covered: false,
      failureStage: "RECOVERY_SELL_COVERAGE",
      findings: [{
        symbol,
        reason: "LATE_BUY_FILL_INVALIDATED_RECOVERY_COVERAGE",
      }],
    },
  }
}


async function proveRecoverySellCoverage({ engine, symbol } = {}) {
  if (typeof engine.auditShutdownRecoverySellCoverage !== "function") {
    return createUnavailableSellAuditResult({
      code: "RECOVERY_SELL_COVERAGE_AUDIT_UNAVAILABLE",
      message: "Conservative recovery SELL coverage audit is unavailable",
    })
  }
  const coverage = await engine.auditShutdownRecoverySellCoverage({
    symbols: [symbol],
  })
  if (!isSellAuditCovered(coverage)) {
    return {
      ...coverage,
      data: {
        ...coverage?.data,
        failureStage: "RECOVERY_SELL_COVERAGE",
      },
    }
  }
  return coverage
}

async function drainUserDataAfterRecoverySellCoverage({
  drainUserDataEvents,
  symbol,
  signal,
  stageDiagnostics,
} = {}) {
  if (typeof drainUserDataEvents !== "function") {
    return undefined
  }
  return awaitWithShutdownSignal({
    operation: () => drainUserDataEvents({
      symbol,
      signal,
      stageDiagnostics,
    }),
    signal,
  })
}


function verifyBuyEvidenceUnchanged({
  engine,
  symbol,
  currentSignature,
} = {}) {
  const finalSignature = getShutdownBuyEvidenceSignature({
    engine,
    symbol,
  })
  if (finalSignature !== currentSignature) {
    return {
      ok: false,
      error: createBuyEvidenceChangedFailure({ symbol }),
    }
  }
  return {
    ok: true,
    signature: finalSignature,
  }
}


async function verifyRecoverySellCoverageAfterDrain({
  coverageResult,
  engine,
  symbol,
  currentBuyEvidenceSignature,
  drainUserDataEvents,
  signal,
  stageDiagnostics,
} = {}) {
  const drained = await drainUserDataAfterRecoverySellCoverage({
    drainUserDataEvents,
    symbol,
    signal,
    stageDiagnostics,
  })
  if (drained?.ok === false) {
    return {
      ...drained,
      data: {
        ...drained.data,
        failureStage: "POST_RECOVERY_SELL_COVERAGE_USER_DATA_DRAIN",
      },
    }
  }
  const finalBuyEvidence = verifyBuyEvidenceUnchanged({
    engine,
    symbol,
    currentSignature: currentBuyEvidenceSignature,
  })
  if (!finalBuyEvidence.ok) {
    return finalBuyEvidence.error
  }
  return {
    ...coverageResult,
    data: {
      ...coverageResult?.data,
      failureStage: "RECOVERY_SELL_COVERAGE",
      buyEvidenceSignature: finalBuyEvidence.signature,
    },
  }
}


async function auditRecoverySellCoverageStability({
  engine,
  symbol,
  drainUserDataEvents,
  signal,
  stageDiagnostics,
  getPriceRefreshTimeoutMs,
} = {}) {
  const currentBuyEvidenceSignature = getShutdownBuyEvidenceSignature({
    engine,
    symbol,
  })
  let coverageResult = await proveRecoverySellCoverage({
    engine,
    symbol,
  })
  if (!isSellAuditCovered(coverageResult)) {
    coverageResult = await refreshStaleRecoveryCoveragePrice({
      engine,
      symbol,
      coverageResult,
      signal,
      getPriceRefreshTimeoutMs,
    })
  }
  if (!isSellAuditCovered(coverageResult)) {
    return coverageResult
  }
  return verifyRecoverySellCoverageAfterDrain({
    coverageResult,
    engine,
    symbol,
    currentBuyEvidenceSignature,
    drainUserDataEvents,
    signal,
    stageDiagnostics,
  })
}

export async function auditRecoverySellCoverage({
  engine,
  symbol,
  blockers,
  drainUserDataEvents,
  signal,
  stageDiagnostics,
  getPriceRefreshTimeoutMs,
} = {}) {
  const stage = "RECOVERY_SELL_COVERAGE"
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: "STARTED",
  })
  if (blockers.length > 0) {
    return createBlockedRecoverySellCoverageResult({
      symbol,
      stageDiagnostics,
      stage,
    })
  }
  try {
    throwIfShutdownAborted(signal)
    const result = await awaitWithShutdownSignal({
      operation: () => auditRecoverySellCoverageStability({
        engine,
        symbol,
        drainUserDataEvents,
        signal,
        stageDiagnostics,
        getPriceRefreshTimeoutMs,
      }),
      signal,
    })
    throwIfShutdownAborted(signal)
    return recordRecoverySellCoverageResult({
      result,
      blockers,
      symbol,
      stageDiagnostics,
      stage,
    })
  } catch (error) {
    return handleRecoverySellCoverageError({
      error,
      blockers,
      signal,
      symbol,
      stageDiagnostics,
      stage,
    })
  }
}
