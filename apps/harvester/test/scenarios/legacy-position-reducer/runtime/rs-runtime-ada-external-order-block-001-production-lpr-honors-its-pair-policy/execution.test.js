import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"
import {
  assertLprDiagnosticConfiguration,
  assertLprBuyPolicyInput,
} from "../../shared/assert-lpr-policy-diagnostics.js"

test("RS-RUNTIME-ADA-EXTERNAL-ORDER-BLOCK-001 executes the canonical production LPR no-action decision through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })

  assert.equal(
    result.output?.passed,
    true,
    `The production runtime must preserve the LPR external-order safety decision: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.deepEqual(
    result.output.expected,
    scenario.then,
    "HSR must retain the canonical no-action decision oracle.",
  )
  assert.ok(
    result.output.assertions.length > 0 && result.output.assertions.every(({ passed }) => passed),
    "Every independent production runtime assertion must pass.",
  )

  const diagnostics = result.output.trace.find((step) => step.id === "diagnostics-1")?.outputs ?? []
  assert.ok(diagnostics.length > 0,
    "The production no-action scenario must expose the LPR decision diagnostics.")
  assertLprDiagnosticConfiguration({
    records: diagnostics,
  })
  assert.ok(diagnostics.some((record) =>
    record.message === "LPR_ORDER_TRACE transition.input"),
  "The blocked production runtime must log complete transition inputs before validation.")
  assert.ok(diagnostics.some((record) =>
    record.message === "LPR_ORDER_TRACE snapshot.input"),
  "The blocked production runtime must log its raw snapshot before validation.")
  assertLprBuyPolicyInput({
    records: diagnostics,
    expectedReconciliationComplete: false,
    expectedOutcome: "WAIT",
    expectedReasonCode: "RECONCILIATION_INCOMPLETE",
    expectedBranch: "RECONCILIATION_GATE",
  })
})
