import assert from "node:assert/strict"
import test from "node:test"
import { createHarvesterStrategyFactValidators } from "./create-harvester-strategy-fact-validators.js"

test("delegates canonical and historical LPR mixed-sell fact types to the LPR public validator", () => {
  const registry = createHarvesterStrategyFactValidators()
  assert.throws(
    () => registry.validate({
      factType: "LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED",
      canonicalData: {},
      factId: "fact-1",
      runtimeSessionId: "session-1",
    }),
    /mixed-sell reconciliation fact/,
    "The canonical LPR fact type must be validated by the owning strategy, not accepted by shared schema code.",
  )
  assert.throws(
    () => registry.validate({
      factType: "RECOVERY_SELLER_MIXED_SELL_RECONCILED",
      canonicalData: {},
      factId: "fact-2",
      runtimeSessionId: "session-1",
    }),
    /mixed-sell reconciliation fact/,
    "The historical fact type must use the same LPR policy only at the persistence compatibility boundary.",
  )
})

test("fails closed when a strategy-owned fact has no registered validator", () => {
  const registry = createHarvesterStrategyFactValidators()
  assert.throws(
    () => registry.validate({
      factType: "UNREGISTERED_STRATEGY_FACT",
      canonicalData: {},
      factId: "fact-3",
      runtimeSessionId: "session-1",
    }),
    /No owning strategy fact validator/,
    "Unknown strategy-owned persistence facts must not bypass their owning strategy validator.",
  )
})
