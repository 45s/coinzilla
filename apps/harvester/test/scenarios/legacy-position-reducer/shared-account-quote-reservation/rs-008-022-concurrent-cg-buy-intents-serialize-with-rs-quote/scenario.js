import { makeSharedAccountReservationScenario } from "../../scenarios/shared-account-reservation-factory.js"

export const scenario = makeSharedAccountReservationScenario({
  id: "RS-008-022",
  subcaseId: "RS-008-022-A",
  matrixRowId: "RS-008-018-E",
  name: "concurrent CG BUY evaluations serialize against an existing RS quote reservation",
  testFile: "apps/harvester/test/scenarios/legacy-position-reducer/shared-account-quote-reservation/rs-008-022-concurrent-cg-buy-intents-serialize-with-rs-quote/execution.test.js",
  testTitle: "RS-008-022 executes its shared CG/LPR account reservation contract through HSR",
  input: {
  "quoteFreeBalance": "250",
  "marketSymbols": [
    "DOGEUSDT",
    "SOLUSDT"
  ]
},
  whenType: "evaluate-concurrent-cg-buys-with-rs-quote-commitment",
  expected: {
  "allEvaluationsSucceeded": true,
  "submittedCgBuyOrders": 1,
  "deferredMarketCount": 1,
  "registeredOrderCount": 2,
  "rsReservationCount": 1,
  "cgSubmittedCount": 1
},
  implementation: [
  "apps/harvester/src/shared/bootstrap/create-harvester-trading-engine.js",
  "apps/harvester/src/domain/orders/allocate-order-commitments.js"
],
})
