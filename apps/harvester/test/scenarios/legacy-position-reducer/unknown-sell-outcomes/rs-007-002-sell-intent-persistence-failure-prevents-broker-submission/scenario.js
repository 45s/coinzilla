import { makeUnknownSellOutcomeScenario } from "../../scenarios/unknown-sell-outcomes-factory.js"

export const scenario = makeUnknownSellOutcomeScenario({
  id: "RS-007-002",
  name: "failed durable SELL intent persistence prevents broker submission and latches STOP",
  testFile: "apps/harvester/test/scenarios/legacy-position-reducer/unknown-sell-outcomes/rs-007-002-sell-intent-persistence-failure-prevents-broker-submission/execution.test.js",
  testTitle: "RS-007-002 executes its SELL submission failure contract through HSR",
  expected: {
    "submissionIntentPersistenceFailed": true,
    "submissionIntentFailureClass": "PERSISTENCE",
    "submissionIntentRetrySafe": true,
    "submissionIntentAppendAttemptCount": 1,
    "submissionIntentRetryCount": 0,
    "submissionFailureReasonHasHumanReadablePrefix": true,
    "submissionFailureReasonIncludesFailureDetail": true,
    "submissionFailureReasonValid": true,
    "submissionRejected": true,
    "submittedOrderCount": 0,
    "stopFactAppended": true,
    "reservationRetained": false,
    "brokerSubmissionCallCount": 0,
    "buyAdmissionBlocked": true,
    "sellAdmissionBlocked": false
  },
  mustNot: ["call the broker before the SELL intent is durably recorded","create a SELL reservation without a durable intent"],
})
