import { defineScenario } from "../../../shared/define-scenario.js"
import { RUNTIME_FIXTURE, RUNTIME_SCENARIO_READINESS_REASONS } from "../../scenarios/runtime-factory.js"

export const scenario = defineScenario({
    id: "RS-RUNTIME-SELL-OUTCOME-AND-STOP-PERSISTENCE-FAILURE-001",
    family: "RS-RUNTIME",
    name: "Production Legacy Position Reducer keeps account admission blocked when SELL outcome and STOP persistence both fail",
    priority: "P0",
    authority: ["apps/harvester/docs/domain/recovery-seller-domain-specification.md"],
    layer: "APPLICATION",
    configFields: [],
    covers: {
      rules: [
        "RS_UNKNOWN_OUTCOME_NO_RETRY",
        "RS_ACCOUNT_BASE_RESERVATION",
        "RS_SELL_ONE_LIFECYCLE_PER_CYCLE",
        "RS_STOP_BLOCKS_NEW_BUY_SPENDING",
      ],
      decisions: [
        "RS_ORDER_LIFECYCLE",
        "RS_STOP_GATE",
      ],
      states: [
        "SELL_SUBMITTED",
        "UNRESOLVED",
      ],
      transitions: [
        "RS_SELL_SUBMITTED_TO_UNRESOLVED",
      ],
      invariants: [
        "RS_ONE_SELL_PER_CYCLE",
        "RS_RESERVATION_CONSERVATION",
        "RS_STOP_INVESTMENT_ONLY",
        "RS_STABLE_OWNERSHIP",
      ],
    },
    given: {
      fixture: RUNTIME_FIXTURE.name,
      input: RUNTIME_FIXTURE.input,
    },
    when: [{
      type: "execute-production-runtime-scenario",
      scenarioId: "RS-RUNTIME-SELL-OUTCOME-AND-STOP-PERSISTENCE-FAILURE-001",
    }],
    then: {
      submissionOutcomePersistenceFailed: true,
      submissionRejected: true,
      submittedOrderCount: 0,
      stopFactAppended: false,
      reservationRetained: true,
      brokerSubmissionCallCount: 1,
      buyAdmissionBlocked: true,
      sellAdmissionBlocked: true
    },
    mustNot: [
      "submit a real exchange order",
      "persist to a real account or durable operational store",
    ],
    subcases: [],
    implementation: ["apps/harvester/test/scenarios/legacy-position-reducer/runtime-scenario.js"],
    test: {
      file: "apps/harvester/test/scenarios/legacy-position-reducer/runner-adapter.scenario.test.js",
      title: "RS DSR adapter executes the canonical runtime definition through the shared executor contract",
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
