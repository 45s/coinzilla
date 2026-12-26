import { makeUnknownSellOutcomeScenario } from "../../scenarios/unknown-sell-outcomes-factory.js"

export const scenario = makeUnknownSellOutcomeScenario({
  id: "RS-007-003",
  name: "failed durable SELL outcome persistence preserves the externally submitted order as unresolved",
  testFile: "apps/harvester/test/scenarios/legacy-position-reducer/unknown-sell-outcomes/rs-007-003-sell-outcome-persistence-failure-retains-unknown-reservation/execution.test.js",
  testTitle: "RS-007-003 executes its SELL submission failure contract through HSR",
  expected: {
    "submissionOutcomePersistenceFailed": true,
    "submissionRejected": true,
    "submittedOrderCount": 0,
    "stopFactAppended": true,
    "reservationRetained": true,
    "brokerSubmissionCallCount": 1,
    "buyAdmissionBlocked": true,
    "sellAdmissionBlocked": false
  },
  mustNot: ["treat an externally submitted order with failed outcome persistence as rejected","release the SELL reservation when the outcome fact cannot be durably recorded"],
})
