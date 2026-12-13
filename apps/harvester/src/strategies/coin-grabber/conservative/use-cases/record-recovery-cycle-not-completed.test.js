import assert from "node:assert/strict"
import test from "node:test"
import { RecoveryLedger } from "../domain/recovery-ledger.js"
import { createRecoveryCycleRecorderFixture } from "../../../../../test/support/recovery-cycle-recorder-fixture.js"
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

test("persists a profit-target continuation without resetting the active recovery cycle", async () => {
  const fixture = createRecoveryCycleRecorderFixture({
    eligible: false,
    pause: false,
    reason: "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY",
    netSellProceeds: "10.5",
    minProfit: "1",
    keepQuantity: "0.1",
  })
  const result = await recordRecoveryCycleNotCompleted(fixture)
  assert.equal(result.ok, true, "A valid below-target evaluation must be durably recorded as continuation.")
  assert.equal(fixture.appendedFacts.length, 1, "The non-completion boundary must append exactly one durable fact.")
  assert.equal(fixture.appendedFacts[0].data.outcome, "CONTINUE_SELL_THROUGH")
  assert.equal(fixture.appendedFacts[0].data.reason, "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY")
})

test("persists a blocked non-completion when the strategy must pause", async () => {
  const fixture = createRecoveryCycleRecorderFixture({
    eligible: false,
    pause: true,
    reason: "STRATEGY_SAFETY_PAUSE",
    netSellProceeds: "10.5",
    minProfit: "1",
    keepQuantity: "0.1",
  })
  const result = await recordRecoveryCycleNotCompleted(fixture)
  assert.equal(result.ok, true, "A paused non-completion must be durably recorded as blocked.")
  assert.equal(fixture.appendedFacts[0].data.outcome, "BLOCKED")
})

test("rejects a continuation reason when the completion evaluation requests a pause", async () => {
  const fixture = createRecoveryCycleRecorderFixture({
    eligible: false,
    pause: true,
    reason: "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY",
    netSellProceeds: "10.5",
    minProfit: "1",
    keepQuantity: "0.1",
  })
  const result = await recordRecoveryCycleNotCompleted(fixture)
  assert.equal(result.ok, false, "A continuation reason cannot be recorded as a blocked pause.")
  assert.match(
    result.errors?.[0]?.message ?? "",
    /cannot be recorded as BLOCKED/,
    "The inconsistent outcome must fail closed before a durable append.",
  )
})

test("does not accept non-durable non-completion evidence", async () => {
  const fixture = createRecoveryCycleRecorderFixture({
    eligible: false,
    pause: true,
    reason: "STRATEGY_SAFETY_PAUSE",
    netSellProceeds: "10.5",
    minProfit: "1",
    keepQuantity: "0.1",
  })
  fixture.operationalStateStore.append = async () => ({
    ok: true,
    data: {
      durable: false,
    },
  })
  const result = await recordRecoveryCycleNotCompleted(fixture)
  assert.equal(result.ok, false, "A non-durable evaluation must not be treated as persisted evidence.")
  assert.match(
    result.errors?.[0]?.message ?? "",
    /did not confirm durable commitment/,
    "The missing durability acknowledgement must be explicit.",
  )
})


test("persists a residual-inventory sell-through outcome after the profit floor is met", async () => {
  const fixture = createRecoveryCycleRecorderFixture({
    eligible: false,
    pause: false,
    reason: "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH",
    netSellProceeds: "11",
    minProfit: "0.01",
    keepQuantity: "0.1",
  })
  const result = await recordRecoveryCycleNotCompleted(fixture)
  assert.equal(result.ok, true, "Residual inventory must continue selling through after the minimum profit is met.")
  assert.equal(fixture.appendedFacts[0].data.outcome, "CONTINUE_SELL_THROUGH")
})

test("rejects inconsistent residual inventory and profit-target continuation evidence", async () => {
  const invalidCases = [
    {
      reason: "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH",
      netSellProceeds: "10.5",
      minProfit: "1",
      keepQuantity: "0.1",
    },
    {
      reason: "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY",
      netSellProceeds: "11",
      minProfit: "1",
      keepQuantity: "0.1",
    },
    {
      reason: "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY",
      netSellProceeds: "10.5",
      minProfit: "1",
      keepQuantity: "1",
    },
  ]
  for (const options of invalidCases) {
    const fixture = createRecoveryCycleRecorderFixture({
      eligible: false,
      pause: false,
      ...options,
    })
    const result = await recordRecoveryCycleNotCompleted(fixture)
    assert.equal(result.ok, false, "A continuation reason must match both the profit floor and residual inventory invariant.")
  }
})

test("rejects missing append, invalid completion shape and empty applied-fill identity", async () => {
  assert.equal((await recordRecoveryCycleNotCompleted({})).ok, false)
  const invalidCompletion = createRecoveryCycleRecorderFixture({
    eligible: true,
  })
  assert.equal((await recordRecoveryCycleNotCompleted(invalidCompletion)).ok, false)
  const noFills = createRecoveryCycleRecorderFixture({
    eligible: false,
    pause: true,
    reason: "STRATEGY_SAFETY_PAUSE",
  })
  noFills.recoveryLedger = new RecoveryLedger({
    market: noFills.market,
    buyCost: "10",
    netSellProceeds: "10.5",
    appliedFillIds: [],
    appliedFillFingerprints: [],
  })
  noFills.completion.realizedNetProfit = noFills.recoveryLedger.realizedNetProfit
  const result = await recordRecoveryCycleNotCompleted(noFills)
  assert.equal(
    result.ok,
    false,
    "A non-completion fact without an applied execution fill must be rejected.",
  )
  assert.match(
    result.errors?.[0]?.message ?? "",
    /at least one applied execution fill/,
    "The rejection must identify the missing canonical execution-fill evidence.",
  )
})
