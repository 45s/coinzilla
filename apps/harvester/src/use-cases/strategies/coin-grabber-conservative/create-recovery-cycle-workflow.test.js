import assert from "node:assert/strict"
import test from "node:test"
import { createRecoveryCycleWorkflow } from "./create-recovery-cycle-workflow.js"

test("exposes account-serialized Conservative recovery-cycle completion", () => {
  const workflow = createRecoveryCycleWorkflow({
    state: {
      portfolio: {},
      recoveryLedgers: new Map(),
    },
    enqueueTransition: (transition) => Promise.resolve().then(transition),
    logger: {},
  })

  assert.equal(typeof workflow.completeRecoveryCycle, "function")
})
