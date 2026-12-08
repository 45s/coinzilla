import assert from "node:assert/strict"
import nodeTest from "node:test"
import * as compatibilityFacade from "../../conservative-trading-engine.js"
import * as localCompatibilityFacade from "./conservative-trading-engine.js"
import * as strategyFacade from "./trading-engine.js"

nodeTest("preserves both historical entry points as re-exports of the strategy facade", () => {
  for (const facade of [compatibilityFacade, localCompatibilityFacade]) {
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
