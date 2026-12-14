import assert from "node:assert/strict"
import test from "node:test"
import { excludeRecoveryCycleFactsWhenRecoveryDisabled } from "./harvester-operational-state-startup.js"

test("excludes prior Conservative order, fill and recovery history while preserving LPR and safety facts", () => {
  const records = [
    { factType: "PROCESS_STARTED", data: {} },
    {
      factType: "ORDER_SUBMISSION_INTENT",
      data: { clientOrderId: "cg-sell", strategyId: "CG_coinGrabber", side: "SELL" },
    },
    {
      factType: "ORDER_SUBMISSION_OUTCOME",
      data: { clientOrderId: "cg-sell", strategyId: "CG_coinGrabber", outcome: "ACKNOWLEDGED" },
    },
    {
      factType: "ORDER_CANCELLATION_INTENT",
      data: { clientOrderId: "cg-sell", strategyId: "CG_coinGrabber" },
    },
    {
      factType: "ORDER_CANCELLATION_OUTCOME",
      data: { clientOrderId: "cg-sell", strategyId: "CG_coinGrabber", outcome: "UNKNOWN" },
    },
    {
      factType: "EXECUTION_FILL_APPLIED",
      data: { clientOrderId: "cg-sell", strategyId: "CG_coinGrabber", fillId: "cg-fill" },
    },
    {
      factType: "RECOVERY_CYCLE_COMPLETED",
      data: { sellOrderClientId: "cg-sell", appliedFillIds: ["cg-fill"] },
    },
    {
      factType: "RECOVERY_CYCLE_NOT_COMPLETED",
      data: { sellOrderClientId: "cg-sell", outcome: "MALFORMED_LEGACY_OUTCOME" },
    },
    {
      factType: "ORDER_SUBMISSION_INTENT",
      data: { clientOrderId: "lpr-sell", strategyId: "legacy-position-reducer", side: "SELL" },
    },
    {
      factType: "EXECUTION_FILL_APPLIED",
      data: { clientOrderId: "lpr-sell", strategyId: "legacy-position-reducer", fillId: "lpr-fill" },
    },
    {
      factType: "LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED",
      data: { clientOrderId: "lpr-sell", strategyId: "legacy-position-reducer" },
    },
    {
      factType: "SAFETY_BLOCKER_RAISED",
      data: { blockerId: "lpr-stop", reason: "LEGACY_POSITION_REDUCER_STOP" },
    },
    {
      factType: "SAFETY_BLOCKER_RAISED",
      data: { blockerId: "account-integrity", reason: "ACCOUNTING_INTEGRITY_FAILURE" },
    },
    { factType: "PROCESS_STOPPED", data: {} },
  ]

  const projectedRecords = excludeRecoveryCycleFactsWhenRecoveryDisabled(records)

  assert.deepEqual(
    projectedRecords.map((record) => record.factType),
    [
      "PROCESS_STARTED",
      "ORDER_SUBMISSION_INTENT",
      "EXECUTION_FILL_APPLIED",
      "LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED",
      "SAFETY_BLOCKER_RAISED",
      "SAFETY_BLOCKER_RAISED",
      "PROCESS_STOPPED",
    ],
    "Recovery-off projection must omit Conservative order/fill/cycle history while retaining LPR accounting, STOP, account safety and process boundaries.",
  )
  assert.equal(
    projectedRecords[1].data.clientOrderId,
    "lpr-sell",
    "The retained order intent must belong to LPR rather than a prior Conservative order.",
  )
  assert.equal(
    projectedRecords[2].data.fillId,
    "lpr-fill",
    "The retained execution fill must preserve independent LPR accounting evidence.",
  )
  assert.deepEqual(
    records.map((record) => record.factType).slice(1, 8),
    [
      "ORDER_SUBMISSION_INTENT",
      "ORDER_SUBMISSION_OUTCOME",
      "ORDER_CANCELLATION_INTENT",
      "ORDER_CANCELLATION_OUTCOME",
      "EXECUTION_FILL_APPLIED",
      "RECOVERY_CYCLE_COMPLETED",
      "RECOVERY_CYCLE_NOT_COMPLETED",
    ],
    "Filtering must not mutate the verified append-only source history.",
  )
})
