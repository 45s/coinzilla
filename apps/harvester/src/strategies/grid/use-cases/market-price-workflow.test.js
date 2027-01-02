import test from "node:test"
import assert from "node:assert/strict"
import { createGridMarketManager } from "./market-price-workflow.js"

test("exports the Grid market manager factory", () => {
  assert.equal(typeof createGridMarketManager, "function")
})
