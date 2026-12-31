import { defineScenario } from "../../../shared/define-scenario.js"

const DECIMAL_STRING_SCHEMA = Object.freeze({
  type: "string",
  pattern: "^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$",
  exclusiveMinimum: "0",
  description: "Non-negative decimal represented as a string; minProfit is absolute quote-asset profit.",
})

export const scenario = defineScenario({
  id: "RS-004-006",
  inputSchema: Object.freeze({
    type: "object",
    required: [
      "recoveryCostBasis",
      "recoveryNetQuoteProceeds",
      "minProfit",
      "legacyAverageCost",
      "legacyBaseDebit",
      "legacyNetQuoteProceeds",
    ],
    additionalProperties: false,
    properties: Object.freeze({
      recoveryCostBasis: DECIMAL_STRING_SCHEMA,
      recoveryNetQuoteProceeds: DECIMAL_STRING_SCHEMA,
      minProfit: DECIMAL_STRING_SCHEMA,
      legacyAverageCost: DECIMAL_STRING_SCHEMA,
      legacyBaseDebit: DECIMAL_STRING_SCHEMA,
      legacyNetQuoteProceeds: DECIMAL_STRING_SCHEMA,
    }),
  }),
  input: Object.freeze({
  "recoveryCostBasis": "10",
  "recoveryNetQuoteProceeds": "10.01",
  "minProfit": "0.01",
  "legacyAverageCost": "2",
  "legacyBaseDebit": "0.1",
  "legacyNetQuoteProceeds": "0.200001"
}),
  execution: {
    executorId: "recovery-seller.profitability",
  },
  executable: true,
  executionStatus: "EXECUTABLE",
  readinessReasons: Object.freeze([]),
  family: "RS-004",
  name: "legacy profitability passes above break-even with independent recovery and combined gates",
  priority: "P0",
  authority: [
    "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md",
    "issue-1780: scenario matrix D",
  ],
  layer: "DOMAIN",
  configFields: [
    "RS_PAIR.minProfit",
    "RS_PAIR.legacyPosition.invested",
    "RS_PAIR.legacyPosition.quantity",
  ],
  covers: {
    rules: [
      "RS_PROFIT_RECOVERY_MINIMUM",
      "RS_PROFIT_LEGACY_NON_NEGATIVE",
      "RS_PROFIT_COMBINED_MINIMUM",
      "RS_NO_CROSS_SUBSIDY",
    ],
    decisions: ["RS_SELL_ELIGIBILITY"],
    states: [],
    transitions: [],
    invariants: ["RS_NO_CROSS_SUBSIDY", "RS_FINANCIAL_CONSERVATION"],
  },
  given: {
    profitabilityInput: Object.freeze({
      "recoveryCostBasis": "10",
      "recoveryNetQuoteProceeds": "10.01",
      "minProfit": "0.01",
      "legacyAverageCost": "2",
      "legacyBaseDebit": "0.1",
      "legacyNetQuoteProceeds": "0.200001"
}),
  },
  when: [{
    type: "evaluate-recovery-seller-profitability",
    inputKey: "profitabilityInput",
    saveAs: "profitability",
  }],
  then: Object.freeze({
  "recovery": {
    "costBasis": "10",
    "netQuoteProceeds": "10.01",
    "netProfit": "0.01",
    "minProfit": "0.01",
    "eligible": true
  },
  "legacy": {
    "applicable": true,
    "averageCost": "2",
    "baseDebit": "0.1",
    "costBasis": "0.2",
    "netQuoteProceeds": "0.200001",
    "netProfit": "0.000001",
    "eligible": true
  },
  "cycle": {
    "costBasis": "10.2",
    "netQuoteProceeds": "10.210001",
    "netProfit": "0.010001",
    "minProfit": "0.01",
    "eligible": true
  },
  "eligible": true
}),
  mustNot: [
    "replace the independent recovery, legacy and combined gates with one combined-only calculation",
    "allow profit in one allocation to subsidize a loss or sub-threshold result in another allocation",
    "derive the expected oracle by calling the production profitability function",
  ],
  subcases: [{
    id: "RS-004-006-A",
    description: "legacy profitability passes above break-even with independent recovery and combined gates",
    status: "TEST-MAPPED",
    test: {
      file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/legacy-above-break-even/execution.test.js",
      title: "RS-004-006: legacy profitability passes above break-even with independent recovery and combined gates",
    },
    evidence: null,
  }],
  implementation: [
    "apps/harvester/src/strategies/legacy-position-reducer/domain/calculate-profitability.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/profitability/legacy-above-break-even/execution.test.js",
    title: "RS-004-006: legacy profitability passes above break-even with independent recovery and combined gates",
  },
  status: "TEST-MAPPED",
  evidence: null,
})
