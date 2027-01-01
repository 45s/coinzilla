import { defineScenario } from "../../shared/define-scenario.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/production-buy-fill.scenario.test.js"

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
    execution: { executorId: "legacy-position-reducer.production-buy-fill" },
    executable: true,
    executionStatus: "EXECUTABLE",
    readinessReasons: Object.freeze([]),
  }
}

const implementation = [
  "apps/harvester/src/bootstrap/start-harvester.js",
  "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js",
  "apps/harvester/src/domain/portfolio/portfolio.js",
  "apps/harvester/src/domain/orders/order-ownership.js",
]

export function makeScenario({ id, name, input, expected, mustNot, caseTestFile = testFile, testTitle = `${id}: ${name}` }) {
  const title = testTitle
  return defineScenario({
    id,
    family: "RS-002",
    name,
    priority: "P0",
    authority: [
      "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md#6-buy-tranche-accumulation-and-eligibility",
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
        file: caseTestFile,
        title,
      },
      evidence: null,
    }],
    implementation,
    test: {
      file: caseTestFile,
      title,
    },
    status: "TEST-MAPPED",
    evidence: null,
    ...createProductionBuyFillDsrExecutionContract({ input }),
  })
}

