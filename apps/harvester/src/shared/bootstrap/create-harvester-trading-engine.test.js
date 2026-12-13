import assert from "node:assert/strict"
import test from "node:test"
import { createHarvesterTradingEngine } from "./create-harvester-trading-engine.js"

test("builds strategy loggers before validating a shared logger-backed engine composition", () => {
  assert.throws(
    () => createHarvesterTradingEngine({
      logger: {},
    }),
    /strategyPolicy must provide/,
    "A shared logger is wrapped for each strategy before the required strategy policy validation runs.",
  )
})

test("keeps strategy logging optional when the engine has no shared logger", () => {
  assert.throws(
    () => createHarvesterTradingEngine({}),
    /strategyPolicy must provide/,
    "An engine without a shared logger must still reach the same required strategy policy validation.",
  )
})

test("accepts the canonical LPR evaluator input path before validating the rest of the composition", () => {
  assert.throws(
    () => createHarvesterTradingEngine({
      legacyPositionReducerPairs: {
        BTCUSDT: {},
      },
      evaluateLegacyPositionReducerTransition: () => ({
        ok: true,
      }),
      logger: {},
    }),
    /strategyPolicy must provide/,
    "A supplied canonical LPR evaluator must be selected without requiring a historical evaluator alias.",
  )
})
