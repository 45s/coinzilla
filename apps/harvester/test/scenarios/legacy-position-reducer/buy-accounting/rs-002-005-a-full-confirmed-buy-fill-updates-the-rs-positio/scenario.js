import { makeBuyCase } from "../../scenarios/buy-accounting-factory.js"

export const scenario = makeBuyCase({
    id: "RS-002-005",
    name: "a full confirmed BUY Fill updates the RS Position and actual quote cost exactly once",
    input: {
      originalQuantity: "1",
      fills: [{
        tradeId: "rs-full-buy-fill",
        price: "10",
        quantity: "1",
        quoteQuantity: "10",
      }],
      assertStrategyOwnership: true,
    },
    expected: {
      appliedFillIds: 1,
      position: {
        quantity: "1",
        spent: "10",
      },
      executionQuantity: "1",
      executionVwap: "10",
      positionStrategyId: "legacy-position-reducer",
    },
    rules: ["RS_BUY_CONFIRMED_FILL_ONLY"],
    invariants: ["RS_QUANTITY_CONSERVATION"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting/rs-002-005-a-full-confirmed-buy-fill-updates-the-rs-positio/execution.test.js",
    caseTestTitle: "RS-002-005 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR",
})
