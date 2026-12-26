import { makeSharedAccountReservationScenario } from "../../scenarios/shared-account-reservation-factory.js"

export const scenario = makeSharedAccountReservationScenario({
  id: "RS-008-020",
  subcaseId: "RS-008-020-A",
  matrixRowId: "RS-008-018-D",
  name: "aggregate CG and LPR SELL commitments prevent overselling shared base inventory",
  testFile: "apps/harvester/test/scenarios/legacy-position-reducer/shared-account-quote-reservation/rs-008-020-aggregate-sell-commitments-prevent-oversell/execution.test.js",
  testTitle: "RS-008-020 executes its shared CG/LPR account reservation contract through HSR",
  input: {
  "baseFreeBalance": "10",
  "activeBaseQuantity": "10",
  "portfolioBaseBalance": "10",
  "cgBaseCommitment": "4",
  "lprBaseCommitment": "5",
  "sellQuantity": "2"
},
  whenType: "allocate-shared-sell-commitments",
  expected: {
  "ok": false,
  "oversellRejected": true
},
  implementation: [
  "apps/harvester/src/domain/orders/allocate-order-commitments.js"
],
})
