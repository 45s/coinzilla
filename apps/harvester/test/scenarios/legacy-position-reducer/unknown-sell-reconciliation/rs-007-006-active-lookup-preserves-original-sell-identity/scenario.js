import { makeUnknownSellReconciliationScenario } from "../../../scenarios/unknown-sell-reconciliation-factory.js"

export const scenario = makeUnknownSellReconciliationScenario({
  id: "RS-007-006",
  name: "authoritative OPEN lookup restores the same UNKNOWN SELL identity and reservation",
  testFile: "apps/harvester/test/scenarios/legacy-position-reducer/unknown-sell-reconciliation/rs-007-006-active-lookup-preserves-original-sell-identity/execution.test.js",
  testTitle: "RS-007-006 executes its identity-scoped UNKNOWN SELL reconciliation contract through HSR",
  input: {
  "lookupOutcome": "ACTIVE",
  "resolvedStatus": "OPEN",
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
  "activeSellStatus": "OPEN",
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
