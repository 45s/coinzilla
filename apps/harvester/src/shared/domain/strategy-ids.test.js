import assert from "node:assert/strict"
import test from "node:test"
import {
  StrategyId,
  isKnownStrategyId,
  isLegacyPositionReducerStrategyId,
  normalizeStrategyId,
} from "./strategy-ids.js"

test("shared StrategyId exposes immutable canonical strategy identities", () => {
  assert.deepEqual(StrategyId, {
    COIN_GRABBER: "CG_coinGrabber",
    COIN_GRABBER_AGGRESSIVE: "GC-aggressive",
    LEGACY_POSITION_REDUCER: "legacy-position-reducer",
    CLASSIC_SPOT_GRID: "classic-spot-grid",
  })
  assert.equal(Object.isFrozen(StrategyId), true)
  assert.throws(() => { StrategyId.COIN_GRABBER = "changed" }, TypeError)
})

test("shared strategy identity normalizes historical LPR aliases", () => {
  for (const strategyId of ["RS_recoverySeller", "RS", "recovery-seller"]) {
    assert.equal(normalizeStrategyId({ strategyId }), StrategyId.LEGACY_POSITION_REDUCER)
    assert.equal(isLegacyPositionReducerStrategyId(strategyId), true)
  }
})

test("shared strategy identity preserves unknown non-empty identifiers", () => {
  assert.equal(normalizeStrategyId({ strategyId: "future-strategy" }), "future-strategy")
  assert.equal(isLegacyPositionReducerStrategyId("future-strategy"), false)
})

test("shared strategy identity rejects missing or invalid identifiers", () => {
  for (const strategyId of [undefined, null, "", "  ", 42]) {
    assert.throws(() => normalizeStrategyId({ strategyId }), TypeError)
    assert.equal(isLegacyPositionReducerStrategyId(strategyId), false)
  }
})

test("recognizes canonical and historical aliases but rejects unknown strategy identities", () => {
  assert.equal(isKnownStrategyId({ strategyId: StrategyId.COIN_GRABBER }), true)
  assert.equal(isKnownStrategyId({ strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE }), true)
  assert.equal(isKnownStrategyId({ strategyId: StrategyId.LEGACY_POSITION_REDUCER }), true)
  assert.equal(isKnownStrategyId({ strategyId: StrategyId.CLASSIC_SPOT_GRID }), true)
  assert.equal(isKnownStrategyId({ strategyId: "RS_recoverySeller" }), true)
  assert.equal(isKnownStrategyId({ strategyId: "UNKNOWN_STRATEGY" }), false)
  assert.equal(isKnownStrategyId({ strategyId: " " }), false)
})
