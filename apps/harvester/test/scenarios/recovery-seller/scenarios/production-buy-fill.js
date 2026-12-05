import { defineScenario } from "../../shared/define-scenario.js"

const testFile = "apps/harvester/test/scenarios/recovery-seller/production-buy-fill.scenario.test.js"

const DSR_INPUT_SCHEMA = Object.freeze({
  type: "object",
  required: [
    "market",
    "grossBase",
    "baseCommission",
    "netBase",
    "actualQuoteCost",
    "strategyId",
    "positionId",
    "cycleId",
  ],
  properties: Object.freeze({
    market: Object.freeze({ type: "string" }),
    grossBase: Object.freeze({ type: "string" }),
    baseCommission: Object.freeze({ type: "string" }),
    netBase: Object.freeze({ type: "string" }),
    actualQuoteCost: Object.freeze({ type: "string" }),
    strategyId: Object.freeze({ type: "string" }),
    positionId: Object.freeze({ type: "string" }),
    cycleId: Object.freeze({ type: "string" }),
    persistenceFailure: Object.freeze({ type: "boolean" }),
  }),
  additionalProperties: false,
})

function createProductionBuyFillDsrExecutionContract({ input }) {
  return {
    inputSchema: DSR_INPUT_SCHEMA,
    input: Object.freeze({ ...input }),
    execution: { executorId: "recovery-seller.production-buy-fill" },
    executable: true,
    executionStatus: "EXECUTABLE",
    readinessReasons: Object.freeze([]),
  }
}

const implementation = [
  "apps/harvester/src/bootstrap/start-harvester.js",
  "apps/harvester/src/use-cases/create-recovery-seller-accounting-workflow.js",
  "apps/harvester/src/domain/portfolio/portfolio.js",
  "apps/harvester/src/domain/orders/order-ownership.js",
]

function makeScenario({ id, name, input, expected, mustNot, testTitle = `${id}: ${name}` }) {
  const title = testTitle
  return defineScenario({
    id,
    family: "RS-002",
    name,
    priority: "P0",
    authority: [
      "apps/harvester/docs/domain/recovery-seller-domain-specification.md#6-buy-tranche-accumulation-and-eligibility",
      "issue-1780: RS-002 BUY accounting and canonical Fill commission rules",
    ],
    layer: "APPLICATION",
    configFields: ["RS_PAIR.orderQuantity", "RS_PAIR.investment"],
    covers: {
      rules: [
        "RS_BUY_CONFIRMED_FILL_ONLY",
        "RS_BUY_NET_BASE_AFTER_FEES",
        "RS_BUY_ACTUAL_QUOTE_COST",
        "RS_CANONICAL_FILL_EXACT_ONCE",
        "RS_STRATEGY_OWNERSHIP_ISOLATION",
      ],
      decisions: ["RS_BUY_ELIGIBILITY"],
      states: ["ACCUMULATING"],
      transitions: [],
      invariants: [
        "RS_STABLE_OWNERSHIP",
        "RS_EXACT_ONCE",
        "RS_FINANCIAL_CONSERVATION",
      ],
    },
    given: { input },
    when: [{
      type: "apply-production-rs-buy-fill",
      inputKey: "input",
      saveAs: "actual",
    }],
    then: expected,
    mustNot,
    subcases: [{
      id: `${id}-A`,
      description: name,
      status: "TEST-MAPPED",
      test: {
        file: testFile,
        title,
      },
      evidence: null,
    }],
    implementation,
    test: {
      file: testFile,
      title,
    },
    status: "TEST-MAPPED",
    evidence: null,
    ...createProductionBuyFillDsrExecutionContract({ input }),
  })
}

export const recoverySellerProductionBuyFillScenarios = Object.freeze([
  makeScenario({
    id: "RS-002-022",
    name: "production composition durably records an owned BUY Fill before committing exact net inventory",
    testTitle: "RS-002-022: the canonical DSR scenario durably records an owned BUY Fill before Portfolio commit",
    input: {
      market: "LINEAUSDT",
      grossBase: "7000",
      baseCommission: "7",
      netBase: "6993",
      actualQuoteCost: "11.494",
      strategyId: "RS_recoverySeller",
      positionId: "rs-position-linea-1",
      cycleId: "rs-cycle-linea-1",
    },
    expected: {
      durableIntentCount: 1,
      durableAcknowledgementCount: 1,
      durableFillCount: 1,
      fillAppendBeforePortfolioCommit: true,
      applied: true,
      duplicateApplied: false,
      conflictingDeliveryRejected: true,
      portfolioUnchangedAfterConflict: true,
      netBase: "6993",
      spentQuote: "11.494",
      commissionAmount: "7",
      commissionAsset: "LINEA",
      strategyId: "RS_recoverySeller",
      positionId: "rs-position-linea-1",
      cycleId: "rs-cycle-linea-1",
    },
    mustNot: [
      "commit Portfolio inventory before the durable EXECUTION_FILL_APPLIED append succeeds",
      "drop or convert the actual base-asset commission into a guessed quote value",
      "derive quote cost from the order limit price instead of actual Fill quote quantity",
      "apply an identical canonical Fill more than once",
      "accept changed execution facts under an already accepted canonical Fill identity",
      "move commission calculation or accounting policy into start-harvester.js",
    ],
  }),
  makeScenario({
    id: "RS-002-023",
    name: "a failed durable BUY Fill append leaves the RS Portfolio unchanged",
    testTitle: "RS-002-023: the canonical DSR scenario keeps Portfolio unchanged when durable BUY Fill append fails",
    input: {
      market: "LINEAUSDT",
      grossBase: "7000",
      baseCommission: "7",
      netBase: "6993",
      actualQuoteCost: "11.494",
      persistenceFailure: true,
      strategyId: "RS_recoverySeller",
      positionId: "rs-position-linea-1",
      cycleId: "rs-cycle-linea-1",
    },
    expected: {
      durableFillCount: 0,
      applied: false,
      positionExists: false,
      portfolioUnchanged: true,
    },
    mustNot: [
      "advance the RS Portfolio after durable fill persistence fails",
      "report the Fill as applied after an append failure",
      "retry the broker operation or create a second order from this scenario",
    ],
  }),
])
