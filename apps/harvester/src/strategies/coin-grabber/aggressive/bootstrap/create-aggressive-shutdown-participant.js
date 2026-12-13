import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"

function createMarketSafetySnapshot({ symbol, result } = {}) {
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

function createSafetySnapshot({ symbols, results } = {}) {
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

async function runAggressiveShutdownMarkets({
  engine,
  symbols,
  results,
  drainUserDataEvents,
  signal,
} = {}) {
  for (const symbol of symbols) {
    if (signal?.aborted) {
      throw signal.reason ?? new Error("GC shutdown safety was aborted")
    }
    try {
      const result = await engine.stopAggressiveMarket({
        symbol,
        shutdownRecoveryOnly: true,
        drainUserDataEvents,
      })
      results.set(symbol, result)
    } catch (error) {
      results.set(symbol, toResult({ error }))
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

