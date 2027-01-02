import assert from "node:assert/strict"
import test from "node:test"

import { EXTERNAL_ORDERS_POLICIES } from "../../domain/external-orders-policy.js"
import { TRADING_ENVIRONMENTS } from "../../domain/trading-environment.js"
import { resolveLegacyPositionReducerPairs } from "./resolve-legacy-position-reducer-pairs.js"

function createPair(overrides = {}) {
  return {
    enabled: true,
    tradingEnvironment: TRADING_ENVIRONMENTS.BOTH,
    externalOrdersPolicy: EXTERNAL_ORDERS_POLICIES.BLOCK,
    investmentLimit: "100",
    ...overrides,
  }
}

function createStrategyConfig({ enabled = true, pairs = { ADAUSDT: createPair() } } = {}) {
  return {
    enabled,
    pairs,
  }
}

test("returns no LPR pairs when execution symbols are absent or empty", () => {
  const strategyConfig = createStrategyConfig()

  assert.deepEqual(resolveLegacyPositionReducerPairs({
    strategyConfig,
    tradingMode: TRADING_ENVIRONMENTS.TESTNET,
  }), {})
  assert.deepEqual(resolveLegacyPositionReducerPairs({
    strategyConfig,
    tradingMode: TRADING_ENVIRONMENTS.TESTNET,
    executionSymbols: [],
  }), {})
})

test("requires the LPR strategy to be explicitly enabled before resolving routes", () => {
  assert.throws(
    () => resolveLegacyPositionReducerPairs({
      strategyConfig: createStrategyConfig({ enabled: false }),
      tradingMode: TRADING_ENVIRONMENTS.TESTNET,
      executionSymbols: ["ADAUSDT"],
    }),
    /must be explicitly enabled/,
  )
  assert.throws(
    () => resolveLegacyPositionReducerPairs({
      tradingMode: TRADING_ENVIRONMENTS.TESTNET,
      executionSymbols: ["ADAUSDT"],
    }),
    /must be explicitly enabled/,
  )
})

test("requires an object market-pair map", () => {
  assert.throws(
    () => resolveLegacyPositionReducerPairs({
      strategyConfig: {
        enabled: true,
        pairs: [],
      },
      tradingMode: TRADING_ENVIRONMENTS.TESTNET,
      executionSymbols: ["ADAUSDT"],
    }),
    /pairs must be an object/,
  )
})

test("rejects selected LPR markets that are missing or not explicitly enabled", () => {
  for (const pairs of [
    {},
    { ADAUSDT: createPair({ enabled: false }) },
    { ADAUSDT: { tradingEnvironment: TRADING_ENVIRONMENTS.BOTH } },
  ]) {
    assert.throws(
      () => resolveLegacyPositionReducerPairs({
        strategyConfig: createStrategyConfig({ pairs }),
        tradingMode: TRADING_ENVIRONMENTS.TESTNET,
        executionSymbols: ["ADAUSDT"],
      }),
      /not explicitly enabled/,
    )
  }
})

test("rejects unsupported LPR trading environments", () => {
  assert.throws(
    () => resolveLegacyPositionReducerPairs({
      strategyConfig: createStrategyConfig({
        pairs: { ADAUSDT: createPair({ tradingEnvironment: "production" }) },
      }),
      tradingMode: TRADING_ENVIRONMENTS.TESTNET,
      executionSymbols: ["ADAUSDT"],
    }),
    /unsupported tradingEnvironment/,
  )
})

test("rejects LPR markets that do not match the selected trading mode", () => {
  assert.throws(
    () => resolveLegacyPositionReducerPairs({
      strategyConfig: createStrategyConfig({
        pairs: { ADAUSDT: createPair({ tradingEnvironment: TRADING_ENVIRONMENTS.LIVE }) },
      }),
      tradingMode: TRADING_ENVIRONMENTS.TESTNET,
      executionSymbols: ["ADAUSDT"],
    }),
    /not enabled for TRADING_MODE/,
  )
})

test("removes the selector and defaults an unspecified external-order policy", () => {
  const result = resolveLegacyPositionReducerPairs({
    strategyConfig: createStrategyConfig({
      pairs: {
        ADAUSDT: createPair({
          externalOrdersPolicy: undefined,
          tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
        }),
      },
    }),
    tradingMode: TRADING_ENVIRONMENTS.TESTNET,
    executionSymbols: ["ADAUSDT"],
  })

  assert.deepEqual(result.ADAUSDT, {
    enabled: true,
    investmentLimit: "100",
    externalOrdersPolicy: EXTERNAL_ORDERS_POLICIES.IGNORE,
  })
  assert.equal(Object.hasOwn(result.ADAUSDT, "tradingEnvironment"), false)
})

test("preserves an explicitly configured external-order policy", () => {
  const result = resolveLegacyPositionReducerPairs({
    strategyConfig: createStrategyConfig(),
    tradingMode: TRADING_ENVIRONMENTS.TESTNET,
    executionSymbols: ["ADAUSDT"],
  })

  assert.equal(result.ADAUSDT.externalOrdersPolicy, EXTERNAL_ORDERS_POLICIES.BLOCK)
})
