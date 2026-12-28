import assert from "node:assert/strict"
import test from "node:test"
import {
  persistCancellationIntent,
  persistCancellationOutcome,
  persistCancellationClassification,
} from "./create-owned-buy-cancellation-durable-outcomes.js"

const order = Object.freeze({
  market: Object.freeze({ symbol: "ADAUSDT" }),
  side: "BUY",
  clientOrderId: "owned-buy-1",
  brokerOrderId: "broker-buy-1",
})

test("fails closed with a typed error when required cancellation intent storage is unavailable", async () => {
  const result = await persistCancellationIntent({
    order,
    reason: "SHUTDOWN",
  })
  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_OPERATIONAL_STATE_INTENT_NOT_DURABLE")
  assert.match(result.explanation, /broker cancellation was not attempted/)
})

test("preserves the original cause when durable cancellation intent persistence throws", async () => {
  const cause = new Error("Operational State append failed")
  const result = await persistCancellationIntent({
    callback: async () => { throw cause },
    order,
    reason: "SHUTDOWN",
  })
  assert.equal(result.ok, false)
  assert.equal(result.errors[0].cause, cause)
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_OPERATIONAL_STATE_INTENT_PERSISTENCE_FAILED")
})

test("skips Operational State writes only when the composition explicitly disables that store", async () => {
  const intent = await persistCancellationIntent({
    required: false,
    order,
    reason: "SHUTDOWN",
  })
  const outcome = await persistCancellationOutcome({
    required: false,
    order,
    reason: "SHUTDOWN",
    outcome: "CANCELED",
  })
  assert.equal(intent, undefined)
  assert.equal(outcome, undefined)
})

test("retains broker cancellation outcome uncertainty when a required outcome write is missing", async () => {
  const result = await persistCancellationOutcome({
    order,
    reason: "SHUTDOWN",
    outcome: "OUTCOME_UNKNOWN",
  })
  assert.equal(result.ok, false)
  assert.equal(result.cancellationOutcome, "OUTCOME_UNKNOWN")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_OPERATIONAL_STATE_OUTCOME_NOT_DURABLE")
})

test("classifies broker cancellation without Operational State only when explicitly disabled", async () => {
  const brokerResult = {
    ok: true,
    data: { status: "CANCELED" },
  }
  const result = await persistCancellationClassification({
    required: false,
    order,
    reason: "SHUTDOWN",
    cancelResult: brokerResult,
  })
  assert.equal(result, brokerResult)
})
