import assert from "node:assert/strict"
import test from "node:test"
import { recordRecoveryCycleNotCompleted } from "./record-recovery-cycle-not-completed.js"

test("rejects incomplete recovery-cycle evidence before writing a durable non-completion fact", async () => {
  let appendCalls = 0
  const result = await recordRecoveryCycleNotCompleted({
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
  assert.equal(appendCalls, 0, "Incomplete non-completion evidence must fail before a durable write.")
})
