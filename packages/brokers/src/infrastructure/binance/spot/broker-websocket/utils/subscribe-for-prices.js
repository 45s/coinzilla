import { MarketStreamHealth } from "@coinzilla/entities"
import { adaptPublicStreamMessage } from "../helpers/public-stream-adapters.js"
import { createStreamName } from "./streams-protocol.js"
import { createMarketStreamLivenessMonitor } from "./market-stream-liveness.js"

function logSafely({ logger, level, message }) {
  try {
    logger?.[level]?.(message)
  } catch {
    // Logging failures must not interrupt market-data delivery.
  }
}

function getConnectionGeneration(marketConnection) {
  try {
    return marketConnection.diagnostics?.connectionGeneration ?? undefined
  } catch {
    return undefined
  }
}

function normalizeHealthStatus(status) {
  const normalized = {
    observing: "OBSERVING",
    healthy: "HEALTHY",
    stale: "DEGRADED",
    recovering: "RECOVERING",
    "awaiting-aggTrade": "RECOVERING",
    "recovery-failed": "UNHEALTHY",
    exhausted: "UNHEALTHY",
    recovered: "RECOVERED",
  }[status]
  return normalized ?? "UNKNOWN"
}

function getHealthReason(status) {
  return {
    observing: "AWAITING_INDEPENDENT_HEALTH_EVIDENCE",
    stale: "MARKET_DATA_GAP_SUSPECTED",
    recovering: "MARKET_DATA_RECOVERY_IN_PROGRESS",
    "awaiting-aggTrade": "MARKET_DATA_RECOVERY_AWAITING_EVENTS",
    "recovery-failed": "MARKET_DATA_RECOVERY_FAILED",
    exhausted: "MARKET_DATA_RECOVERY_EXHAUSTED",
  }[status]
}

function createHealthSnapshot({ status, diagnostics, marketConnection }) {
  const input = {
    symbol: diagnostics.symbol,
    status: normalizeHealthStatus(status),
    observedAt: diagnostics.observedAt,
    recoveryAttempts: diagnostics.recoveryAttempts,
    connectionGeneration: getConnectionGeneration(marketConnection),
  }
  const reason = getHealthReason(status)
  if (reason) {
    input.reason = reason
  }
  return new MarketStreamHealth(input)
}

function createStatusObserver({ logger, onHealth, marketConnection }) {
  return ({ status, diagnostics }) => {
    try {
      onHealth?.(createHealthSnapshot({
        status,
        diagnostics,
        marketConnection,
      }))
    } catch {
      // Consumer diagnostics must never interrupt exchange data delivery.
    }
    if (status === "exhausted") {return}
    const level = ["healthy", "recovered"].includes(status) ? "info" : "warn"
    logSafely({
      logger,
      level,
      message: {
        message: `Binance aggTrade stream ${status}`,
        ...diagnostics,
      },
    })
  }
}

function createErrorObserver({ logger, symbol }) {
  return (error) => logSafely({
    logger,
    level: "error",
    message: {
      message: "Binance aggTrade stream recovery failed",
      symbol,
      error,
    },
  })
}

function createMonitor({ options, state }) {
  return createMarketStreamLivenessMonitor({
    symbol: options.symbol,
    stallTimeoutMs: options.stallTimeoutMs,
    recoveryWindowMs: options.recoveryWindowMs,
    maxRecoveryAttempts: options.maxRecoveryAttempts,
    nowFn: options.nowFn,
    setTimeoutFn: options.setTimeoutFn,
    clearTimeoutFn: options.clearTimeoutFn,
    resubscribe: () => {
      const generation = ++state.generation
      state.recoveryPromise = state.recoveryPromise.catch(() => {}).then(async () => {
        if (state.disposed || generation !== state.generation) {return}
        await options.marketConnection.unsubscribe(options.stream, state.priceListener)
        if (state.disposed || generation !== state.generation) {return}
        await options.marketConnection.subscribe(options.stream, state.priceListener)
      })
      return state.recoveryPromise
    },
    onStatus: createStatusObserver({
      logger: options.logger,
      onHealth: options.onHealth,
      marketConnection: options.marketConnection,
    }),
    onError: createErrorObserver({
      logger: options.logger,
      symbol: options.symbol,
    }),
  })
}

async function cleanupFailedSubscription({ options, state, monitor }) {
  state.disposed = true
  state.generation += 1
  monitor.dispose()
  await state.recoveryPromise.catch(() => {})
  try {
    await options.marketConnection.unsubscribe(options.stream, state.priceListener)
  } catch (error) {
    logSafely({
      logger: options.logger,
      level: "error",
      message: {
        message: "Failed to clean up aggTrade after ticker liveness subscription failure",
        symbol: options.symbol,
        error,
      },
    })
  }
}

function createUnsubscriber({ options, state, monitor, tickerListener }) {
  return async function unsubscribe() {
    if (state.disposed) {return}
    state.disposed = true
    state.generation += 1
    monitor.dispose()
    await state.recoveryPromise.catch(() => {})
    await Promise.all([
      options.marketConnection.unsubscribe(options.stream, state.priceListener),
      options.marketConnection.unsubscribe(options.activityStream, tickerListener),
    ])
  }
}

function normalizePriceSubscriptionOptions(options) {
  if (typeof options.onPrice !== "function") {
    throw new TypeError("onPrice callback must be a function")
  }
  if (options.onHealth !== undefined && typeof options.onHealth !== "function") {
    throw new TypeError("onHealth callback must be a function")
  }
  if (typeof options.symbol !== "string" || !options.symbol.trim()) {
    throw new TypeError("A non-empty market symbol is required")
  }
  const symbol = options.symbol.trim().toUpperCase()
  return {
    ...options,
    symbol,
    stream: createStreamName("aggTrade", { symbol }),
    activityStream: createStreamName("rollingWindowTicker", { windowSize: "1h" }),
  }
}

function publishInitialHealthSnapshot({ options } = {}) {
  if (!options.onHealth) {
    return
  }
  try {
    options.onHealth(new MarketStreamHealth({
      symbol: options.symbol,
      status: "OBSERVING",
      observedAt: options.nowFn(),
      recoveryAttempts: 0,
      connectionGeneration: getConnectionGeneration(options.marketConnection),
      reason: "AWAITING_INDEPENDENT_HEALTH_EVIDENCE",
    }))
  } catch {
    // Consumer diagnostics must never interrupt exchange data delivery.
  }
}

async function subscribeMarketStreams({ options, state, monitor, tickerListener }) {
  try {
    await options.marketConnection.subscribe(options.stream, state.priceListener)
    await options.marketConnection.subscribe(options.activityStream, tickerListener)
  } catch (error) {
    await cleanupFailedSubscription({
      options,
      state,
      monitor,
    })
    throw error
  }
}

/**
 * Subscribe to aggTrade and use the rolling-window ticker's last trade ID
 * as independent evidence when deciding whether the aggTrade stream stalled.
 */
export async function subscribeForPrices(options) {
  const normalizedOptions = normalizePriceSubscriptionOptions(options)
  const state = {
    disposed: false,
    generation: 0,
    recoveryPromise: Promise.resolve(),
    priceListener: null,
  }
  const monitor = createMonitor({
    options: normalizedOptions,
    state,
  })
  state.priceListener = (message) => {
    monitor.onAggTrade(message)
    options.onPrice(adaptPublicStreamMessage(message))
  }
  const tickerListener = (message) => monitor.onTicker(message)
  publishInitialHealthSnapshot({ options: normalizedOptions })
  await subscribeMarketStreams({
    options: normalizedOptions,
    state,
    monitor,
    tickerListener,
  })
  return {
    stream: normalizedOptions.stream,
    unsubscribe: createUnsubscriber({
      options: normalizedOptions,
      state,
      monitor,
      tickerListener,
    }),
  }
}
