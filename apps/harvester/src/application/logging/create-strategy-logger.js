import { strategyMetadataById } from "./strategy-metadata.js"
import { normalizeStrategyId } from "../../domain/strategies/strategy-ids.js"

const STRATEGY_LOG_METHODS = Object.freeze([
  "trace",
  "debug",
  "info",
  "warn",
  "warning",
  "error",
  "success",
  "system",
])

function getCanonicalStrategyId(strategyId) {
  try {
    return normalizeStrategyId({ strategyId })
  } catch {
    return undefined
  }
}

function isSupportedStrategyId(strategyId) {
  const canonicalStrategyId = getCanonicalStrategyId(strategyId)
  return canonicalStrategyId !== undefined &&
    Object.hasOwn(strategyMetadataById, canonicalStrategyId)
}

function createStrategyLogData({ data, strategyId } = {}) {
  if (data instanceof Error) {
    return {
      message: data.message,
      error: data,
      strategyId,
    }
  }
  if (data && typeof data === "object" && !Array.isArray(data)) {
    return {
      ...data,
      strategyId: (() => {
        const dataStrategyId = getCanonicalStrategyId(data.strategyId)
        return dataStrategyId !== undefined &&
          Object.hasOwn(strategyMetadataById, dataStrategyId)
          ? dataStrategyId
          : strategyId
      })(),
    }
  }
  return {
    message: String(data ?? ""),
    strategyId,
  }
}

/** Add immutable strategy ownership to every structured log emitted by a strategy workflow. */
export function createStrategyLogger({ logger, strategyId } = {}) {
  if (!logger || typeof logger !== "object") {
    throw new TypeError("Strategy logger requires a shared logger")
  }
  const canonicalStrategyId = getCanonicalStrategyId(strategyId)
  if (canonicalStrategyId === undefined ||
      !Object.hasOwn(strategyMetadataById, canonicalStrategyId)) {
    throw new TypeError("Strategy logger requires a supported strategy ID")
  }

  const strategyLogger = Object.fromEntries(
    STRATEGY_LOG_METHODS.map((method) => [
      method,
      (data) => {
        if (typeof logger[method] !== "function") {
          return undefined
        }
        return logger[method](createStrategyLogData({
          data,
          strategyId: canonicalStrategyId,
        }))
      },
    ]),
  )
  return Object.freeze(strategyLogger)
}
