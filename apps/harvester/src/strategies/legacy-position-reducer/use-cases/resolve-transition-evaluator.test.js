import assert from "node:assert/strict"
import test from "node:test"
import { resolveLegacyPositionReducerTransitionEvaluator } from "./resolve-transition-evaluator.js"

test("accepts canonical and historical evaluator callbacks at the compatibility boundary", () => {
  const canonical = () => "canonical"
  assert.equal(resolveLegacyPositionReducerTransitionEvaluator({ canonical }), canonical)
  assert.equal(resolveLegacyPositionReducerTransitionEvaluator({ historical: canonical }), canonical)
  assert.equal(resolveLegacyPositionReducerTransitionEvaluator({ canonical, historical: canonical }), canonical)
})

test("rejects conflicting evaluator callbacks", () => {
  assert.throws(
    () => resolveLegacyPositionReducerTransitionEvaluator({
      canonical: () => "canonical",
      historical: () => "historical",
    }),
    /Conflicting evaluateLegacyPositionReducerTransition/,
  )
})
