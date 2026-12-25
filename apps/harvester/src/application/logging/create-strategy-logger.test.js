import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../shared/domain/strategy-ids.js"
import { createStrategyLogger as createStrategyLoggerUseCase } from "./create-strategy-logger.js"
import { strategyMetadataById } from "../../bootstrap/strategy-metadata.js"

const createStrategyLogger = (options = {}) => createStrategyLoggerUseCase({
  ...options,
  strategyMetadataById,
})

const LOG_METHODS = Object.freeze([
  "trace",
  "debug",
  "info",
  "warn",
  "warning",
  "error",
  "success",
  "system",
])

test("adds the configured strategy identity when structured data has no supported owner", () => {
  const calls = []
  const logger = Object.fromEntries(LOG_METHODS.map((method) => [
    method,
    (data) => calls.push({
      method,
      data,
    }),
  ]))
  const strategyLogger = createStrategyLogger({
    logger,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const originalData = {
    message: "Market price evaluated",
    strategyId: "UNKNOWN_STRATEGY",
    symbol: "ADAUSDT",
  }

  for (const method of LOG_METHODS) {
    strategyLogger[method](originalData)
  }

  assert.deepEqual(
    calls.map(({ method }) => method),
    LOG_METHODS,
    "A strategy logger must forward every supported shared logger method.",
  )
  assert.ok(
    calls.every(({ data }) => data.strategyId === StrategyId.COIN_GRABBER),
    "A strategy logger must stamp every emitted record with its owning strategy when no supported canonical owner is present.",
  )
  assert.equal(
    originalData.strategyId,
    "UNKNOWN_STRATEGY",
    "Adding strategy ownership must not mutate the caller's structured log object.",
  )
})

test("preserves Error instances as structured error diagnostics", () => {
  const calls = []
  const logger = {
    error(data) {
      calls.push(data)
    },
  }
  const error = new Error("Strategy evaluation failed")
  const strategyLogger = createStrategyLogger({
    logger,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  })

  strategyLogger.error(error)

  assert.equal(
    calls[0].error,
    error,
    "Strategy-scoped logging must preserve the original Error instance for shared structured error normalization.",
  )
  assert.equal(
    calls[0].strategyId,
    StrategyId.LEGACY_POSITION_REDUCER,
    "Error diagnostics must retain the strategy that owns the failing workflow.",
  )
})

test("normalizes historical strategy owners before writing structured logs", () => {
  const calls = []
  const logger = {
    info(data) {
      calls.push(data)
    },
  }
  const strategyLogger = createStrategyLogger({
    logger,
    strategyId: StrategyId.COIN_GRABBER,
  })

  strategyLogger.info({
    message: "Historical Recovery Seller order accepted",
    strategyId: "RS_recoverySeller",
  })

  assert.equal(
    calls[0].strategyId,
    StrategyId.LEGACY_POSITION_REDUCER,
    "Historical strategy owners must be normalized to the canonical identity before entering shared logs.",
  )
})

test("rejects unsupported strategy identities instead of emitting ambiguous ownership", () => {
  assert.throws(
    () => createStrategyLogger({
      logger: { info() {} },
      strategyId: "UNKNOWN_STRATEGY",
    }),
    /supported strategy ID/,
    "A strategy logger must reject unknown identities rather than silently labeling them as system diagnostics.",
  )
})


test("preserves a valid canonical strategy owner already present on an order diagnostic", () => {
  const calls = []
  const logger = {
    info(data) {
      calls.push(data)
    },
  }
  const strategyLogger = createStrategyLogger({
    logger,
    strategyId: StrategyId.COIN_GRABBER,
  })

  strategyLogger.info({
    message: "Legacy Position Reducer order accepted",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  })

  assert.equal(
    calls[0].strategyId,
    StrategyId.LEGACY_POSITION_REDUCER,
    "A valid OrderRegistry strategy owner must take precedence over the enclosing workflow's default strategy marker.",
  )
})
