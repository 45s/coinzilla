import { defineScenario } from "../../../shared/define-scenario.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/mixed-sell-planning/rs-003-012-exact-exponent-notation-quantity-and-price-increments/execution.test.js"

export const scenario = defineScenario({
  id: "RS-003-012",
  family: "RS-003",
  name: "tiny exponent-notation quantities preserve exact TradingRules quantity and price increments",
  priority: "P0",
  authority: [
    "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md",
    "issue-1780: RS-003-009-A exact decimal TradingRules quantity and price increments",
  ],
  layer: "DOMAIN",
  configFields: ["RS_PAIR.minProfit", "RS_PAIR.sellQuantity"],
  covers: {
    rules: ["RS_SELL_SUPPORTED_EXCHANGE_FILTERS_MUST_PASS"],
    decisions: ["RS_SELL_PLAN"],
    states: ["ACCUMULATING"],
    transitions: [],
    invariants: ["RS_QUANTITY_CONSERVATION", "RS_FINANCIAL_CONSERVATION"],
  },
  given: {
    input: {
      recoveryQuantity: "1e-8",
      configuredLegacyQuantity: "1e-8",
      legacyRemainingQuantity: "0",
      verifiedUnreservedLegacyQuantity: "0",
      recoveryCostBasis: "1e-8",
      legacyInvested: "2e-8",
      originalLegacyQuantity: "1e-8",
      minProfit: "1e-2",
      quoteFeeRate: "0",
      baseFeeRate: "0",
      thirdAssetFeeQuoteValue: "0",
      priceTickSize: "1e-8",
      quantityStepSize: "1e-8",
    },
  },
  when: [{
    type: "calculate-mixed-sell-plan",
    inputKey: "input",
    saveAs: "plan",
  }],
  then: {
    recoveryQuantity: "1e-8",
    legacyQuantity: "0",
    quantity: "0.00000001",
    recoverySellQuantity: "0.00000001",
    legacySellQuantity: "0",
    recoveryRequiredNetQuoteProceeds: "0.01000001",
    legacyRequiredNetQuoteProceeds: "0",
    combinedRequiredNetQuoteProceeds: "0.01000001",
    requiredNetQuoteProceeds: "0.01000001",
    price: "1000001",
  },
  mustNot: [
    "convert financial decimal strings to JavaScript Number",
    "round an exponent-notation quantity down to zero",
    "round the profitable limit below the exact supported price tick",
    "silently shift quantity between recovery and legacy allocations",
  ],
  subcases: [{
    id: "RS-003-012-A",
    description: "1e-8 base quantity and 1e-8 quantity/price increments remain exact through the production SELL planner",
    status: "TEST-MAPPED",
    test: {
      file: testFile,
      title: "RS-003-012 executes the exponent-notation TradingRules boundary through HSR",
    },
    evidence: null,
  }],
  implementation: [
    "apps/harvester/src/strategies/legacy-position-reducer/domain/calculate-sell-plan.js",
  ],
  test: {
    file: testFile,
    title: "RS-003-012 executes the exponent-notation TradingRules boundary through HSR",
  },
  status: "TEST-MAPPED",
  evidence: null,
  inputSchema: Object.freeze({
    type: "object",
    required: [],
    properties: Object.freeze({}),
    additionalProperties: false,
  }),
  input: Object.freeze({}),
  execution: { executorId: "recovery-seller.mixed-sell-planning" },
  executable: true,
  executionStatus: "EXECUTABLE",
  readinessReasons: Object.freeze([]),
})
