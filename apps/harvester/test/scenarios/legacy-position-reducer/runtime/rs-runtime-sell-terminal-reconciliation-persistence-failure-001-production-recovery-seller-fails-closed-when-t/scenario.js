import { defineScenario } from "../../../shared/define-scenario.js"
import { RUNTIME_FIXTURE, RUNTIME_SCENARIO_READINESS_REASONS } from "../../scenarios/runtime-factory.js"

export const scenario = defineScenario({
    id: "RS-RUNTIME-SELL-TERMINAL-RECONCILIATION-PERSISTENCE-FAILURE-001",
    family: "RS-RUNTIME",
    name: "Production Legacy Position Reducer fails closed when terminal reconciliation persistence fails after a FILLED SELL",
    priority: "P0",
    authority: ["apps/harvester/docs/domain/recovery-seller-domain-specification.md"],
    layer: "APPLICATION",
    configFields: [],
    covers: {
      rules: [
        "RS_CANONICAL_FILL_EXACT_ONCE",
        "RS_RECONCILIATION_CONTINUES",
        "RS_UNKNOWN_OUTCOME_NO_RETRY",
        "RS_ACCOUNT_BASE_RESERVATION",
        "RS_SELL_ONE_LIFECYCLE_PER_CYCLE",
      ],
      decisions: [
        "RS_ORDER_LIFECYCLE",
        "RS_TERMINAL_RECONCILIATION",
        "RS_STOP_GATE",
      ],
      states: [
        "SELL_SUBMITTED",
        "RECONCILIATION_REQUIRED",
        "UNRESOLVED",
      ],
      transitions: [
        "RS_SELL_SUBMITTED_TO_RECONCILIATION_REQUIRED",
        "RS_RECONCILIATION_REQUIRED_TO_UNRESOLVED",
      ],
      invariants: [
        "RS_EXACT_ONCE",
        "RS_CONFLICT_REJECTION",
        "RS_RESERVATION_CONSERVATION",
        "RS_RECONCILIATION_CONTINUES",
        "RS_CYCLE_CLOSURE_GUARD",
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
