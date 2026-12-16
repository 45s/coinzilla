import { makeUnknownSellReconciliationScenario } from "../../../scenarios/unknown-sell-reconciliation-factory.js"

export const scenario = makeUnknownSellReconciliationScenario({
  id: "RS-007-013",
  name: "canonical lookup with a different client order identity cannot replace the UNKNOWN SELL",
  testFile: "apps/harvester/test/scenarios/legacy-position-reducer/unknown-sell-reconciliation/rs-007-013-mismatched-client-identity-fails-closed/execution.test.js",
  testTitle: "RS-007-013 executes its identity-scoped UNKNOWN SELL reconciliation contract through HSR",
  input: {
  "lookupOutcome": "WRONG_ID",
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
  "reconciliationCallCount": 1,
  "reconciliationRequest": {
    "symbol": "ADAUSDT",
    "marketId": "ada-market",
    "strategyId": "legacy-position-reducer",
    "positionId": "position-1",
    "cycleId": "cycle-1",
    "reconcileOnly": true
  }
},
})
