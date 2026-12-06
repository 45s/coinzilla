import assert from "node:assert/strict"
import test from "node:test"
import { scenario } from "./scenario.js"

test("RS-RUNTIME-GRAPH-002 remains visible for review but blocked from HSR execution until its business proof is complete", () => {
  assert.equal(
    scenario.status,
    "PARTIAL",
    "The cross-strategy graph must retain its honest partial-coverage status.",
  )
  assert.equal(
    scenario.executionStatus,
    "BLOCKED",
    "HSR must not advertise a partially proven cross-strategy lifecycle as executable.",
  )
  assert.equal(
    scenario.executable,
    false,
    "The incomplete graph must be excluded from automated HSR execution.",
  )
  assert.ok(
    scenario.readinessReasons.some((reason) => reason.includes("#2088")),
    "The blocked readiness reason must point to the task that completes this graph proof.",
  )
  assert.ok(
    scenario.graph.nodes.length > 0 && scenario.graph.transitions.length > 0,
    "DSR must retain the canonical graph so its steps and paths remain reviewable.",
  )
  assert.ok(
    scenario.subcases.length > 0 && scenario.subcases.every((subcase) => subcase.status === "PARTIAL"),
    "Every unproven concurrent-order path must remain explicitly marked partial.",
  )
})
