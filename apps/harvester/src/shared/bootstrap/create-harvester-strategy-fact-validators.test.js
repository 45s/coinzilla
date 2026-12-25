import assert from "node:assert/strict"
import test from "node:test"
import { createHarvesterStrategyFactValidators } from "./create-harvester-strategy-fact-validators.js"

test("registers LPR-owned canonical and historical reconciliation fact types outside the generic allowlist", () => {
  const validators = createHarvesterStrategyFactValidators()

  assert.equal(
    validators.supports("LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED"),
    true,
    "The canonical LPR mixed-SELL reconciliation fact must be registered by its owning strategy.",
  )
  assert.equal(
    validators.supports("RECOVERY_SELLER_MIXED_SELL_RECONCILED"),
    true,
    "The historical LPR reconciliation fact must remain readable through its explicit compatibility validator.",
  )
  assert.throws(
    () => validators.validate({
      factType: "RECOVERY_SELLER_MIXED_SELL_RECONCILED",
      canonicalData: {},
      operation: "append",
    }),
    /Historical Recovery Seller reconciliation facts are read-only/,
    "The historical fact identity must remain readable but must not be accepted for new writes.",
  )
})
