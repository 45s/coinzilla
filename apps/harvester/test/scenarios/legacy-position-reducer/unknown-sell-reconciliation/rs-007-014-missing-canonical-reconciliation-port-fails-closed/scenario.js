import { makeUnknownSellReconciliationScenario } from "../../../scenarios/unknown-sell-reconciliation-factory.js"

export const scenario = makeUnknownSellReconciliationScenario({
  id: "RS-007-014",
  name: "missing canonical reconciliation capability fails closed and pauses the affected market",
  testFile: "apps/harvester/test/scenarios/legacy-position-reducer/unknown-sell-reconciliation/rs-007-014-missing-canonical-reconciliation-port-fails-closed/execution.test.js",
  testTitle: "RS-007-014 executes its identity-scoped UNKNOWN SELL reconciliation contract through HSR",
  input: {
  "lookupOutcome": "UNAVAILABLE",
  "symbol": "ADAUSDT",
  "marketId": "ada-market",
  "clientOrderId": "lpr-sell-1",
  "positionId": "position-1",
  "cycleId": "cycle-1"
},
  expected: {
  "ok": false,
  "activeSellCount": 0,
  "activeSellClientOrderId": null,
  "activeSellStatus": null,
  "deferred": false,
  "deferredSymbolRecorded": false,
  "pauseCount": 1,
  "pauseReason": "RS_SELL_UNKNOWN_RECONCILIATION_FAILED",
  "failureStage": "RS_SELL_UNKNOWN_RECONCILIATION",
  "failureRetryable": false,
  "reconciliationCallCount": 0,
  "reconciliationRequest": null
},
})
