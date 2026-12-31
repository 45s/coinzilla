import { defineScenario } from "../../../shared/define-scenario.js"
import {
  BASE_SELL_DECISION_INPUT,
  SELL_DECISION_CASES_SCHEMA,
  createExpectedSellDecisionStopResult,
} from "../sell-decision-fixtures.js"

const sellDecisionInput = Object.freeze({
  cases: Object.freeze([
    Object.freeze({
      ...BASE_SELL_DECISION_INPUT,
      pairConfig: Object.freeze({
        minProfit: 0.01,
        fees: Object.freeze({
          makerRate: "0.001",
          takerRate: "0.001",
        }),
      }),
      marketMetadata: Object.freeze({
        ...BASE_SELL_DECISION_INPUT.marketMetadata,
        market: Object.freeze({
          ...BASE_SELL_DECISION_INPUT.marketMetadata.market,
          id: "kraken:FIXTUREUSDT",
          venue: "kraken",
        }),
        tradingRules: Object.freeze({
          ...BASE_SELL_DECISION_INPUT.marketMetadata.tradingRules,
          market: Object.freeze({ id: "kraken:FIXTUREUSDT" }),
        }),
      }),
    }),
    Object.freeze({
      ...BASE_SELL_DECISION_INPUT,
      pairConfig: Object.freeze({
        ...BASE_SELL_DECISION_INPUT.pairConfig,
        sellFeeAsset: "THIRD",
      }),
      planInput: Object.freeze({
        ...BASE_SELL_DECISION_INPUT.planInput,
        thirdAssetFeeQuoteValue: "0",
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
            Object.freeze({
              type: "MIN_NOTIONAL",
              status: "SUPPORTED",
              value: Object.freeze({
                amount: "1",
              }),
            }),
          ]),
        }),
      }),
    }),
    Object.freeze({
      ...BASE_SELL_DECISION_INPUT,
      pairConfig: Object.freeze({
        ...BASE_SELL_DECISION_INPUT.pairConfig,
        fees: Object.freeze({
          makerRate: "0.001",
          takerRate: "0.001",
        }),
      }),
      marketMetadata: Object.freeze({
        ...BASE_SELL_DECISION_INPUT.marketMetadata,
        supportedOrderTypes: Object.freeze(["LIMIT_MAKER"]),
      }),
    }),
    Object.freeze({
      ...BASE_SELL_DECISION_INPUT,
      pairConfig: Object.freeze({
        ...BASE_SELL_DECISION_INPUT.pairConfig,
        fees: Object.freeze({
          ...BASE_SELL_DECISION_INPUT.pairConfig.fees,
          makerRate: "1",
        }),
      }),
    }),
  ]),
})

export const scenario = defineScenario({
  id: "RS-004-018",
  inputSchema: SELL_DECISION_CASES_SCHEMA,
  input: Object.freeze({}),
  execution: {
    executorId: "recovery-seller.sell-decision",
  },
  executable: true,
  executionStatus: "EXECUTABLE",
  readinessReasons: Object.freeze([]),
  family: "RS-004",
  name: "unknown fee assets, unsupported third-asset valuation and unsupported exchange rules fail closed",
  priority: "P0",
  authority: [
    "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md",
    "issue-1780: D.18",
  ],
  layer: "DOMAIN",
  configFields: [
    "RS_PAIR.minProfit",
    "RS_PAIR.fees.makerRate",
    "RS_PAIR.fees.takerRate",
  ],
  covers: {
    rules: [
      "RS_THIRD_ASSET_SELL_VALUATION_REQUIRES_APPROVED_SOURCE",
      "RS_SELL_REQUIRED_TRADING_RULES_METADATA_REQUIRED",
      "RS_SELL_SUPPORTED_EXCHANGE_FILTERS_MUST_PASS",
      "RS_MIXED_ALLOCATION_CONSERVATION",
      "RS_PROFIT_RECOVERY_MINIMUM",
      "RS_PROFIT_LEGACY_COST_INCLUDED_IN_COMBINED",
      "RS_PROFIT_COMBINED_MINIMUM",
    ],
    decisions: ["RS_SELL_PLAN", "RS_SELL_ELIGIBILITY", "RS_STOP_GATE"],
    states: [],
    transitions: [],
    invariants: [
      "RS_FINANCIAL_CONSERVATION",
      "RS_LEGACY_HISTORICAL_COST_INCLUDED_IN_COMBINED",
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
    createExpectedSellDecisionStopResult("Legacy Position Reducer fee policy validation failed: Unsupported Legacy Position Reducer SELL commission asset policy for venue kraken; configure sellFeeAsset as QUOTE or BASE"),
    createExpectedSellDecisionStopResult("Legacy Position Reducer fee policy validation failed: Third-asset SELL commission valuation has no approved authoritative quote source; no SELL may be submitted"),
    createExpectedSellDecisionStopResult("Legacy Position Reducer exchange-filter validation failed: Required Legacy Position Reducer exchange filter is unavailable: PRICE_INCREMENT"),
    createExpectedSellDecisionStopResult("Exchange does not support required Legacy Position Reducer LIMIT SELL orders"),
    createExpectedSellDecisionStopResult("Legacy Position Reducer fee policy validation failed: makerRate must be a fractional fee rate from 0 inclusive to 1 exclusive"),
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
      id: "RS-004-018-A",
      description: "unknown fee assets, unsupported third-asset valuation and unsupported exchange rules fail closed",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/fee-and-filter-fail-closed/execution.test.js",
        title: "RS-004-018: unknown fee assets, unsupported third-asset valuation and unsupported exchange rules fail closed",
      },
      evidence: null,
    },
    {
      id: "RS-004-018-B",
      description: "unknown fee assets, unsupported third-asset valuation and unsupported exchange rules fail closed",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/fee-and-filter-fail-closed/execution.test.js",
        title: "RS-004-018: unknown fee assets, unsupported third-asset valuation and unsupported exchange rules fail closed",
      },
      evidence: null,
    },
    {
      id: "RS-004-018-C",
      description: "unknown fee assets, unsupported third-asset valuation and unsupported exchange rules fail closed",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/fee-and-filter-fail-closed/execution.test.js",
        title: "RS-004-018: unknown fee assets, unsupported third-asset valuation and unsupported exchange rules fail closed",
      },
      evidence: null,
    },
    {
      id: "RS-004-018-D",
      description: "unknown fee assets, unsupported third-asset valuation and unsupported exchange rules fail closed",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/fee-and-filter-fail-closed/execution.test.js",
        title: "RS-004-018: unknown fee assets, unsupported third-asset valuation and unsupported exchange rules fail closed",
      },
      evidence: null,
    },
    {
      id: "RS-004-018-E",
      description: "unknown fee assets, unsupported third-asset valuation and unsupported exchange rules fail closed",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/fee-and-filter-fail-closed/execution.test.js",
        title: "RS-004-018: unknown fee assets, unsupported third-asset valuation and unsupported exchange rules fail closed",
      },
      evidence: null,
    }
  ],
  implementation: [
    "apps/harvester/src/strategies/legacy-position-reducer/domain/evaluate-sell-decision.js",
    "apps/harvester/src/strategies/legacy-position-reducer/domain/calculate-sell-plan.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/fee-and-filter-fail-closed/execution.test.js",
    title: "RS-004-018: unknown fee assets, unsupported third-asset valuation and unsupported exchange rules fail closed",
  },
  status: "TEST-MAPPED",
  evidence: null,
})
