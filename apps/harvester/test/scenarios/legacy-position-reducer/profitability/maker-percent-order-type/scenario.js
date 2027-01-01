import { defineScenario } from "../../../shared/define-scenario.js"
import {
  BASE_SELL_DECISION_INPUT,
  SELL_DECISION_CASES_SCHEMA,
  EXPECTED_SUBMIT_DECISION,
  EXPECTED_ZERO_FEE_LIMIT_MAKER_ORDER_INTENT,
  EXPECTED_QUOTE_FEE_ORDER_INTENT,
  EXPECTED_QUOTE_FEE_MAKER_ROLE_ORDER_INTENT,
} from "../sell-decision-fixtures.js"

const sellDecisionInput = Object.freeze({
  cases: Object.freeze([
    Object.freeze({
      ...BASE_SELL_DECISION_INPUT,
      pairConfig: Object.freeze({
        ...BASE_SELL_DECISION_INPUT.pairConfig,
        fees: Object.freeze({
          makerRate: "0",
          takerRate: "0.002",
        }),
        sellFeeAsset: "QUOTE",
      }),
    }),
    Object.freeze({
      ...BASE_SELL_DECISION_INPUT,
      pairConfig: Object.freeze({
        ...BASE_SELL_DECISION_INPUT.pairConfig,
        fees: Object.freeze({
          makerRate: "0.001",
          takerRate: "0.002",
        }),
        sellFeeAsset: "QUOTE",
      }),
    }),
    Object.freeze({
      ...BASE_SELL_DECISION_INPUT,
      pairConfig: Object.freeze({
        ...BASE_SELL_DECISION_INPUT.pairConfig,
        fees: Object.freeze({
          makerRate: "0.002",
          takerRate: "0.001",
        }),
        sellFeeAsset: "QUOTE",
      }),
    }),
  ]),
})

export const scenario = defineScenario({
  id: "RS-004-016",
  inputSchema: SELL_DECISION_CASES_SCHEMA,
  input: Object.freeze({}),
  execution: {
    executorId: "recovery-seller.sell-decision",
  },
  executable: true,
  executionStatus: "EXECUTABLE",
  readinessReasons: Object.freeze([]),
  family: "RS-004",
  name: "zero versus nonzero makerRate selects LIMIT_MAKER versus LIMIT independently of fee role",
  priority: "P0",
  authority: [
    "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md",
    "issue-1780: D.17",
  ],
  layer: "DOMAIN",
  configFields: [
    "RS_PAIR.minProfit",
    "RS_PAIR.fees.makerRate",
    "RS_PAIR.fees.takerRate",
  ],
  covers: {
    rules: [
      "RS_SELL_REQUIRED_TRADING_RULES_METADATA_REQUIRED",
      "RS_SELL_SUPPORTED_EXCHANGE_FILTERS_MUST_PASS",
      "RS_MIXED_ALLOCATION_CONSERVATION",
      "RS_PROFIT_RECOVERY_MINIMUM",
      "RS_PROFIT_LEGACY_NON_NEGATIVE",
      "RS_PROFIT_COMBINED_MINIMUM",
      "RS_NO_CROSS_SUBSIDY",
    ],
    decisions: ["RS_SELL_PLAN", "RS_SELL_ELIGIBILITY", "RS_STOP_GATE"],
    states: [],
    transitions: [],
    invariants: [
      "RS_FINANCIAL_CONSERVATION",
      "RS_NO_CROSS_SUBSIDY",
      "RS_STABLE_OWNERSHIP",
    ],
  },
  given: {
    sellDecisionCases: sellDecisionInput.cases,
  },
  when: [{
    type: "evaluate-production-sell-decision",
  }],
  then: Object.freeze({
    cases: Object.freeze([
    Object.freeze({
      stopState: "CLEAR",
      decision: EXPECTED_SUBMIT_DECISION,
      orderIntent: EXPECTED_ZERO_FEE_LIMIT_MAKER_ORDER_INTENT,
    }),
    Object.freeze({
      stopState: "CLEAR",
      decision: EXPECTED_SUBMIT_DECISION,
      orderIntent: EXPECTED_QUOTE_FEE_ORDER_INTENT,
    }),
    Object.freeze({
      stopState: "CLEAR",
      decision: EXPECTED_SUBMIT_DECISION,
      orderIntent: EXPECTED_QUOTE_FEE_MAKER_ROLE_ORDER_INTENT,
    }),
    ]),
  }),
  mustNot: [
    "submit a SELL when fee policy, profitability, cycle or exchange filters are invalid",
    "replace independently calculated allocation proceeds with gross order value",
    "reduce or increase the order to hide a price or quantity filter violation",
    "derive expected plan values by calling the production SELL decision or plan function",
  ],
  subcases: [
    {
      id: "RS-004-016-A",
      description: "zero versus nonzero makerRate selects LIMIT_MAKER versus LIMIT independently of fee role",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/maker-percent-order-type/execution.test.js",
        title: "RS-004-016: zero versus nonzero makerRate selects LIMIT_MAKER versus LIMIT independently of fee role",
      },
      evidence: null,
    },
    {
      id: "RS-004-016-B",
      description: "zero versus nonzero makerRate selects LIMIT_MAKER versus LIMIT independently of fee role",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/maker-percent-order-type/execution.test.js",
        title: "RS-004-016: zero versus nonzero makerRate selects LIMIT_MAKER versus LIMIT independently of fee role",
      },
      evidence: null,
    },
    {
      id: "RS-004-016-C",
      description: "zero versus nonzero makerRate selects LIMIT_MAKER versus LIMIT independently of fee role",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/maker-percent-order-type/execution.test.js",
        title: "RS-004-016: zero versus nonzero makerRate selects LIMIT_MAKER versus LIMIT independently of fee role",
      },
      evidence: null,
    }
  ],
  implementation: [
    "apps/harvester/src/strategies/legacy-position-reducer/domain/evaluate-sell-decision.js",
    "apps/harvester/src/strategies/legacy-position-reducer/domain/calculate-sell-plan.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/maker-percent-order-type/execution.test.js",
    title: "RS-004-016: zero versus nonzero makerRate selects LIMIT_MAKER versus LIMIT independently of fee role",
  },
  status: "TEST-MAPPED",
  evidence: null,
})
