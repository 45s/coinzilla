import { defineScenario } from "../../../shared/define-scenario.js"
import { RUNTIME_FIXTURE, RUNTIME_SCENARIO_READINESS_REASONS } from "../../scenarios/runtime-factory.js"

export const scenario = defineScenario({
    id: "RS-RUNTIME-SELL-TERMINAL-RECONCILIATION-PERSISTENCE-FAILURE-001",
    family: "LPR-RUNTIME",
    name: "Production Legacy Position Reducer fails closed when terminal reconciliation persistence fails after a FILLED SELL",
    priority: "P0",
    authority: ["apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md"],
    layer: "APPLICATION",
    configFields: [],
    covers: {
      rules: [
        "LPR_CANONICAL_FILL_EXACT_ONCE",
        "LPR_RECONCILIATION_CONTINUES",
        "LPR_UNKNOWN_OUTCOME_NO_RETRY",
        "LPR_ACCOUNT_BASE_RESERVATION",
        "LPR_SELL_ONE_LIFECYCLE_PER_CYCLE",
      ],
      decisions: [
        "LPR_ORDER_LIFECYCLE",
        "LPR_TERMINAL_RECONCILIATION",
        "LPR_STOP_GATE",
      ],
      states: [
        "SELL_SUBMITTED",
        "RECONCILIATION_REQUIRED",
        "UNRESOLVED",
      ],
      transitions: [
        "LPR_SELL_SUBMITTED_TO_RECONCILIATION_REQUIRED",
        "LPR_RECONCILIATION_REQUIRED_TO_UNRESOLVED",
      ],
      invariants: [
        "LPR_EXACT_ONCE",
        "LPR_CONFLICT_REJECTION",
        "LPR_RESERVATION_CONSERVATION",
        "LPR_RECONCILIATION_CONTINUES",
        "LPR_CYCLE_CLOSURE_GUARD",
      ],
    },
    given: {
      fixture: RUNTIME_FIXTURE.name,
      input: RUNTIME_FIXTURE.input,
    },
    when: [{
      type: "execute-production-runtime-scenario",
      scenarioId: "RS-RUNTIME-SELL-TERMINAL-RECONCILIATION-PERSISTENCE-FAILURE-001",
    }],
    then: {
      decisionOutcome: "SUBMIT",
      actionSide: "SELL",
      actionQuantity: "55",
      submittedOrderCount: 1,
      reservationMatchesSubmittedOrder: true,
      terminalOrderStatus: "FILLED",
      terminalReconciliationFailed: true,
      terminalReconciled: false,
      eventWorkflowFailedClosed: true,
      stopFactAppended: true,
      marketPaused: true,
      buyAdmissionBlocked: true,
      sellAdmissionBlocked: false,
      reservationRetained: true,
      stagedSellFillCount: 1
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
