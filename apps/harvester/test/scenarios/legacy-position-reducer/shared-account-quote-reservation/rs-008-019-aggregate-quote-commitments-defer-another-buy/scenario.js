import { makeSharedAccountReservationScenario } from "../../scenarios/shared-account-reservation-factory.js"

export const scenario = makeSharedAccountReservationScenario({
  id: "RS-008-019",
  subcaseId: "RS-008-019-A",
  matrixRowId: "RS-008-018-C",
  name: "aggregate CG and LPR quote commitments defer a further BUY that would exceed shared account free quote",
  testFile: "apps/harvester/test/scenarios/legacy-position-reducer/shared-account-quote-reservation/rs-008-019-aggregate-quote-commitments-defer-another-buy/execution.test.js",
  testTitle: "RS-008-019 executes its shared CG/LPR account reservation contract through HSR",
  input: {
  "quoteFreeBalance": "100",
  "cgQuoteCommitment": "60",
  "lprQuoteCommitment": "50",
  "buyPrice": "10",
  "buyQuantity": "5",
  "investmentLimit": "1000"
},
  whenType: "allocate-shared-buy-commitments",
  expected: {
  "ok": true,
  "executableActionCount": 0,
  "deferredActionCount": 1,
  "deferredReason": "INSUFFICIENT_QUOTE_BALANCE"
},
  implementation: [
  "apps/harvester/src/domain/orders/allocate-order-commitments.js"
],
})
