import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"

function createMarketSafetySnapshot({ symbol,
  result } = {}) {
  const safe = result?.ok === true && result.data?.safeToShutdown === true
  const blockers = (result?.errors ?? []).map((error) => Object.freeze({
    code: error.code ?? null,
    message: error.message ?? String(error),
  }))
  if (result?.ok === true && !safe) {
    blockers.push(Object.freeze({
      code: "GC_DURABLE_RESTART_REPLAY_NOT_IMPLEMENTED",
      message: "GC inventory or owned orders remain in memory; durable persistence and restart replay are required before process shutdown.",
    }))
  }
  return Object.freeze({
    symbol,
    status: safe ? "SAFE_TO_SHUTDOWN" : "BLOCKED",
    blockers: Object.freeze(blockers),
  })
}

function createSafetySnapshot({ symbols,
  results } = {}) {
  const markets = symbols.map((symbol) => createMarketSafetySnapshot({
    symbol,
    result: results.get(symbol),
  }))
  const safe = markets.every((market) => market.status === "SAFE_TO_SHUTDOWN")
  return Object.freeze({
    status: safe ? "SAFE_TO_SHUTDOWN" : "BLOCKED",
    markets: Object.freeze(markets),
  })
}

function logAggressiveShutdownDiagnostic({
  logger,
  shutdownCorrelationId,
  symbol,
  status,
  error,
} = {}) {
  try {
    logger?.debug?.({
      message: "Aggressive strategy shutdown market diagnostic",
      diagnosticArea: "AGGRESSIVE_SHUTDOWN",
      diagnosticEvent: "AGGRESSIVE_SHUTDOWN_MARKET_TRANSITION",
      shutdownCorrelationId: shutdownCorrelationId ?? null,
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      symbol,
      status,
      ...(error ? {
        failureCode: error.code ?? null,
        failureName: error.name ?? "Error",
      } : {}),
    })
  } catch {
    // Diagnostics must not change strategy shutdown behavior.
  }
}

async function runAggressiveShutdownMarkets({
  engine,
  symbols,
  results,
  drainUserDataEvents,
  signal,
  logger,
  shutdownCorrelationId,
} = {}) {
  for (const symbol of symbols) {
    if (signal?.aborted) {
      throw signal.reason ?? new Error("GC shutdown safety was aborted")
    }
    logAggressiveShutdownDiagnostic({
      logger,
      shutdownCorrelationId,
      symbol,
      status: "STARTED",
    })
    try {
      const result = await engine.stopAggressiveMarket({
        symbol,
        shutdownRecoveryOnly: true,
        drainUserDataEvents,
      })
      results.set(symbol, result)
      logAggressiveShutdownDiagnostic({
        logger,
        shutdownCorrelationId,
        symbol,
        status: result?.ok === true && result.data?.safeToShutdown === true
          ? "SAFE"
          : "BLOCKED",
        error: result?.errors?.[0],
      })
    } catch (error) {
      results.set(symbol, toResult({ error }))
      logAggressiveShutdownDiagnostic({
        logger,
        shutdownCorrelationId,
        symbol,
        status: "FAILED",
        error,
      })
    }
  }
  return toResult({
    data: {
      markets: symbols.map((symbol) => createMarketSafetySnapshot({
        symbol,
        result: results.get(symbol),
      })),
    },
  })
}

export function createAggressiveShutdownParticipant({
  engine,
  symbols = [],
  drainUserDataEvents = async () => {},
  logger,
  shutdownCorrelationId,
} = {}) {
  if (!engine || typeof engine.stopAggressiveMarket !== "function" ||
      typeof engine.beginShutdown !== "function" ||
      !Array.isArray(symbols) ||
      typeof drainUserDataEvents !== "function") {
    throw new TypeError("GC shutdown participant requires its strategy-scoped trading engine and markets")
  }
  const results = new Map()
  return Object.freeze({
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    beginShutdown: () => engine.beginShutdown(),
    waitUntilSafe: ({ signal } = {}) => runAggressiveShutdownMarkets({
      engine,
      symbols,
      results,
      drainUserDataEvents,
      signal,
      logger,
      shutdownCorrelationId,
    }),
    isSafeToShutdown: () => symbols.every((symbol) =>
      results.get(symbol)?.ok === true &&
      results.get(symbol)?.data?.safeToShutdown === true),
    getSafetySnapshot: () => createSafetySnapshot({
      symbols,
      results,
    }),
  })
}

