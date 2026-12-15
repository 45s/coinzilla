import { defineScenario } from "../../../shared/define-scenario.js"
import { RUNTIME_FIXTURE, RUNTIME_SELL_SUBMISSION_INPUT, RUNTIME_SCENARIO_READINESS_REASONS } from "../../scenarios/runtime-factory.js"

export const scenario = defineScenario({
    id: "RS-RUNTIME-SELL-DISPATCH-001",
    family: "RS-RUNTIME",
    name: "Production Legacy Position Reducer runtime evaluator submits one authorized recovery SELL",
    priority: "P0",
    authority: ["apps/harvester/docs/domain/recovery-seller-domain-specification.md"],
    layer: "APPLICATION",
    configFields: [],
    covers: {
      rules: [
        "RS_SELL_ONE_LIFECYCLE_PER_CYCLE",
        "RS_SELL_PROFITABLE_LIMIT_RESTS_BELOW_MARKET",
        "RS_PROFIT_RECOVERY_MINIMUM",
        "RS_PROFIT_LEGACY_NON_NEGATIVE",
        "RS_PROFIT_COMBINED_MINIMUM",
        "RS_STRATEGY_OWNERSHIP_ISOLATION",
      ],
      decisions: [
        "RS_SELL_ELIGIBILITY",
        "RS_SELL_PLAN",
      ],
      states: [
        "ACCUMULATING",
        "SELL_SUBMITTED",
      ],
      transitions: [
        "RS_ACCUMULATING_TO_SELL_SUBMITTED",
      ],
      invariants: [
        "RS_STABLE_OWNERSHIP",
        "RS_ONE_SELL_PER_CYCLE",
        "RS_RESERVATION_CONSERVATION",
      ],
    },
    given: {
      fixture: RUNTIME_FIXTURE.name,
      input: RUNTIME_SELL_SUBMISSION_INPUT,
    },
    when: [{
      type: "execute-production-runtime-scenario",
      scenarioId: "RS-RUNTIME-SELL-DISPATCH-001",
    }],
    then: {
      decisionOutcome: "SUBMIT",
      actionSide: "SELL",
      actionQuantity: "55",
      submittedOrderCount: 1,
      reservationMatchesSubmittedOrder: true,
    },
    mustNot: [
      "submit a real exchange order",
      "persist to a real account or durable operational store",
    ],
    subcases: [],
    implementation: ["apps/harvester/test/scenarios/legacy-position-reducer/runtime-scenario.js"],
    test: {
      file: "apps/harvester/test/scenarios/legacy-position-reducer/runner-adapter.scenario.test.js",
      title: "internal RS runtime fixture exercises the production SELL dispatch with a deterministic simulation broker",
    },
    status: "PARTIAL",
    evidence: null,
    executionStatus: "EXECUTABLE",
    executable: true,
    readinessReasons: RUNTIME_SCENARIO_READINESS_REASONS,
    inputSchema: RUNTIME_FIXTURE.inputSchema,
    input: RUNTIME_SELL_SUBMISSION_INPUT,
    execution: { executorId: "recovery-seller.production-runtime" },
  })
