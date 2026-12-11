import assert from "node:assert/strict"
import nodeTest from "node:test"
import * as compatibilityFacade from "../../../../use-cases/conservative-trading-engine.js"
import * as strategyFacade from "./trading-engine.js"

nodeTest("preserves the historical compatibility entry point as a re-export of the strategy facade", () => {
  for (const facade of [compatibilityFacade]) {
    assert.equal(
      facade.makeConservativeTradingEngine,
      strategyFacade.makeConservativeTradingEngine,
    )
    assert.equal(
      facade.createMarketBook,
      strategyFacade.createMarketBook,
    )
  }
})

nodeTest("rejects invalid market-book input through the historical compatibility entry point", () => {
  for (const historicalFacade of [compatibilityFacade]) {
    assert.throws(
      () => historicalFacade.createMarketBook({}),
      {
        name: "TypeError",
        message: "createMarketBook requires a normalized bookTicker object",
      },
    )
  }
})
