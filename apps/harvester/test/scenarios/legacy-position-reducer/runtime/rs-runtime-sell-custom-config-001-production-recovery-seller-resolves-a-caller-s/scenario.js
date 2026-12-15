import { defineScenario } from "../../../shared/define-scenario.js"
import { RUNTIME_FIXTURE, RUNTIME_CUSTOM_CONFIG_INPUT, RUNTIME_SCENARIO_READINESS_REASONS } from "../../scenarios/runtime-factory.js"

export const scenario = defineScenario({
    id: "RS-RUNTIME-SELL-CUSTOM-CONFIG-001",
    family: "RS-RUNTIME",
    name: "Production Legacy Position Reducer resolves a caller-supplied market, quantity configuration and exchange filters",
    priority: "P0",
    authority: ["apps/harvester/docs/domain/recovery-seller-domain-specification.md"],
    layer: "APPLICATION",
    configFields: [],
    covers: {
      rules: [
        "RS_SELL_VERIFIED_UNRESERVED_QUANTITY",
        "RS_PROFIT_RECOVERY_MINIMUM",
        "RS_PROFIT_LEGACY_NON_NEGATIVE",
        "RS_PROFIT_COMBINED_MINIMUM",
        "RS_NO_CROSS_SUBSIDY",
        "RS_CUSTODY_CONSERVATION",
      ],
      decisions: [
        "RS_SELL_ELIGIBILITY",
        "RS_SELL_PLAN",
        "RS_ACCOUNT_ALLOCATION",
      ],
      states: [
        "ACCUMULATING",
        "SELL_SUBMITTED",
      ],
      transitions: [
        "RS_ACCUMULATING_TO_SELL_SUBMITTED",
      ],
      invariants: [
        "RS_CUSTODY_CONSERVATION",
        "RS_QUANTITY_CONSERVATION",
        "RS_FINANCIAL_CONSERVATION",
        "RS_NO_CROSS_SUBSIDY",
        "RS_STABLE_OWNERSHIP",
        "RS_ONE_SELL_PER_CYCLE",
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
