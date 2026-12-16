import { makeUnknownSellReconciliationScenario } from "../../../scenarios/unknown-sell-reconciliation-factory.js"

export const scenario = makeUnknownSellReconciliationScenario({
  id: "RS-007-007",
  name: "authoritative PARTIALLY_FILLED lookup restores the same SELL identity without releasing its reservation",
  testFile: "apps/harvester/test/scenarios/legacy-position-reducer/unknown-sell-reconciliation/rs-007-007-partial-lookup-preserves-original-sell-identity/execution.test.js",
  testTitle: "RS-007-007 executes its identity-scoped UNKNOWN SELL reconciliation contract through HSR",
  input: {
  "lookupOutcome": "PARTIALLY_FILLED",
  "resolvedStatus": "PARTIALLY_FILLED",
  "symbol": "ADAUSDT",
  "marketId": "ada-market",
  "clientOrderId": "lpr-sell-1",
  "positionId": "position-1",
  "cycleId": "cycle-1"
},
  expected: {
  "ok": true,
  "activeSellCount": 1,
  "activeSellClientOrderId": "lpr-sell-1",
  "activeSellStatus": "PARTIALLY_FILLED",
  "deferred": false,
  "deferredSymbolRecorded": false,
  "pauseCount": 0,
  "pauseReason": null,
  "failureStage": null,
  "failureRetryable": null,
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
