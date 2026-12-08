import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  createHarvesterStrategyShutdownParticipants,
  getConservativeShutdownBlockers,
} from "./shutdown-lifecycle.js"

nodeTest("projects every unsafe user-data condition into an explicit Conservative shutdown blocker", () => {
  assert.deepEqual(getConservativeShutdownBlockers({
    accountingFailed: true,
    requiresReconciliation: true,
    streamUnsafe: true,
    pendingRecovery: true,
    safetyHaltRequired: true,
    retryableRecoveryFailure: true,
  }), [
    "ACCOUNTING_FAILED",
    "USER_DATA_RECONCILIATION_REQUIRED",
    "USER_DATA_STREAM_UNSAFE",
    "USER_DATA_RECOVERY_PENDING",
    "SAFETY_HALT_REQUIRED",
    "RETRYABLE_RECOVERY_FAILURE_PENDING",
  ])
})

nodeTest("does not add strategy shutdown participants when trading is disabled", () => {
  const existing = {
    stop: async () => ({ ok: true }),
  }
  const participants = createHarvesterStrategyShutdownParticipants({
    startup: {
      tradingEnabled: false,
      strategyShutdownParticipants: [existing],
    },
    resources: {
      tradingEngine: {},
      userDataState: {},
    },
    userDataEvents: {
      drainUserDataEvents: async () => ({ ok: true }),
    },
  })
  assert.deepEqual(participants, [existing], "Read-only startup must not create trading strategy shutdown participants.")
})
