import { makeBuyCase } from "../../scenarios/buy-accounting-factory.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting.scenario.test.js"

export const scenario = makeBuyCase({
    id: "RS-002-012",
    name: "a third-asset BUY commission without authoritative quote valuation fails closed",
    input: {
      originalQuantity: "1",
      fills: [{
        tradeId: "rs-third-asset-fee-buy-fill",
        price: "10",
        quantity: "1",
        quoteQuantity: "10",
        thirdAssetCommission: "0.01",
      }],
    },
    expected: {
      appliedFillIds: 0,
      position: null,
      executionQuantity: null,
      executionVwap: null,
      results: [{
        ok: false,
        applied: false,
      }],
    },
    status: "PARTIAL",
    subcases: [
      {
        id: "RS-002-012-A",
        description: "missing authoritative execution-time quote valuation rejects the Fill before Portfolio mutation",
        status: "TEST-MAPPED",
        test: {
          file: testFile,
          title: "RS-002-012: a third-asset BUY commission without authoritative quote valuation fails closed",
        },
        evidence: null,
      },
      {
        id: "RS-002-012-B",
        description: "a third-asset commission with an approved authoritative execution-time quote value and freshness source is accepted",
        status: "BLOCKED",
        test: null,
        blocker: {
          reason: "No authoritative execution-time third-asset quote-value source and freshness contract is approved.",
          unblockCondition: "Approve the execution-time valuation source and identity/freshness contract, then test exact fee conversion and quote-cost attribution without using an operator-configured or fabricated rate.",
        },
        evidence: null,
      },
    ],
    rules: ["RS_BUY_ACTUAL_QUOTE_COST"],
    invariants: ["RS_FINANCIAL_CONSERVATION"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting/rs-002-012-a-third-asset-buy-commission-without-authoritati/execution.test.js",
    caseTestTitle: "RS-002-012 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR",
})
