import { defineScenario } from "../../../shared/define-scenario.js"
import {
  BASE_SELL_DECISION_INPUT,
  SELL_DECISION_INPUT_SCHEMA,
  EXPECTED_UNVERIFIED_THIRD_FEE_STOP,
} from "../sell-decision-fixtures.js"

const sellDecisionInput = Object.freeze({
  ...BASE_SELL_DECISION_INPUT,
  pairConfig: Object.freeze({
    ...BASE_SELL_DECISION_INPUT.pairConfig,
    sellFeeAsset: "THIRD",
  }),
  planInput: Object.freeze({
    ...BASE_SELL_DECISION_INPUT.planInput,
    thirdAssetFeeQuoteValue: "0.05",
  }),
})

export const scenario = defineScenario({
  id: "RS-004-013",
  inputSchema: SELL_DECISION_INPUT_SCHEMA,
  input: Object.freeze({}),
  execution: {
    executorId: "recovery-seller.sell-decision",
  },
  executable: true,
  executionStatus: "EXECUTABLE",
  readinessReasons: Object.freeze([]),
  family: "RS-004",
  name: "third-asset SELL fee with a positive but unverified quote amount fails closed",
  priority: "P0",
  authority: [
    "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md",
    "issue-1780: D.12",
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
    ],
    decisions: ["RS_SELL_ELIGIBILITY", "RS_STOP_GATE"],
    states: [],
    transitions: [],
    invariants: [],
  },
  given: {
    sellDecisionInput,
  },
  when: [{
    type: "evaluate-production-sell-decision",
  }],
  then: EXPECTED_UNVERIFIED_THIRD_FEE_STOP,
  mustNot: [
    "submit a SELL when fee policy, profitability, cycle or exchange filters are invalid",
    "submit a SELL from a positive third-asset quote amount without an approved authoritative source, rate and timestamp",
    "replace independently calculated allocation proceeds with gross order value",
    "reduce or increase the order to hide a price or quantity filter violation",
    "derive expected plan values by calling the production SELL decision or plan function",
  ],
  subcases: [
    {
      id: "RS-004-013-A",
      description: "third-asset SELL fee with a positive but unverified quote amount fails closed",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/fee-asset-net-proceeds/execution.test.js",
        title: "RS-004-013: third-asset SELL fee with a positive but unverified quote amount fails closed",
      },
      evidence: null,
    }
  ],
  implementation: [
    "apps/harvester/src/strategies/legacy-position-reducer/domain/evaluate-sell-decision.js",
    "apps/harvester/src/strategies/legacy-position-reducer/domain/calculate-sell-plan.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/fee-asset-net-proceeds/execution.test.js",
    title: "RS-004-013: third-asset SELL fee with a positive but unverified quote amount fails closed",
  },
  status: "TEST-MAPPED",
  evidence: null,
})
