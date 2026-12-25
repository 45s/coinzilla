import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-RUNTIME-SELL-SUBMISSION-001 executes its canonical production Legacy Position Reducer runtime behavior through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })

  assert.equal(
    result.output?.passed,
    true,
    `The real production runtime must satisfy the canonical scenario outcome: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.equal(result.output.output.priceBoundsCallCount, 1)
  assert.deepEqual(
    result.output.expected,
    scenario.then,
    "HSR must retain the canonical runtime Then oracle.",
  )
  const diagnostics = result.output.trace.find(({ step }) =>
    step === "lpr-decision-diagnostics")?.output ?? []
  const sellPriceBounds = diagnostics.find((entry) =>
    entry.message === "LPR_ORDER_TRACE reservation.dynamic_price_bounds.result" &&
    entry.side === "SELL")
  assert.ok(
    diagnostics.filter((entry) => typeof entry.reason === "string")
      .every((entry) => entry.reason.startsWith("REASON: ")),
    "Every emitted LPR runtime decision diagnostic must include its human-readable REASON.",
  )
  assert.equal(sellPriceBounds?.resolvedPrice, "2.041")
  assert.equal(sellPriceBounds?.profitabilityFloor, "2.039")
  assert.equal(sellPriceBounds?.bounds?.minPrice, "2.041")
  assert.equal(sellPriceBounds?.bounds?.maxPrice, "2.050")
  assert.ok(
    result.output.assertions.length > 0 && result.output.assertions.every(({ passed }) => passed),
    "Every independent production runtime assertion must pass.",
  )
})
