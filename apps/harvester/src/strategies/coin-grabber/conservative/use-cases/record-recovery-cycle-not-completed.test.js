import assert from "node:assert/strict"
import test from "node:test"
import { recordRecoveryCycleNotCompleted } from "./record-recovery-cycle-not-completed.js"

test("requires a durable operational-state append port before recording non-completion", async () => {
  const result = await recordRecoveryCycleNotCompleted({})
  assert.equal(result.ok, false)
  assert.match(result.errors?.[0]?.message ?? "", /Operational State Store append capability/)
})
