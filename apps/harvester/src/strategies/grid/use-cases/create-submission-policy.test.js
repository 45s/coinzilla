import test from "node:test"
import assert from "node:assert/strict"
import { createGridSubmissionPolicy } from "./create-submission-policy.js"

test("Grid submission policy blocks new orders while Harvester is stopping", () => {
  const policy = createGridSubmissionPolicy()
  const result = policy.getShutdownSubmissionBlocker({
    dependencies: { isStopping: () => true },
    order: { side: "BUY" },
    symbol: "BTCUSDT",
  })
  assert.equal(result.allowed, false)
  assert.equal(result.reason, "SHUTDOWN_IN_PROGRESS")
})

test("Grid submission policy does not block orders before shutdown", () => {
  const policy = createGridSubmissionPolicy()
  assert.equal(policy.getShutdownSubmissionBlocker({
    dependencies: { isStopping: () => false },
    order: { side: "BUY" },
    symbol: "BTCUSDT",
  }), null)
})


test("Grid submission policy is never a recovery SELL policy and defaults to non-stopping", () => {
  const policy = createGridSubmissionPolicy()
  assert.equal(policy.isRecoverySell(), false)
  assert.equal(policy.getShutdownSubmissionBlocker({
    order: { side: "SELL" },
    symbol: "BTCUSDT",
  }), null)
})
