import { defineScenario } from "../../../shared/define-scenario.js"
import { RUNTIME_FIXTURE, RUNTIME_SCENARIO_READINESS_REASONS } from "../../scenarios/runtime-factory.js"

export const scenario = defineScenario({
    id: "RS-RUNTIME-SELL-BROKER-EXCEPTION-001",
    family: "LPR-RUNTIME",
    name: "Production Legacy Position Reducer preserves an unresolved SELL after broker placement throws",
    priority: "P0",
    authority: ["apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md"],
    layer: "APPLICATION",
    configFields: [],
    covers: {
      rules: [
        "LPR_UNKNOWN_OUTCOME_NO_RETRY",
        "LPR_STOP_BLOCKS_NEW_BUY_SPENDING",
        "LPR_ACCOUNT_BASE_RESERVATION",
        "LPR_SELL_ONE_LIFECYCLE_PER_CYCLE",
        "LPR_STRATEGY_OWNERSHIP_ISOLATION",
      ],
      decisions: [
        "LPR_ORDER_LIFECYCLE",
        "LPR_STOP_GATE",
        "LPR_SELL_ELIGIBILITY",
      ],
      states: [
        "ACCUMULATING",
        "SELL_SUBMITTED",
        "UNRESOLVED",
      ],
      transitions: [
        "LPR_ACCUMULATING_TO_SELL_SUBMITTED",
        "LPR_SELL_SUBMITTED_TO_UNRESOLVED",
      ],
      invariants: [
        "LPR_STABLE_OWNERSHIP",
        "LPR_ONE_SELL_PER_CYCLE",
        "LPR_RESERVATION_CONSERVATION",
        "LPR_STOP_INVESTMENT_ONLY",
      ],
    },
    given: {
      fixture: RUNTIME_FIXTURE.name,
      input: RUNTIME_FIXTURE.input,
    },
    when: [{
      type: "execute-production-runtime-scenario",
      scenarioId: "RS-RUNTIME-SELL-BROKER-EXCEPTION-001",
    }],
    then: {
      submissionOutcomeUnknown: true,
      submissionRejected: true,
      submittedOrderCount: 0,
      stopFactAppended: true,
      reservationRetained: true,
      brokerSubmissionCallCount: 1,
      buyAdmissionBlocked: true,
      sellAdmissionBlocked: false
    },
    mustNot: [
      "submit a real exchange order",
      "persist to a real account or durable operational store",
    ],
    subcases: [],
    implementation: ["apps/harvester/test/scenarios/legacy-position-reducer/runtime-scenario.js"],
    test: {
      file: "apps/harvester/test/scenarios/legacy-position-reducer/runner-adapter.scenario.test.js",
      title: "LPR DSR adapter executes the canonical runtime definition through the shared executor contract",
    },
    status: "PARTIAL",
    evidence: null,
    executionStatus: "EXECUTABLE",
    executable: true,
    readinessReasons: RUNTIME_SCENARIO_READINESS_REASONS,
    inputSchema: RUNTIME_FIXTURE.inputSchema,
    input: RUNTIME_FIXTURE.input,
    execution: { executorId: "recovery-seller.production-runtime" },
  })
