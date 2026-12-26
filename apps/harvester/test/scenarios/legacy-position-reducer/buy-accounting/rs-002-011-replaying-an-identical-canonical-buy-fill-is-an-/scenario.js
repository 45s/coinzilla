import { makeBuyCase } from "../../scenarios/buy-accounting-factory.js"

export const scenario = makeBuyCase({
    id: "RS-002-011",
    name: "replaying an identical canonical BUY Fill is an exact-once no-op",
    input: {
      originalQuantity: "1",
      fills: [{
        tradeId: "rs-replayed-buy-fill",
        price: "10",
        quantity: "1",
        quoteQuantity: "10",
      }],
      replayFirstFill: true,
    },
    expected: {
      appliedFillIds: 1,
      position: {
        quantity: "1",
        spent: "10",
      },
      executionQuantity: "1",
      executionVwap: "10",
      replay: {
        ok: true,
        applied: false,
        duplicate: true,
      },
    },
    rules: ["RS_CANONICAL_FILL_EXACT_ONCE"],
    invariants: ["RS_EXACT_ONCE"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting/rs-002-011-replaying-an-identical-canonical-buy-fill-is-an-/execution.test.js",
    caseTestTitle: "RS-002-011 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR",
})
