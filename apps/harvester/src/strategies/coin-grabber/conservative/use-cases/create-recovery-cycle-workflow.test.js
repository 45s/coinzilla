import assert from "node:assert/strict"
import test from "node:test"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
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

test("rejects incomplete account recovery-cycle dependencies", () => {
  assert.throws(
    () => createRecoveryCycleWorkflow({ state: null }),
    /account state/,
  )
  assert.throws(
    () => createRecoveryCycleWorkflow({
      state: {
        portfolio: new Portfolio(),
        recoveryLedgers: new Map(),
      },
      enqueueTransition: null,
    }),
    /account transition queue/,
  )
})

test("fails closed when a recovery ledger is unavailable", async () => {
  const workflow = createRecoveryCycleWorkflow({
    state: {
      portfolio: new Portfolio(),
      recoveryLedgers: new Map(),
    },
    enqueueTransition: (transition) => Promise.resolve().then(transition),
    logger: {},
  })

  const result = await workflow.completeRecoveryCycle({ marketId: "ADAUSDT" })

  assert.equal(result.ok, false)
})
