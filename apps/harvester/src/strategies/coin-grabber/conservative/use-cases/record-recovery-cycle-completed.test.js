import assert from "node:assert/strict"
import test from "node:test"
import { recordRecoveryCycleCompleted } from "./record-recovery-cycle-completed.js"

test("rejects incomplete recovery-cycle evidence before writing a durable completion fact", async () => {
  let appendCalls = 0
  const result = await recordRecoveryCycleCompleted({
    operationalStateStore: {
      append: async () => {
        appendCalls += 1
        return {
          ok: true,
          data: {
            durable: true,
          },
        }
      },
    },
  })
  assert.equal(result.ok, false)
  assert.equal(appendCalls, 0, "Incomplete completion evidence must fail before a durable write.")
})
