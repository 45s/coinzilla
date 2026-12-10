import assert from "node:assert/strict"
import test from "node:test"

import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-002-021 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR", async () => {
  assert.equal(
    scenario.executable,
    true,
    "This migrated BUY accounting scenario must retain its existing executable DSR contract.",
  )
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })

  assert.equal(
    result.output?.passed,
    true,
    `Production BUY policy/accounting must satisfy the canonical business contract: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.deepEqual(
    result.output.expected,
    scenario.then,
    "HSR must retain the canonical BUY accounting Then oracle.",
  )
  assert.ok(
    result.output.assertions.length > 0 && result.output.assertions.every(({ passed }) => passed),
    "Every independent production BUY accounting assertion must pass.",
  )
})
