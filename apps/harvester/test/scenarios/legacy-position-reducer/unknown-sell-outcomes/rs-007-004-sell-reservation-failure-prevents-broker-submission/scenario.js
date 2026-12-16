import { makeUnknownSellOutcomeScenario } from "../../scenarios/unknown-sell-outcomes-factory.js"

export const scenario = makeUnknownSellOutcomeScenario({
  id: "RS-007-004",
  name: "failed sole-SELL reservation callback prevents broker submission and retains durable intent",
  testFile: "apps/harvester/test/scenarios/legacy-position-reducer/unknown-sell-outcomes/rs-007-004-sell-reservation-failure-prevents-broker-submission/execution.test.js",
  testTitle: "RS-007-004 executes its SELL submission failure contract through HSR",
  expected: {
    "submissionReservationFailure": true,
    "submissionRejected": true,
    "submittedOrderCount": 0,
    "stopFactAppended": true,
    "reservationRetained": false,
    "brokerSubmissionCallCount": 0,
    "buyAdmissionBlocked": true,
    "sellAdmissionBlocked": false
  },
  mustNot: ["call the broker when the sole-SELL reservation callback fails","register an active UNKNOWN order when broker I/O never occurred"],
})
