import assert from "node:assert/strict"
import test from "node:test"
import { createHarvesterStrategyFactValidators } from "./create-harvester-strategy-fact-validators.js"

test("rejects fact types without an owning strategy validator", () => {
  const validators = createHarvesterStrategyFactValidators()
  assert.throws(() => validators.validate({
    factType: "UNKNOWN_STRATEGY_FACT",
    canonicalData: {},
    factId: "fact-1",
    runtimeSessionId: "session-1",
  }), /No owning strategy fact validator/)
})

test("keeps the historical fact name only as a persistence compatibility alias", () => {
  const validators = createHarvesterStrategyFactValidators()
  assert.throws(() => validators.validate({
    factType: "RECOVERY_SELLER_MIXED_SELL_RECONCILED",
    canonicalData: {},
    factId: "fact-1",
    runtimeSessionId: "session-1",
  }), /Legacy Position Reducer|mixed-SELL|canonical/)
})
