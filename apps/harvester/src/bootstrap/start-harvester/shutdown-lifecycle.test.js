import assert from "node:assert/strict"
import nodeTest from "node:test"
import { StrategyId } from "../../shared/domain/strategy-ids.js"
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

nodeTest("registers the LPR shutdown participant for configured LPR markets", () => {
  const tradingEngine = {
    getLegacyPositionReducerShutdownSymbols: () => ["ADAUSDT"],
    auditLegacyPositionReducerShutdownSellCoverage: async () => ({
      ok: true,
      data: {
        covered: true,
        symbols: [{
          symbol: "ADAUSDT",
          covered: true,
        }],
      },
    }),
  }
  const participants = createHarvesterStrategyShutdownParticipants({
    startup: {
      tradingEnabled: true,
      logger: {},
      strategyShutdownParticipants: [],
    },
    resources: {
      tradingEngine,
      userDataState: {},
    },
    userDataEvents: {
      drainUserDataEvents: async () => ({ ok: true }),
    },
  })

  assert.equal(
    participants.some((participant) => participant.strategyId === StrategyId.LEGACY_POSITION_REDUCER),
    true,
    "Configured LPR markets must have a strategy-specific shutdown coverage participant.",
  )
  assert.equal(
    participants.some((participant) => participant.strategyId === StrategyId.COIN_GRABBER),
    true,
    "The Conservative participant remains registered independently.",
  )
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
