import { makeBuyCase } from "../../scenarios/buy-accounting-factory.js"

export const scenario = makeBuyCase({
    id: "RS-002-008",
    name: "a BUY base-asset commission reduces net acquired Position quantity",
    input: {
      originalQuantity: "1",
      fills: [{
        tradeId: "rs-base-fee-buy-fill",
        price: "10",
        quantity: "1",
        quoteQuantity: "10",
        baseCommission: "0.001",
      }],
    },
    expected: {
      appliedFillIds: 1,
      position: {
        quantity: "0.999",
        spent: "10",
      },
      executionQuantity: "1",
      executionVwap: "10",
    },
    rules: ["RS_BUY_NET_BASE_AFTER_FEES"],
    invariants: ["RS_QUANTITY_CONSERVATION"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting/rs-002-008-a-buy-base-asset-commission-reduces-net-acquired/execution.test.js",
    caseTestTitle: "RS-002-008 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR",
})
