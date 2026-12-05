import assert from "node:assert/strict"
import test from "node:test"

import { executeWithHsr } from "../../../shared/hsr.js"
import { recoverySellerSharedQuoteReservationScenario as scenario } from "./scenario.js"

test("RS-008-018 executes shared CG/RS account quote reservation through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: "RS",
    scenario,
  })

  assert.equal(
    result.output?.passed,
    true,
    `The production Conservative engine must defer a CG BUY that exceeds shared free quote after RS reservation: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.deepEqual(
    result.output.expected,
    scenario.then,
    "The HSR result must retain the canonical shared-account quote Then oracle.",
  )
  assert.ok(
    result.output.assertions.length > 0 && result.output.assertions.every(({ passed }) => passed),
    "Every independent production quote-reservation assertion must pass.",
  )
})
