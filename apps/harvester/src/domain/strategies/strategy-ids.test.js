import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId, normalizeStrategyId } from "./strategy-ids.js"

test("StrategyId exposes the canonical Legacy Position Reducer identity", () => {
  assert.deepEqual(StrategyId, {
    COIN_GRABBER: "CG_coinGrabber",
    COIN_GRABBER_AGGRESSIVE: "GC-aggressive",
    LEGACY_POSITION_REDUCER: "legacy-position-reducer",
    RECOVERY_SELLER: "legacy-position-reducer",
  }, "The source-compatibility alias must resolve to the canonical LPR identity, never the historical persisted ID.")
})

test("StrategyId is immutable", () => {
  assert.equal(Object.isFrozen(StrategyId), true, "Strategy identifiers must remain immutable.")
  assert.throws(() => {
    StrategyId.COIN_GRABBER = "changed"
  }, TypeError, "A caller must not be able to mutate a registered strategy identity.")
})

test("normalizes historical Recovery Seller identifiers to the canonical LPR identity", () => {
  assert.equal(
    normalizeStrategyId({ strategyId: "RS_recoverySeller" }),
    "legacy-position-reducer",
    "Historical persisted Recovery Seller ownership must be readable as the canonical LPR identity.",
  )
  assert.equal(
    normalizeStrategyId({ strategyId: "recovery-seller" }),
    "legacy-position-reducer",
    "The documented historical strategy slug must also normalize without rewriting its source record.",
  )
})
