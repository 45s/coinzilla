import { makeBuyCase } from "../../scenarios/buy-accounting-factory.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting.scenario.test.js"

export const scenario = makeBuyCase({
    id: "RS-002-015",
    name: "invalid BUY quantities and commission bounds fail before accounting mutation",
    stepType: "validate-rejected-buy-fill-values",
    input: {},
    expected: {
      zeroQuantityRejected: true,
      negativeQuantityRejected: true,
      negativeCommissionRejected: true,
      excessiveBaseCommissionRejected: true,
      appliedFillIds: 0,
      positionCount: 0,
    },
    status: "PARTIAL",
    subcases: [
      {
        id: "RS-002-015-A",
        description: "zero and negative canonical BUY quantities and negative commission amounts are rejected at value construction",
        status: "TEST-MAPPED",
        test: {
          file: testFile,
          title: "RS-002-015: invalid BUY quantities and commission bounds fail before accounting mutation",
        },
        evidence: null,
      },
      {
        id: "RS-002-015-B",
        description: "base commission greater than the canonical Fill gross base quantity is rejected without Portfolio mutation",
        status: "TEST-MAPPED",
        test: {
          file: testFile,
          title: "RS-002-015: invalid BUY quantities and commission bounds fail before accounting mutation",
        },
        evidence: null,
      },
      {
        id: "RS-002-015-C",
        description: "a canonical BUY Fill whose cumulative quantity exceeds registered order original quantity is rejected",
        status: "BLOCKED",
        test: null,
        blocker: {
          reason: "The current accounting workflow validates order identity and ownership but does not compare applied BUY Fill quantity against the registered order original quantity.",
          unblockCondition: "Add the approved order-event/accounting boundary check for cumulative executed quantity versus original quantity, then prove overfill rejection is atomic and does not mutate Portfolio or execution aggregates.",
        },
        evidence: null,
      },
      {
        id: "RS-002-015-D",
        description: "BUY Fill precision and exchange TradingRules bounds are enforced before accounting",
        status: "BLOCKED",
        test: null,
        blocker: {
          reason: "The direct accounting workflow has no TradingRules input and cannot prove exchange tick, step or notional validity.",
          unblockCondition: "Compose the production order-event/market-readiness boundary with canonical TradingRules and assert invalid precision is rejected before any Fill accounting mutation.",
        },
        evidence: null,
      },
    ],
    rules: ["RS_BUY_NET_BASE_AFTER_FEES", "RS_BUY_ACTUAL_QUOTE_COST"],
    invariants: ["RS_QUANTITY_CONSERVATION", "RS_FINANCIAL_CONSERVATION"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting/rs-002-015-invalid-buy-quantities-and-commission-bounds-fai/execution.test.js",
    caseTestTitle: "RS-002-015 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR",
})
