import { StrategyId } from "../../../shared/domain/strategy-ids.js"

function createCoverageFailure(result) {
  const cause = result?.errors?.[0]
  return Object.assign(
    new Error(cause?.message ?? "LPR shutdown Recovery SELL coverage is unverified"),
    {
      code: "RECOVERY_SELL_COVERAGE_UNVERIFIED",
      cause,
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    },
  )
}

export function createLegacyPositionReducerShutdownParticipant({
  engine,
  logger,
} = {}) {
  if (!engine ||
      typeof engine.auditLegacyPositionReducerShutdownSellCoverage !== "function") {
    throw new TypeError("LPR shutdown participant requires the public shutdown sell-coverage audit")
  }
  const symbols = engine.getLegacyPositionReducerShutdownSymbols?.() ?? []
  const results = new Map()
  let safe = symbols.length === 0
  let lastFailure = null

  // Conservative owns the shared BUY shutdown gate; this participant only proves LPR SELL coverage.
  async function waitUntilSafe() {
    if (symbols.length === 0) {
      safe = true
      lastFailure = null
      return {
        ok: true,
        data: {
          covered: true,
          symbols: [],
        },
      }
    }
    let result
    try {
      result = await engine.auditLegacyPositionReducerShutdownSellCoverage({
        symbols,
      })
    } catch (error) {
      result = {
        ok: false,
        errors: [error],
      }
    }
    const marketResults = result?.data?.symbols ?? symbols.map((symbol) => ({
      symbol,
      covered: false,
    }))
    for (const market of marketResults) {
      results.set(market.symbol, market)
    }
    safe = result?.ok === true && result.data?.covered === true
    lastFailure = safe ? null : createCoverageFailure(result)
    if (!safe) {
      logger?.warn?.("LPR shutdown Recovery SELL coverage is not proven", {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        symbols,
        blocker: lastFailure?.message,
      })
      return {
        ok: false,
        category: "ACCOUNTING_INTEGRITY",
        stage: "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_COVERAGE",
        retryable: true,
        errors: [lastFailure],
        data: {
          covered: false,
          symbols: marketResults,
        },
      }
    }
    return result
  }

  function getSafetySnapshot() {
    const markets = symbols.map((symbol) => {
      const result = results.get(symbol)
      return {
        symbol,
        status: result?.covered === true ? "SAFE_TO_SHUTDOWN" : "UNSAFE",
        blockers: result?.covered === true
          ? []
          : [{
            code: "RECOVERY_SELL_COVERAGE_UNVERIFIED",
            reasonCode: lastFailure?.cause?.code ?? null,
            message: lastFailure?.message ?? "LPR Recovery SELL coverage has not been proven",
          }],
      }
    })
    return {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      status: safe ? "SAFE_TO_SHUTDOWN" : "UNSAFE",
      markets,
      blockers: markets.flatMap((market) => market.blockers),
    }
  }

  return Object.freeze({
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    beginShutdown: async () => ({ ok: true }),
    waitUntilSafe,
    isSafeToShutdown: () => safe,
    getSafetySnapshot,
  })
}
