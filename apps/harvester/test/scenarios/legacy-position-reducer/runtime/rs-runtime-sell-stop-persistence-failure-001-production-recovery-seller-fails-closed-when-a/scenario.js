import { defineScenario } from "../../../shared/define-scenario.js"
import { RUNTIME_FIXTURE, RUNTIME_SCENARIO_READINESS_REASONS } from "../../scenarios/runtime-factory.js"

export const scenario = defineScenario({
    id: "RS-RUNTIME-SELL-STOP-PERSISTENCE-FAILURE-001",
    family: "RS-RUNTIME",
    name: "Production Legacy Position Reducer fails closed when account STOP persistence fails after a FILLED SELL",
    priority: "P0",
    authority: ["apps/harvester/docs/domain/recovery-seller-domain-specification.md"],
    layer: "APPLICATION",
    configFields: [],
    covers: {
      rules: [
        "RS_CANONICAL_FILL_EXACT_ONCE",
        "RS_RECONCILIATION_CONTINUES",
        "RS_STOP_BLOCKS_NEW_BUY_SPENDING",
        "RS_SELL_ONE_LIFECYCLE_PER_CYCLE",
        "RS_ACCOUNT_BASE_RESERVATION",
      ],
      decisions: [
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
        "RS_RESERVATION_CONSERVATION",
        "RS_STOP_INVESTMENT_ONLY",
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
      scenarioId: "RS-RUNTIME-SELL-STOP-PERSISTENCE-FAILURE-001",
    }],
    then: {
      decisionOutcome: "SUBMIT",
      actionSide: "SELL",
      actionQuantity: "55",
      submittedOrderCount: 1,
      reservationMatchesSubmittedOrder: true,
      terminalOrderStatus: "FILLED",
      terminalCycleStatus: "UNRESOLVED",
      terminalReconciled: true,
      profitabilityEligible: false,
      reservationReleased: true,
      stopFactAppended: false,
      eventWorkflowFailedClosed: true,
      marketPaused: true,
      buyAdmissionBlocked: true,
      sellAdmissionBlocked: true,
      stopPersistenceFailed: true,
      postFailureBuyAdmissionBlocked: true,
      postFailureSellAdmissionBlocked: true,
      postFailureSubmittedOrderCount: 0,
      postFailureActionSubmitted: false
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
