import assert from "node:assert/strict"
import nodeTest from "node:test"
import { validateConservativeTradingEngineOptions } from "./validate-trading-engine-options.js"

function createValidOptions() {
  return {
    strategyPolicy: {
      evaluate: () => undefined,
      evaluateTrailingBuyRepricing: () => undefined,
    },
    getPortfolio: () => undefined,
    getRecoveryLedger: () => undefined,
    getMarketMetadata: () => undefined,
    getAccountSnapshot: () => undefined,
    updateTradingAccounting: () => undefined,
    completeRecoveryCycle: () => undefined,
    canTrade: () => true,
    onPause: () => undefined,
    isStopping: () => false,
    isMarketPriceFresh: () => true,
    isMarketBookFresh: () => true,
    now: () => 1,
    hasUnownedOpenOrdersForSymbol: () => false,
    initialState: {},
  }
}

nodeTest("accepts the complete required Conservative engine ports and callbacks", () => {
  assert.doesNotThrow(() => validateConservativeTradingEngineOptions(
    createValidOptions(),
  ))
})

nodeTest("rejects missing required callbacks and incomplete strategy policies", () => {
  const missingCallback = createValidOptions()
  delete missingCallback.getPortfolio
  assert.throws(
    () => validateConservativeTradingEngineOptions(missingCallback),
    /getPortfolio must be a function/,
  )
  const incompletePolicy = createValidOptions()
  delete incompletePolicy.strategyPolicy.evaluateTrailingBuyRepricing
  assert.throws(
    () => validateConservativeTradingEngineOptions(incompletePolicy),
    /strategyPolicy must provide evaluate and evaluateTrailingBuyRepricing/,
  )
})

nodeTest("requires durable submission callbacks as a complete pair when configured", () => {
  const options = {
    ...createValidOptions(),
    requireOperationalStateSubmissionDurability: true,
    onOperationalStateSubmissionIntent: () => undefined,
  }
  assert.throws(
    () => validateConservativeTradingEngineOptions(options),
    /must be provided together/,
  )
})

nodeTest("rejects invalid initial state before engine composition", () => {
  const options = {
    ...createValidOptions(),
    initialState: [],
  }
  assert.throws(
    () => validateConservativeTradingEngineOptions(options),
    /initialState must be an object/,
  )
})


nodeTest("accepts complete optional lifecycle callback pairs and the canonical LPR evaluator", () => {
  const options = {
    ...createValidOptions(),
    getVolatilityData: () => ({
      ok: true,
    }),
    onOperationalStateSubmissionIntent: async () => ({
      ok: true,
      data: { durable: true },
    }),
    onOperationalStateSubmissionOutcome: async () => ({
      ok: true,
      data: { durable: true },
    }),
    requireOperationalStateSubmissionDurability: true,
    onOperationalStateCancellationIntent: async () => ({
      ok: true,
      data: { durable: true },
    }),
    onOperationalStateCancellationOutcome: async () => ({
      ok: true,
      data: { durable: true },
    }),
    onOperationalStateStrategyMarketPaused: async () => ({
      ok: true,
      data: { durable: true },
    }),
    evaluateLegacyPositionReducerTransition: async () => ({ ok: true }),
  }

  assert.doesNotThrow(() => validateConservativeTradingEngineOptions(options))
})

nodeTest("rejects invalid optional callbacks and durability settings", () => {
  const invalidCases = [
    ["getVolatilityData", true, /getVolatilityData must be a function/],
    ["isMarketPriceFresh", true, /isMarketPriceFresh must be a function/],
    ["isMarketBookFresh", true, /isMarketBookFresh must be a function/],
    ["now", true, /now must be a function/],
    ["hasUnownedOpenOrdersForSymbol", true, /hasUnownedOpenOrdersForSymbol must be a function/],
    ["onOperationalStateSubmissionIntent", true, /onOperationalStateSubmissionIntent must be a function/],
    ["onOperationalStateSubmissionOutcome", true, /onOperationalStateSubmissionOutcome must be a function/],
    ["requireOperationalStateSubmissionDurability", "true", /requireOperationalStateSubmissionDurability must be a boolean/],
    ["onOperationalStateCancellationIntent", true, /onOperationalStateCancellationIntent must be a function/],
    ["onOperationalStateCancellationOutcome", true, /onOperationalStateCancellationOutcome must be a function/],
    ["onOperationalStateStrategyMarketPaused", true, /onOperationalStateStrategyMarketPaused must be a function/],
    ["evaluateLegacyPositionReducerTransition", true, /evaluateLegacyPositionReducerTransition must be a function/],
  ]

  for (const [name, value, expectedError] of invalidCases) {
    assert.throws(
      () => validateConservativeTradingEngineOptions({
        ...createValidOptions(),
        [name]: value,
      }),
      expectedError,
      `${name} must reject invalid values before engine composition.`,
    )
  }
})

nodeTest("requires both cancellation Operational State callbacks only when the store is enabled", () => {
  assert.doesNotThrow(() => validateConservativeTradingEngineOptions({
    ...createValidOptions(),
    requireOperationalStateCancellationDurability: false,
  }))
  assert.throws(
    () => validateConservativeTradingEngineOptions({
      ...createValidOptions(),
      requireOperationalStateCancellationDurability: true,
    }),
    /are required when cancellation durability is enabled/,
  )
  assert.throws(
    () => validateConservativeTradingEngineOptions({
      ...createValidOptions(),
      requireOperationalStateCancellationDurability: "true",
    }),
    /requireOperationalStateCancellationDurability must be a boolean/,
  )
})

nodeTest("requires cancellation callback pairs and durable callbacks when durability is enabled", () => {
  assert.throws(
    () => validateConservativeTradingEngineOptions({
      ...createValidOptions(),
      onOperationalStateCancellationIntent: () => undefined,
    }),
    /onOperationalStateCancellationIntent and onOperationalStateCancellationOutcome must be provided together/,
  )

  assert.throws(
    () => validateConservativeTradingEngineOptions({
      ...createValidOptions(),
      requireOperationalStateSubmissionDurability: true,
    }),
    /are required when the Operational State Store is configured/,
  )
})
