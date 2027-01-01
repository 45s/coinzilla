import assert from "node:assert/strict"
import test from "node:test"

import { StrategyId } from "../../shared/domain/strategy-ids.js"
import { resolveExecutionRouteSymbols } from "./resolve-execution-route-symbols.js"

const strategyConfig = Object.freeze({
  enabled: true,
  pairs: Object.freeze({
    DOGEUSDT: Object.freeze({ enabled: true }),
  }),
})
const legacyPositionReducerStrategyConfig = Object.freeze({
  enabled: true,
  pairs: Object.freeze({
    LINEAUSDT: Object.freeze({ enabled: true }),
  }),
})
const disabledGridStrategyConfig = Object.freeze({
  enabled: false,
  pairs: Object.freeze({
    HYPEUSDT: Object.freeze({ enabled: true }),
  }),
})

test("infers flat provider symbols only for enabled strategy-market ownership", () => {
  const result = resolveExecutionRouteSymbols({
    executionSymbols: ["DOGEUSDT", "LINEAUSDT", "HYPEUSDT"],
    strategyConfig,
    legacyPositionReducerStrategyConfig,
    gridStrategyConfig: disabledGridStrategyConfig,
  })

  assert.deepEqual(result.conservativeExecutionSymbols, ["DOGEUSDT"])
  assert.deepEqual(result.legacyPositionReducerExecutionSymbols, ["LINEAUSDT"])
  assert.deepEqual(result.gridExecutionSymbols, [])
  assert.deepEqual(result.executionSymbols, ["DOGEUSDT", "LINEAUSDT"])
  assert.deepEqual(result.executionRoutes, [
    {
      strategyId: StrategyId.COIN_GRABBER,
      symbol: "DOGEUSDT",
    },
    {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      symbol: "LINEAUSDT",
    },
  ])
})

test("filters explicit routes for disabled strategies while retaining enabled strategy routes", () => {
  const result = resolveExecutionRouteSymbols({
    executionSymbols: ["DOGEUSDT", "LINEAUSDT"],
    executionRoutes: [
      {
        strategyId: StrategyId.COIN_GRABBER,
        symbol: "DOGEUSDT",
      },
      {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        symbol: "LINEAUSDT",
      },
    ],
    strategyConfig,
    legacyPositionReducerStrategyConfig: {
      ...legacyPositionReducerStrategyConfig,
      enabled: false,
    },
    gridStrategyConfig: disabledGridStrategyConfig,
  })

  assert.deepEqual(result.executionSymbols, ["DOGEUSDT"])
  assert.deepEqual(result.executionRoutes, [
    {
      strategyId: StrategyId.COIN_GRABBER,
      symbol: "DOGEUSDT",
    },
  ])
})

test("preserves implicit Conservative routes when no explicit route list is supplied", () => {
  const result = resolveExecutionRouteSymbols({
    strategyConfig,
  })

  assert.equal(result.conservativeExecutionSymbols, undefined)
  assert.equal(result.executionRoutes, undefined)
})

test("rejects an explicit route list when every owning strategy is disabled", () => {
  assert.throws(
    () => resolveExecutionRouteSymbols({
      executionSymbols: ["DOGEUSDT"],
      executionRoutes: [
        {
          strategyId: StrategyId.COIN_GRABBER,
          symbol: "DOGEUSDT",
        },
      ],
      strategyConfig: {
        ...strategyConfig,
        enabled: false,
      },
    }),
    /no enabled strategy execution routes/i,
  )
})

test("rejects execution symbol lists that do not match explicit route markets", () => {
  assert.throws(
    () => resolveExecutionRouteSymbols({
      executionSymbols: ["LINEAUSDT"],
      executionRoutes: [
        {
          strategyId: StrategyId.COIN_GRABBER,
          symbol: "DOGEUSDT",
        },
      ],
      strategyConfig,
    }),
    /executionSymbols must match/i,
  )
})

test("rejects duplicate routes for one strategy and market", () => {
  assert.throws(
    () => resolveExecutionRouteSymbols({
      executionRoutes: [
        {
          strategyId: StrategyId.COIN_GRABBER,
          symbol: "DOGEUSDT",
        },
        {
          strategyId: StrategyId.COIN_GRABBER,
          symbol: "DOGEUSDT",
        },
      ],
      strategyConfig,
    }),
    /duplicate.*DOGEUSDT/i,
  )
})

test("rejects unsupported strategy route identifiers", () => {
  assert.throws(
    () => resolveExecutionRouteSymbols({
      executionRoutes: [
        {
          strategyId: "unknown-strategy",
          symbol: "DOGEUSDT",
        },
      ],
      strategyConfig,
    }),
    /Unsupported execution strategy route/i,
  )
})
