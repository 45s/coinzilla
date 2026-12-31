import { defineScenario } from "../../../shared/define-scenario.js"
import { RUNTIME_FIXTURE, RUNTIME_CUSTOM_CONFIG_INPUT, RUNTIME_SCENARIO_READINESS_REASONS } from "../../scenarios/runtime-factory.js"

export const scenario = defineScenario({
    id: "RS-RUNTIME-SELL-CUSTOM-CONFIG-001",
    family: "LPR-RUNTIME",
    name: "Production Legacy Position Reducer resolves a caller-supplied market, quantity configuration and exchange filters",
    priority: "P0",
    authority: ["apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md"],
    layer: "APPLICATION",
    configFields: [],
    covers: {
      rules: [
        "LPR_SELL_VERIFIED_UNRESERVED_QUANTITY",
        "LPR_PROFIT_RECOVERY_MINIMUM",
        "LPR_PROFIT_LEGACY_NON_NEGATIVE",
        "LPR_PROFIT_COMBINED_MINIMUM",
        "LPR_NO_CROSS_SUBSIDY",
        "LPR_CUSTODY_CONSERVATION",
      ],
      decisions: [
        "LPR_SELL_ELIGIBILITY",
        "LPR_SELL_PLAN",
        "LPR_ACCOUNT_ALLOCATION",
      ],
      states: [
        "ACCUMULATING",
        "SELL_SUBMITTED",
      ],
      transitions: [
        "LPR_ACCUMULATING_TO_SELL_SUBMITTED",
      ],
      invariants: [
        "LPR_CUSTODY_CONSERVATION",
        "LPR_QUANTITY_CONSERVATION",
        "LPR_FINANCIAL_CONSERVATION",
        "LPR_NO_CROSS_SUBSIDY",
        "LPR_STABLE_OWNERSHIP",
        "LPR_ONE_SELL_PER_CYCLE",
      ],
    },
    given: {
      fixture: RUNTIME_FIXTURE.name,
      input: RUNTIME_CUSTOM_CONFIG_INPUT,
    },
    when: [{
      type: "execute-production-runtime-scenario",
      scenarioId: "RS-RUNTIME-SELL-CUSTOM-CONFIG-001",
    }],
    then: {
      decisionOutcome: "SUBMIT",
      actionSide: "SELL",
      actionQuantity: "46",
      submittedOrderCount: 1,
      reservationMatchesSubmittedOrder: true
    },
    mustNot: [
      "reuse the default ZROUSDT market or its exchange filters",
      "derive the SELL quantity from default configuration instead of the caller-supplied quantities",
      "submit a real exchange order",
      "persist to a real account or durable operational store",
    ],
    subcases: [],
    implementation: ["apps/harvester/test/scenarios/legacy-position-reducer/runtime-scenario.js"],
    test: {
      file: "apps/harvester/test/scenarios/legacy-position-reducer/runner-adapter.scenario.test.js",
      title: "production RS runtime resolves caller-supplied symbol, configuration and market rules",
    },
    status: "PARTIAL",
    evidence: null,
    executionStatus: "EXECUTABLE",
    executable: true,
    readinessReasons: RUNTIME_SCENARIO_READINESS_REASONS,
    inputSchema: RUNTIME_FIXTURE.inputSchema,
    input: RUNTIME_CUSTOM_CONFIG_INPUT,
    execution: { executorId: "recovery-seller.production-runtime" },
  })
