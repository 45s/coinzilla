import { makeUnknownSellReconciliationScenario } from "../../../scenarios/unknown-sell-reconciliation-factory.js"

export const scenario = makeUnknownSellReconciliationScenario({
  id: "RS-007-008",
  name: "authoritative FILLED lookup releases the active SELL slot only after terminal reconciliation is committed",
  testFile: "apps/harvester/test/scenarios/legacy-position-reducer/unknown-sell-reconciliation/rs-007-008-filled-terminal-lookup-releases-active-slot-after-commit/execution.test.js",
  testTitle: "RS-007-008 executes its identity-scoped UNKNOWN SELL reconciliation contract through HSR",
  input: {
  "lookupOutcome": "TERMINAL",
  "resolvedStatus": "FILLED",
  "terminalReconciled": true,
  "symbol": "ADAUSDT",
  "marketId": "ada-market",
  "clientOrderId": "lpr-sell-1",
  "positionId": "position-1",
  "cycleId": "cycle-1"
},
  expected: {
  "ok": true,
  "activeSellCount": 0,
  "activeSellClientOrderId": null,
  "activeSellStatus": null,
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
