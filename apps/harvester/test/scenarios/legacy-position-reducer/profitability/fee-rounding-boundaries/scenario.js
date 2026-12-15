import { defineScenario } from "../../../shared/define-scenario.js"
import {
  BASE_SELL_DECISION_INPUT,
  SELL_DECISION_INPUT_SCHEMA,
  EXPECTED_SUBMIT_DECISION,
  EXPECTED_BASE_FEE_ORDER_INTENT,
} from "../sell-decision-fixtures.js"

const input = Object.freeze({
  ...BASE_SELL_DECISION_INPUT,
  pairConfig: Object.freeze({
    ...BASE_SELL_DECISION_INPUT.pairConfig,
    sellFeeAsset: "BASE",
  }),
  marketMetadata: Object.freeze({
    ...BASE_SELL_DECISION_INPUT.marketMetadata,
    tradingRules: Object.freeze({
      market: BASE_SELL_DECISION_INPUT.marketMetadata.tradingRules.market,
      constraints: Object.freeze([
        Object.freeze({
          type: "PRICE_INCREMENT",
          status: "SUPPORTED",
          value: Object.freeze({
            amount: "0.05",
          }),
        }),
        Object.freeze({
          type: "QUANTITY_INCREMENT",
          status: "SUPPORTED",
          value: Object.freeze({
            amount: "0.001",
          }),
        }),
        Object.freeze({
          type: "MIN_QUANTITY",
          status: "SUPPORTED",
          value: Object.freeze({
            amount: "0.001",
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
  planInput: Object.freeze({
    ...BASE_SELL_DECISION_INPUT.planInput,
    configuredLegacyQuantity: "0.001",
    legacyRemainingQuantity: "0.001",
    verifiedUnreservedLegacyQuantity: "0.001",
    thirdAssetFeeQuoteValue: "0",
  }),
})

export const scenario = defineScenario({
  id: "RS-004-017",
  inputSchema: SELL_DECISION_INPUT_SCHEMA,
  input,
  execution: {
    executorId: "recovery-seller.sell-decision",
  },
  executable: true,
  executionStatus: "EXECUTABLE",
  readinessReasons: Object.freeze([]),
  family: "RS-004",
  name: "base-fee gross-up and exchange tick/step rounding preserve both allocation debits",
  priority: "P0",
  authority: [
    "apps/harvester/docs/domain/legacy-position-reducer-domain-specification.md",
    "issue-1780: D.14",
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
  stopState: "CLEAR",
  decision: EXPECTED_SUBMIT_DECISION,
  orderIntent: EXPECTED_BASE_FEE_ORDER_INTENT,
}),
  mustNot: [
    "submit a SELL when fee policy, profitability, cycle or exchange filters are invalid",
    "replace independently calculated allocation proceeds with gross order value",
    "reduce or increase the order to hide a price or quantity filter violation",
    "derive expected plan values by calling the production SELL decision or plan function",
  ],
  subcases: [
    {
      id: "RS-004-017-A",
      description: "base-fee gross-up and exchange tick/step rounding preserve both allocation debits",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/fee-rounding-boundaries/execution.test.js",
        title: "RS-004-017: base-fee gross-up and exchange tick/step rounding preserve both allocation debits",
      },
      evidence: null,
    }
  ],
  implementation: [
    "apps/harvester/src/strategies/legacy-position-reducer/domain/evaluate-sell-decision.js",
    "apps/harvester/src/strategies/legacy-position-reducer/domain/calculate-sell-plan.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/fee-rounding-boundaries/execution.test.js",
    title: "RS-004-017: base-fee gross-up and exchange tick/step rounding preserve both allocation debits",
  },
  status: "TEST-MAPPED",
  evidence: null,
})
