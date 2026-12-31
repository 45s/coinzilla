import { defineScenario } from "../../../shared/define-scenario.js"
import { RUNTIME_FIXTURE, RUNTIME_SCENARIO_READINESS_REASONS } from "../../scenarios/runtime-factory.js"

export const scenario = defineScenario({
    id: "RS-RUNTIME-STOP-BLOCK-BUY-ALLOW-SELL-001",
    family: "LPR-RUNTIME",
    name: "Production Legacy Position Reducer STOP blocks new BUY spending while allowing an eligible first SELL",
    priority: "P0",
    authority: ["apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md"],
    layer: "APPLICATION",
    configFields: [],
    covers: {
      rules: [
        "LPR_STOP_BLOCKS_NEW_BUY_SPENDING",
        "LPR_RECONCILIATION_CONTINUES",
        "LPR_SELL_ONE_LIFECYCLE_PER_CYCLE",
      ],
      decisions: [
        "LPR_STOP_GATE",
        "LPR_SELL_ELIGIBILITY",
      ],
      states: [
        "ACCUMULATING",
        "SELL_SUBMITTED",
      ],
      transitions: [
        "LPR_ACCUMULATING_TO_SELL_SUBMITTED",
      ],
      invariants: [
        "LPR_STOP_INVESTMENT_ONLY",
        "LPR_ONE_SELL_PER_CYCLE",
        "LPR_RECONCILIATION_CONTINUES",
      ],
    },
    given: {
      fixture: RUNTIME_FIXTURE.name,
      input: RUNTIME_FIXTURE.input,
    },
    when: [{
      type: "execute-production-runtime-scenario",
      scenarioId: "RS-RUNTIME-STOP-BLOCK-BUY-ALLOW-SELL-001",
    }],
    then: {
      decisionOutcome: "SUBMIT",
      actionSide: "SELL",
      actionQuantity: "55",
      submittedOrderCount: 1,
      reservationMatchesSubmittedOrder: true,
      stopAdmissionChecks: {
        sellActionSide: "SELL",
        stopStateStatus: "STOPPED",
        buyAdmissionBlocked: true,
        sellAdmissionBlocked: false
      }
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
