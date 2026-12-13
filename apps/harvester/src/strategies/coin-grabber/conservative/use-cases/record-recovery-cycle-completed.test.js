import assert from "node:assert/strict"
import test from "node:test"
import { createRecoveryCycleRecorderFixture } from "../../../../../test/support/recovery-cycle-recorder-fixture.js"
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

test("persists canonical eligible completion evidence before the cycle reset", async () => {
  const fixture = createRecoveryCycleRecorderFixture()
  const result = await recordRecoveryCycleCompleted(fixture)
  assert.equal(result.ok, true, "A fully reconciled profitable recovery cycle must be durably recorded.")
  assert.equal(fixture.appendedFacts.length, 1, "The completion boundary must append exactly one durable fact.")
  assert.equal(fixture.appendedFacts[0].factType, "RECOVERY_CYCLE_COMPLETED")
  assert.deepEqual(
    fixture.appendedFacts[0].data.inventoryDisposition,
    {
      disposition: "EXCHANGE_DUST",
      remainingQuantity: "0",
    },
    "The canonical inventory disposition must be included in the immutable completion identity.",
  )
})

test("does not authorize a cycle reset when the append does not confirm durability", async () => {
  const fixture = createRecoveryCycleRecorderFixture()
  fixture.operationalStateStore.append = async () => ({
    ok: true,
    data: {
      durable: false,
    },
  })
  const result = await recordRecoveryCycleCompleted(fixture)
  assert.equal(result.ok, false, "A non-durable completion append must not authorize a reset.")
  assert.match(
    result.errors?.[0]?.message ?? "",
    /did not confirm durable commitment/,
    "The caller must receive an explicit durability failure.",
  )
})
