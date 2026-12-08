import assert from "node:assert/strict"
import nodeTest from "node:test"
import { validateConservativeTradingEngineOptions } from "./validate-conservative-trading-engine-options.js"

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
