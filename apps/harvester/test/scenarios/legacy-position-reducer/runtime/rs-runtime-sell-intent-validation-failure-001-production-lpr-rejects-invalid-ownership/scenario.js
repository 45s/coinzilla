import { defineScenario } from "../../../shared/define-scenario.js"
import { RUNTIME_FIXTURE, RUNTIME_SCENARIO_READINESS_REASONS } from "../../scenarios/runtime-factory.js"

export const scenario = defineScenario({
  id: "RS-RUNTIME-SELL-INTENT-VALIDATION-FAILURE-001",
  family: "LPR-RUNTIME",
  name: "Production Legacy Position Reducer rejects invalid SELL ownership before persistence or broker placement",
  priority: "P0",
  authority: ["apps/harvester/docs/domain/legacy-position-reducer-domain-specification.md"],
  layer: "APPLICATION",
  configFields: [],
  covers: {
    rules: [
      "LPR_STABLE_OWNERSHIP",
      "LPR_STRATEGY_OWNERSHIP_ISOLATION",
      "LPR_STOP_BLOCKS_NEW_BUY_SPENDING",
    ],
    decisions: [
      "LPR_ORDER_LIFECYCLE",
      "LPR_STOP_GATE",
    ],
    states: [
      "UNRESOLVED",
    ],
    transitions: [
      "LPR_SELL_SUBMITTED_TO_UNRESOLVED",
    ],
    invariants: [
      "LPR_STABLE_OWNERSHIP",
      "LPR_STOP_INVESTMENT_ONLY",
    ],
  },
  given: {
    fixture: RUNTIME_FIXTURE.name,
    input: RUNTIME_FIXTURE.input,
  },
  when: [{
    type: "execute-production-runtime-scenario",
    scenarioId: "RS-RUNTIME-SELL-INTENT-VALIDATION-FAILURE-001",
  }],
  then: {
    submissionIntentValidationFailed: true,
    submissionIntentCallbackCount: 1,
    submissionIntentValidationFailureCount: 1,
    submissionIntentFailureClass: "VALIDATION",
    submissionIntentRetrySafe: false,
    submissionIntentAppendAttemptCount: 0,
    submissionIntentRetryCount: 0,
    submissionFailureReasonHasHumanReadablePrefix: true,
    submissionFailureReasonIncludesValidationDetail: true,
    submissionFailureReasonValid: true,
    submissionRejected: true,
    submittedOrderCount: 0,
    stopFactAppended: true,
    reservationRetained: false,
    brokerSubmissionCallCount: 0,
    buyAdmissionBlocked: true,
    sellAdmissionBlocked: false,
  },
  mustNot: [
    "submit a real exchange order",
    "persist to a real account or durable operational store",
  ],
  subcases: [],
  implementation: ["apps/harvester/test/scenarios/legacy-position-reducer/runtime-scenario.js"],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/runtime/rs-runtime-sell-intent-validation-failure-001-production-lpr-rejects-invalid-ownership/execution.test.js",
    title: "RS-RUNTIME-SELL-INTENT-VALIDATION-FAILURE-001 executes its canonical production LPR runtime behavior through HSR",
  },
  status: "PARTIAL",
  evidence: null,
  executionStatus: "EXECUTABLE",
  executable: true,
  readinessReasons: RUNTIME_SCENARIO_READINESS_REASONS,
  inputSchema: RUNTIME_FIXTURE.inputSchema,
  input: RUNTIME_FIXTURE.input,
  execution: { executorId: "legacy-position-reducer.production-runtime" },
})
