import { makeSharedAccountReservationScenario } from "../../scenarios/shared-account-reservation-factory.js"

export const scenario = makeSharedAccountReservationScenario({
  id: "RS-008-023",
  subcaseId: "RS-008-023-A",
  matrixRowId: "RS-008-018-F",
  name: "the production Conservative engine rejects a CG SELL when an RS-owned SELL reservation exhausts shared free base",
  testFile: "apps/harvester/test/scenarios/legacy-position-reducer/shared-account-quote-reservation/rs-008-023-cg-sell-is-blocked-by-rs-base-reservation/execution.test.js",
  testTitle: "RS-008-023 executes its shared CG/LPR account reservation contract through HSR",
  input: {
  "marketSymbol": "DOGEUSDT"
},
  whenType: "evaluate-cg-sell-with-rs-base-reservation",
  expected: {
  "ok": false,
  "sharedBaseCommitmentRejected": true,
  "submittedCgOrders": 0,
  "registeredOrderCount": 1,
  "rsReservationStatus": "OPEN",
  "rsReservationOwner": "legacy-position-reducer"
},
  implementation: [
  "apps/harvester/src/shared/bootstrap/create-harvester-trading-engine.js",
  "apps/harvester/src/domain/orders/allocate-order-commitments.js"
],
})
