import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createShutdownRecoveryWorkflow } from "./create-shutdown-recovery-workflow.js"

function createShutdownRecoveryHarness({ stopping = true } = {}) {
  const calls = {
    transitions: 0,
  }
  const workflow = createShutdownRecoveryWorkflow({
    runTransition: async ({ task }) => {
      calls.transitions += 1
      return task()
    },
    isStopping: () => stopping,
    pairs: {
      ADAUSDT: {
        enabled: true,
      },
    },
    state: {
      shutdownRecoveryReplanSymbols: new Set(["ADAUSDT"]),
    },
  })
  return {
    calls,
    workflow,
  }
}

nodeTest("rejects Recovery SELL reconciliation before shutdown has entered the stopping state", async () => {
  const harness = createShutdownRecoveryHarness({
    stopping: false,
  })

  const result = await harness.workflow.reconcileRecoverySellsForShutdown({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false, "Shutdown recovery reconciliation must require the stopping state")
  assert.equal(
    result.errors[0].code,
    "SHUTDOWN_RECOVERY_REQUIRES_STOPPING_STATE",
    "The rejection must use the explicit stopping-state error code",
  )
  assert.equal(harness.calls.transitions, 1, "The reconciliation must execute inside the serialized transition boundary")
})

nodeTest("audits an explicitly empty market scope without inventing Recovery SELL findings", async () => {
  const harness = createShutdownRecoveryHarness()

  const result = await harness.workflow.auditShutdownRecoverySellCoverage({
    symbols: [],
  })

  assert.equal(result.ok, true, "An empty requested market scope must be a successful audit")
  assert.equal(result.data.covered, true, "No requested markets means there are no missing Recovery SELL obligations")
  assert.deepEqual(result.data.findings, [], "An empty market scope must not produce synthetic findings")
  assert.deepEqual(result.data.symbols, [], "The audit must preserve the exact requested market scope")
})

nodeTest("reconciles an empty market scope only while stopping", async () => {
  const harness = createShutdownRecoveryHarness()

  const result = await harness.workflow.reconcileRecoverySellsForShutdown({
    symbols: [],
  })

  assert.equal(result.ok, true, "An empty requested market scope must reconcile successfully while stopping")
  assert.deepEqual(result.data.reconciledSymbols, [], "No market must be reported as changed when none was requested")
})


