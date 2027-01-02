import test from "node:test"
import assert from "node:assert/strict"
import {
  createPriceObservationResult,
  isPriceWithinGridRange,
} from "./market-decision-workflow.js"

test("creates an explicit market decision and checks configured range boundaries", () => {
  const decision = createPriceObservationResult({
    outcome: "WAIT",
    action: "NO_ACTION",
    reasonCode: "GRID_NOT_READY",
    explanation: "Grid readiness is closed.",
  })
  assert.equal(decision.decision.reasonCode, "GRID_NOT_READY")
  const context = {
    settings: {
      minRangePrice: "10",
      maxRangePrice: "20",
    },
  }
  assert.equal(isPriceWithinGridRange({ context,
    currentPrice: "10" }), true)
  assert.equal(isPriceWithinGridRange({ context,
    currentPrice: "21" }), false)
})
