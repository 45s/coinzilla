import { StrategyId } from "../../../../../shared/domain/strategy-ids.js"
import { awaitWithShutdownSignal, throwIfShutdownAborted, getRecoveryErrorReason, runStage } from "./stage-execution.js"
import { drainUserData } from "./user-data-drain.js"
import { CONSERVATIVE_SHUTDOWN_PRICE_REFRESH_TIMEOUT_MS } from "./shutdown-limits.js"


function isRefreshableRecoveryPriceFailure(result) {
  return result?.ok === false && result.errors?.some((error) =>
    error?.code === "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE" &&
    ["MARKET_PRICE_UNAVAILABLE", "STALE_MARKET_PRICE"].includes(getRecoveryErrorReason(error))
  )
}


function createRecoveryPriceRefreshFailure({ symbol,
  error } = {}) {
  const reason = error?.code === "MARKET_PRICE_REFRESH_TIMEOUT"
    ? "MARKET_PRICE_REFRESH_TIMEOUT"
    : "MARKET_PRICE_REFRESH_ABORTED"
  return {
    ok: false,
    errors: [Object.assign(
      new Error(`Shutdown recovery for ${symbol} could not obtain a fresh market-price event: ${reason}`),
      {
        code: "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE",
        reason,
        timeoutMs: error?.timeoutMs ?? CONSERVATIVE_SHUTDOWN_PRICE_REFRESH_TIMEOUT_MS,
        retryable: error?.code === "MARKET_PRICE_REFRESH_TIMEOUT",
        cause: error,
      },
    )],
  }
}


async function collectStageBlockers({ blockers,
  reconciliationBlockers,
  stage,
  operation,
  signal,
  symbol,
  stageDiagnostics } = {}) {
  const stageBlockers = await runStage({ stage,
    operation,
    signal,
    symbol,
    stageDiagnostics })
  blockers.push(...stageBlockers)
  reconciliationBlockers?.push(...stageBlockers)
}


async function collectDrainBlockers({ blockers,
  reconciliationBlockers,
  drainUserDataEvents,
  signal,
  symbol,
  stageDiagnostics } = {}) {
  const drainBlockers = await drainUserData({
    drainUserDataEvents,
    signal,
    symbol,
    stageDiagnostics,
  })
  blockers.push(...drainBlockers)
  reconciliationBlockers?.push(...drainBlockers)
}


export async function reconcileOwnedOrders({
  engine,
  symbol,
  blockers,
  reconciliationBlockers,
  drainUserDataEvents,
  signal,
  stageDiagnostics,
} = {}) {
  const stages = [
    {
      stage: "OWNED_ORDER_RECONCILIATION",
      operation: () => engine.reconcileOwnedOrders({
        symbol,
        strategyId: StrategyId.COIN_GRABBER,
        recoveryMode: true,
      }),
    },
    {
      stage: "OWNED_BUY_CANCELLATION",
      operation: () => engine.cancelOwnedBuyOrdersForShutdown({
        symbol,
        strategyId: StrategyId.COIN_GRABBER,
        recoveryMode: true,
      }),
    },
    {
      stage: "FINAL_OWNED_ORDER_RECONCILIATION",
      operation: () => engine.reconcileOwnedOrders({
        symbol,
        strategyId: StrategyId.COIN_GRABBER,
        recoveryMode: true,
      }),
    },
  ]
  for (const { stage,
    operation } of stages) {
    await collectStageBlockers({
      blockers,
      reconciliationBlockers,
      stage,
      operation,
      signal,
      symbol,
      stageDiagnostics,
    })
    await collectDrainBlockers({
      blockers,
      reconciliationBlockers,
      drainUserDataEvents,
      signal,
      symbol,
      stageDiagnostics,
    })
  }
}


async function reconcileRecoverySellsWithFreshPrice({ engine,
  symbol,
  signal,
  getPriceRefreshTimeoutMs = () => CONSERVATIVE_SHUTDOWN_PRICE_REFRESH_TIMEOUT_MS } = {}) {
  const result = await engine.reconcileRecoverySellsForShutdown({
    symbols: [symbol],
  })
  throwIfShutdownAborted(signal)
  if (
    !isRefreshableRecoveryPriceFailure(result) ||
    typeof engine.waitForFreshMarketPrice !== "function"
  ) {
    if (result?.ok !== true) {
      return result
    }
    return result
  }
  try {
    await engine.waitForFreshMarketPrice({
      symbol,
      timeoutMs: getPriceRefreshTimeoutMs(),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) {
      throw signal.reason ?? error
    }
    return createRecoveryPriceRefreshFailure({
      symbol,
      error,
    })
  }
  throwIfShutdownAborted(signal)
  const refreshedResult = await engine.reconcileRecoverySellsForShutdown({
    symbols: [symbol],
  })
  if (refreshedResult?.ok !== true) {
    return refreshedResult
  }
  return refreshedResult
}


export async function reconcileRecoverySells({
  engine,
  symbol,
  blockers,
  reconciliationBlockers,
  drainUserDataEvents,
  signal,
  stageDiagnostics,
  getPriceRefreshTimeoutMs,
} = {}) {
  if (blockers.length > 0) {
    return
  }
  const recoveryBlockers = await runStage({
    stage: "RECOVERY_SELL_RECONCILIATION",
    signal,
    symbol,
    stageDiagnostics,
    operation: () => reconcileRecoverySellsWithFreshPrice({
      engine,
      symbol,
      signal,
      getPriceRefreshTimeoutMs,
    }),
  })
  blockers.push(...recoveryBlockers)
  await collectDrainBlockers({
    blockers,
    reconciliationBlockers,
    drainUserDataEvents,
    signal,
    symbol,
    stageDiagnostics,
  })
  if (blockers.length > 0) {
    return
  }
  await collectStageBlockers({
    blockers,
    reconciliationBlockers,
    stage: "POST_RECOVERY_OWNED_ORDER_RECONCILIATION",
    operation: () => engine.reconcileOwnedOrders({
        symbol,
        strategyId: StrategyId.COIN_GRABBER,
        recoveryMode: true,
      }),
    signal,
    symbol,
    stageDiagnostics,
  })
  await collectDrainBlockers({
    blockers,
    reconciliationBlockers,
    drainUserDataEvents,
    signal,
    symbol,
    stageDiagnostics,
  })
}


function getStaleRecoveryCoveragePriceFinding({ coverageResult, symbol } = {}) {
  return coverageResult?.data?.findings?.find((finding) =>
    finding.symbol === symbol &&
    ["MARKET_PRICE_UNAVAILABLE", "STALE_MARKET_PRICE"].includes(finding.reason)
  )
}


function createRecoveryCoveragePriceRefreshFailure({ symbol, error } = {}) {
  const reason = error?.code === "MARKET_PRICE_REFRESH_TIMEOUT"
    ? "MARKET_PRICE_REFRESH_TIMEOUT"
    : "MARKET_PRICE_REFRESH_ABORTED"
  const refreshError = Object.assign(
    new Error(`Recovery SELL coverage for ${symbol} could not obtain a fresh market-price event: ${reason}`),
    {
      code: "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE",
      reason,
      timeoutMs: error?.timeoutMs ?? CONSERVATIVE_SHUTDOWN_PRICE_REFRESH_TIMEOUT_MS,
      retryable: error?.code === "MARKET_PRICE_REFRESH_TIMEOUT",
      cause: error,
    },
  )
  return {
    ok: false,
    errors: [refreshError],
    data: {
      covered: false,
      failureStage: "RECOVERY_SELL_COVERAGE",
      findings: [{
        symbol,
        reason,
      }],
    },
  }
}


export async function refreshStaleRecoveryCoveragePrice({
  engine,
  symbol,
  coverageResult,
  signal,
  getPriceRefreshTimeoutMs,
} = {}) {
  const stalePriceFinding = getStaleRecoveryCoveragePriceFinding({
    coverageResult,
    symbol,
  })
  if (!stalePriceFinding || typeof engine.waitForFreshMarketPrice !== "function") {
    return coverageResult
  }
  try {
    await awaitWithShutdownSignal({
      operation: () => engine.waitForFreshMarketPrice({
        symbol,
        timeoutMs: getPriceRefreshTimeoutMs(),
        signal,
      }),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) {
      throw signal.reason ?? error
    }
    return createRecoveryCoveragePriceRefreshFailure({
      symbol,
      error,
    })
  }
  throwIfShutdownAborted(signal)
  return engine.auditShutdownRecoverySellCoverage({
    symbols: [symbol],
  })
}
