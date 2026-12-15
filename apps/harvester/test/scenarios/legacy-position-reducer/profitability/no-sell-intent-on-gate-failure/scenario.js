import { defineScenario } from "../../../shared/define-scenario.js"
import {
  BASE_SELL_DECISION_INPUT,
  SELL_DECISION_CASES_SCHEMA,
  createExpectedSellDecisionStopResult,
} from "../sell-decision-fixtures.js"

const input = Object.freeze({
  cases: Object.freeze([
    Object.freeze({
      ...BASE_SELL_DECISION_INPUT,
      cycleState: Object.freeze({
        ...BASE_SELL_DECISION_INPUT.cycleState,
        status: "SELL_SUBMITTED",
        sellOrderIdentity: Object.freeze({
          clientOrderId: "existing-sell-001",
          brokerOrderId: "broker-existing-001",
        }),
      }),
    }),
    Object.freeze({
      ...BASE_SELL_DECISION_INPUT,
      planInput: Object.freeze({
        ...BASE_SELL_DECISION_INPUT.planInput,
        recoveryCostBasis: "0",
      }),
    }),
    Object.freeze({
      ...BASE_SELL_DECISION_INPUT,
      marketMetadata: Object.freeze({
        ...BASE_SELL_DECISION_INPUT.marketMetadata,
        tradingRules: Object.freeze({
          market: BASE_SELL_DECISION_INPUT.marketMetadata.tradingRules.market,
          constraints: Object.freeze([
            Object.freeze({
              type: "PRICE_INCREMENT",
              status: "SUPPORTED",
              value: Object.freeze({
                amount: "0.01",
              }),
            }),
            Object.freeze({
              type: "QUANTITY_INCREMENT",
              status: "SUPPORTED",
              value: Object.freeze({
                amount: "0.01",
              }),
            }),
            Object.freeze({
              type: "MIN_QUANTITY",
              status: "SUPPORTED",
              value: Object.freeze({
                amount: "0.01",
              }),
            }),
          ]),
        }),
      }),
    }),
  ]),
})

export const scenario = defineScenario({
  id: "RS-004-019",
  inputSchema: SELL_DECISION_CASES_SCHEMA,
  input,
  execution: {
    executorId: "recovery-seller.sell-decision",
  },
  executable: true,
  executionStatus: "EXECUTABLE",
  readinessReasons: Object.freeze([]),
  family: "RS-004",
  name: "cycle, profitability and exchange-readiness failures produce STOP without a SELL intent",
  priority: "P0",
  authority: [
    "apps/harvester/docs/domain/legacy-position-reducer-domain-specification.md",
    "issue-1780: D.19",
  ],
  layer: "DOMAIN",
  configFields: [
    "RS_PAIR.minProfit",
    "RS_PAIR.makerPercent",
    "RS_PAIR.takerPercent",
    "RS_PAIR.sellFeeAsset",
  ],
  covers: {
    rules: [
      "RS_SELL_REQUIRED_TRADING_RULES_METADATA_REQUIRED",
      "RS_SELL_SUPPORTED_EXCHANGE_FILTERS_MUST_PASS",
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
      "RS_MIXED_ALLOCATION_CONSERVATION",
      "RS_NO_CROSS_SUBSIDY",
      "RS_STABLE_OWNERSHIP",
    ],
  },
  given: {
    sellDecisionInput: input,
  },
  when: [{
    type: "evaluate-production-sell-decision",
    inputKey: "sellDecisionInput",
    saveAs: "sellDecision",
  }],
  then: Object.freeze({
    cases: Object.freeze([
    createExpectedSellDecisionStopResult("Legacy Position Reducer cannot submit a second SELL or trade from a non-accumulating cycle"),
    createExpectedSellDecisionStopResult("Legacy Position Reducer SELL planning failed: recoveryCostBasis must be greater than zero"),
    createExpectedSellDecisionStopResult("Legacy Position Reducer exchange-filter validation failed: Required Legacy Position Reducer exchange filter is unavailable: MIN_NOTIONAL"),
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
      id: "RS-004-019-A",
      description: "cycle, profitability and exchange-readiness failures produce STOP without a SELL intent",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/no-sell-intent-on-gate-failure/execution.test.js",
        title: "RS-004-019: cycle, profitability and exchange-readiness failures produce STOP without a SELL intent",
      },
      evidence: null,
    },
    {
      id: "RS-004-019-B",
      description: "cycle, profitability and exchange-readiness failures produce STOP without a SELL intent",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/no-sell-intent-on-gate-failure/execution.test.js",
        title: "RS-004-019: cycle, profitability and exchange-readiness failures produce STOP without a SELL intent",
      },
      evidence: null,
    },
    {
      id: "RS-004-019-C",
      description: "cycle, profitability and exchange-readiness failures produce STOP without a SELL intent",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/no-sell-intent-on-gate-failure/execution.test.js",
        title: "RS-004-019: cycle, profitability and exchange-readiness failures produce STOP without a SELL intent",
      },
      evidence: null,
    }
  ],
  implementation: [
    "apps/harvester/src/strategies/legacy-position-reducer/domain/evaluate-sell-decision.js",
    "apps/harvester/src/strategies/legacy-position-reducer/domain/calculate-sell-plan.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/no-sell-intent-on-gate-failure/execution.test.js",
    title: "RS-004-019: cycle, profitability and exchange-readiness failures produce STOP without a SELL intent",
  },
  status: "TEST-MAPPED",
  evidence: null,
})
