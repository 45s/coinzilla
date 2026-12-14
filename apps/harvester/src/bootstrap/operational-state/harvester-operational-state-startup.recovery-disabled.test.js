import assert from "node:assert/strict"
import test from "node:test"
import { selectOperationalStateFactsWhenRecoveryDisabled } from "./harvester-operational-state-startup.js"

function createHistoricalConservativeSellFacts() {
  const sellOrders = [
    {
      clientOrderId: "cg-sell-1",
      sequence: "3",
      fillId: "cg-fill-1",
    },
    {
      clientOrderId: "cg-sell-2",
      sequence: "6",
      fillId: "cg-fill-2",
    },
  ]

  return sellOrders.flatMap(({ clientOrderId, sequence, fillId }) => [
    {
      factType: "ORDER_SUBMISSION_INTENT",
      factId: `${clientOrderId}-intent`,
      runtimeSessionId: "previous-session",
      sequence,
      data: {
        clientOrderId,
        strategyId: "CG_coinGrabber",
        side: "SELL",
      },
    },
    {
      factType: "ORDER_SUBMISSION_OUTCOME",
      factId: `${clientOrderId}-outcome`,
      runtimeSessionId: "previous-session",
      sequence: String(Number(sequence) + 1),
      data: {
        clientOrderId,
        strategyId: "CG_coinGrabber",
        outcome: "ACKNOWLEDGED",
        status: "FILLED",
      },
    },
    {
      factType: "EXECUTION_FILL_APPLIED",
      factId: fillId,
      runtimeSessionId: "previous-session",
      sequence: String(Number(sequence) + 2),
      data: {
        clientOrderId,
        fillId,
        symbol: "ZROUSDT",
      },
    },
  ])
}

function createHistoricalRecoveryCycleFacts() {
  return [
    {
      factType: "RECOVERY_CYCLE_COMPLETED",
      factId: "completed-cycle",
      runtimeSessionId: "previous-session",
      sequence: "9",
      data: {
        sellOrderClientId: "cg-sell-1",
        appliedFillIds: ["cg-fill-1"],
      },
    },
    {
      factType: "RECOVERY_CYCLE_NOT_COMPLETED",
      factId: "malformed-cycle",
      runtimeSessionId: "previous-session",
      sequence: "10",
      data: {
        sellOrderClientId: "cg-sell-2",
        outcome: "MALFORMED_LEGACY_OUTCOME",
      },
    },
  ]
}

function createIndependentSafetyAndLprFacts() {
  return [
    {
      factType: "ORDER_SUBMISSION_INTENT",
      factId: "lpr-intent",
      runtimeSessionId: "previous-session",
      sequence: "11",
      data: {
        clientOrderId: "lpr-sell",
        strategyId: "legacy-position-reducer",
        side: "SELL",
      },
    },
    {
      factType: "EXECUTION_FILL_APPLIED",
      factId: "lpr-fill",
      runtimeSessionId: "previous-session",
      sequence: "12",
      data: {
        clientOrderId: "lpr-sell",
        fillId: "lpr-fill-id",
      },
    },
    {
      factType: "SAFETY_BLOCKER_RAISED",
      factId: "account-safety",
      runtimeSessionId: "previous-session",
      sequence: "13",
      data: {
        blockerId: "account-integrity",
        scope: "ACCOUNT",
        reason: "ACCOUNTING_INTEGRITY_FAILURE",
      },
    },
  ]
}

test("excludes multiple historical Conservative SELLs while preserving LPR and account safety facts", () => {
  const records = [
    {
      factType: "PROCESS_STARTED",
      factId: "process-started",
      runtimeSessionId: "previous-session",
      sequence: "1",
      data: {},
    },
    ...createHistoricalConservativeSellFacts(),
    ...createHistoricalRecoveryCycleFacts(),
    ...createIndependentSafetyAndLprFacts(),
    {
      factType: "PROCESS_STOPPED",
      factId: "process-stopped",
      runtimeSessionId: "previous-session",
      sequence: "14",
      data: {},
    },
  ]

  const selectedRecords = selectOperationalStateFactsWhenRecoveryDisabled(records)

  assert.deepEqual(
    selectedRecords.map((record) => record.factId),
    [
      "process-started",
      "lpr-intent",
      "lpr-fill",
      "account-safety",
      "process-stopped",
    ],
    "Recovery-off startup must exclude both fully filled historical Conservative SELLs and malformed recovery outcomes while retaining LPR and account safety state.",
  )
  assert.equal(
    records.length,
    14,
    "Selecting startup facts must not delete or mutate the append-only source history.",
  )
})
