import assert from "node:assert/strict"
import test from "node:test"

import {
  assertStrategyPortfolioCapabilities,
  createStrategyPortfolioCapabilitiesFactory,
} from "./create-strategy-portfolio-capabilities-factory.js"
import {
  assertStrategyPortfolioCapabilities as assertOriginalCapabilities,
  createStrategyPortfolioCapabilitiesFactory as createOriginalFactory,
} from "../create-strategy-portfolio-capabilities-factory.js"

test("portfolio capability composition exposes its public bootstrap factory", () => {
  assert.equal(createStrategyPortfolioCapabilitiesFactory, createOriginalFactory)
  assert.equal(assertStrategyPortfolioCapabilities, assertOriginalCapabilities)
  assert.equal(typeof createStrategyPortfolioCapabilitiesFactory, "function")
  assert.equal(typeof assertStrategyPortfolioCapabilities, "function")
})
