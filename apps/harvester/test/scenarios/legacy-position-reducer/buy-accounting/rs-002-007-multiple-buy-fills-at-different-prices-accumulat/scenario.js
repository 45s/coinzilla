import { makeBuyCase } from "../../scenarios/buy-accounting-factory.js"

export const scenario = makeBuyCase({
    id: "RS-002-007",
    name: "multiple BUY fills at different prices accumulate exact net base, quote cost and gross execution VWAP",
    input: {
      originalQuantity: "1",
      fills: [
        {
          tradeId: "rs-multiple-buy-fill-a",
          price: "10",
          quantity: "0.4",
          quoteQuantity: "4",
          baseCommission: "0.0004",
        },
        {
          tradeId: "rs-multiple-buy-fill-b",
          price: "11",
          quantity: "0.6",
          quoteQuantity: "6.6",
          baseCommission: "0.0006",
        },
      ],
    },
    expected: {
      appliedFillIds: 2,
      position: {
        quantity: "0.999",
        spent: "10.6",
      },
      executionQuantity: "1",
      executionVwap: "10.6",
    },
    rules: ["RS_BUY_NET_BASE_AFTER_FEES", "RS_BUY_ACTUAL_QUOTE_COST"],
    invariants: ["RS_QUANTITY_CONSERVATION", "RS_FINANCIAL_CONSERVATION"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting/rs-002-007-multiple-buy-fills-at-different-prices-accumulat/execution.test.js",
    caseTestTitle: "RS-002-007 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR",
})
