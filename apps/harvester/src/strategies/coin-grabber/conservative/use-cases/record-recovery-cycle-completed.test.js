import assert from "node:assert/strict"
import test from "node:test"
import { recordRecoveryCycleCompleted } from "./record-recovery-cycle-completed.js"

test("requires a durable operational-state append port before recording completion", async () => {
  const result = await recordRecoveryCycleCompleted({})
  assert.equal(result.ok, false)
  assert.match(result.errors?.[0]?.message ?? "", /Operational State Store append capability/)
})
