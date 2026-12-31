import { defineScenario } from "../../../shared/define-scenario.js"
import {
  RUNTIME_FIXTURE,
  RUNTIME_SCENARIO_READINESS_REASONS,
} from "../../scenarios/runtime-factory.js"

export const scenario = defineScenario({
  id: "RS-007-001",
  family: "RS-007",
  name: "an unknown SELL submission preserves its original identity and reservation and cannot be blindly retried",
  priority: "P0",
  authority: [
    "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md",
    "issue-1780: RS-007 unknown outcomes and no blind retry",
  ],
  layer: "APPLICATION",
  configFields: [
    "RS_PAIR.investment",
    "RS_PAIR.sellQuantity",
    "RS_PAIR.legacyPosition.invested",
    "RS_PAIR.legacyPosition.quantity",
  ],
  covers: {
    rules: [
      "RS_UNKNOWN_OUTCOME_NO_RETRY",
      "RS_STOP_BLOCKS_NEW_BUY_SPENDING",
      "RS_ACCOUNT_BASE_RESERVATION",
      "RS_SELL_ONE_LIFECYCLE_PER_CYCLE",
    ],
    decisions: ["RS_ORDER_LIFECYCLE", "RS_STOP_GATE", "RS_SELL_ELIGIBILITY"],
    states: ["ACCUMULATING", "SELL_SUBMITTED", "UNRESOLVED"],
    transitions: [
      "RS_ACCUMULATING_TO_SELL_SUBMITTED",
      "RS_SELL_SUBMITTED_TO_UNRESOLVED",
    ],
    invariants: [
      "RS_STABLE_OWNERSHIP",
      "RS_ONE_SELL_PER_CYCLE",
      "RS_RESERVATION_CONSERVATION",
      "RS_STOP_INVESTMENT_ONLY",
    ],
  },
  given: {
    fixture: "validated deterministic LPR runtime configuration with a run-local broker and operational-state store",
    input: RUNTIME_FIXTURE.input,
  },
  when: [{
    type: "execute-production-runtime-scenario",
    scenarioId: "RS-007-001",
  }],
  then: {
    submissionOutcomeUnknown: true,
    submissionFailureReasonHasHumanReadablePrefix: true,
    submissionFailureReasonIncludesUnknownOutcome: true,
    submissionRejected: true,
    submittedOrderCount: 0,
    stopFactAppended: true,
    reservationRetained: true,
    brokerSubmissionCallCount: 1,
    buyAdmissionBlocked: true,
    sellAdmissionBlocked: false,
    retryAttemptBlocked: true,
    followUpBrokerSubmissionCallCount: 1,
    originalReservationIdentityPreserved: true,
  },
  mustNot: [
    "classify a transport timeout as an authoritative exchange rejection",
    "discard the original client order identity or SELL reservation",
    "submit a second SELL while the first outcome remains unknown",
    "create a new BUY or additional quote investment while STOP is latched",
    "clear STOP or release the reservation without authoritative reconciliation",
    "place a real exchange order or persist to a real account",
  ],
  subcases: [{
    id: "RS-007-001-A",
    description: "one ambiguous SELL broker call remains UNKNOWN, preserves the original reservation identity, and a repeated evaluation performs no second broker submission",
    status: "TEST-MAPPED",
    test: {
      file: "apps/harvester/test/scenarios/legacy-position-reducer/unknown-sell-outcomes/rs-007-001-unknown-sell-submission-preserves-identity-and-blocks-blind-retry/execution.test.js",
      title: "RS-007-001 executes unknown SELL outcome and no-blind-retry behavior through HSR",
    },
    evidence: null,
  }],
  implementation: [
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-order-submitter.js",
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-stop-workflow.js",
    "apps/harvester/src/strategies/legacy-position-reducer/domain/cycle-state.js",
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/unknown-sell-outcomes/rs-007-001-unknown-sell-submission-preserves-identity-and-blocks-blind-retry/execution.test.js",
    title: "RS-007-001 executes unknown SELL outcome and no-blind-retry behavior through HSR",
  },
  status: "TEST-MAPPED",
  evidence: null,
  executionStatus: "EXECUTABLE",
  executable: true,
  readinessReasons: RUNTIME_SCENARIO_READINESS_REASONS,
  inputSchema: RUNTIME_FIXTURE.inputSchema,
  input: RUNTIME_FIXTURE.input,
  execution: { executorId: "legacy-position-reducer.production-runtime" },
})
