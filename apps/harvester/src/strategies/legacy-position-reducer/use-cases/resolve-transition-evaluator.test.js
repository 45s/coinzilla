import assert from "node:assert/strict"
import test from "node:test"
import { resolveLegacyPositionReducerTransitionEvaluator } from "./resolve-transition-evaluator.js"

test("prefers the canonical evaluator and accepts the historical evaluator at the compatibility boundary", () => {
  const canonical = () => "canonical"
  assert.equal(resolveLegacyPositionReducerTransitionEvaluator({ canonical }), canonical)
  assert.equal(resolveLegacyPositionReducerTransitionEvaluator({ historical: canonical }), canonical)
  assert.equal(resolveLegacyPositionReducerTransitionEvaluator({
    canonical,
    historical: canonical,
  }), canonical)
})

test("rejects conflicting canonical and historical evaluators", () => {
  assert.throws(
    () => resolveLegacyPositionReducerTransitionEvaluator({
      canonical: () => "canonical",
      historical: () => "historical",
    }),
    /Conflicting evaluateLegacyPositionReducerTransition/,
  )
})
