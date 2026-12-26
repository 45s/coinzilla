import { makeBuyCase } from "../../scenarios/buy-accounting-factory.js"

export const scenario = makeBuyCase({
    id: "RS-002-009",
    name: "a BUY quote-asset commission increases actual quote cost without reducing base quantity",
    input: {
      originalQuantity: "1",
      fills: [{
        tradeId: "rs-quote-fee-buy-fill",
        price: "10",
        quantity: "1",
        quoteQuantity: "10",
        quoteCommission: "0.01",
      }],
    },
    expected: {
      appliedFillIds: 1,
      position: {
        quantity: "1",
        spent: "10.01",
      },
      executionQuantity: "1",
      executionVwap: "10",
    },
    rules: ["RS_BUY_ACTUAL_QUOTE_COST"],
    invariants: ["RS_FINANCIAL_CONSERVATION"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting/rs-002-009-a-buy-quote-asset-commission-increases-actual-qu/execution.test.js",
    caseTestTitle: "RS-002-009 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR",
})
