import { makeBuyCase } from "../../scenarios/buy-accounting-factory.js"

export const scenario = makeBuyCase({
    id: "RS-002-004",
    name: "a canonical BUY Fill is attributed to the RS Position without changing CG accounting",
    input: {
      initialCGPosition: true,
      includePositionOwnerships: true,
      assertStrategyOwnership: true,
      originalQuantity: "1",
      fills: [{
        tradeId: "rs-owned-buy-fill",
        price: "10",
        quantity: "1",
        quoteQuantity: "10",
      }],
    },
    expected: {
      appliedFillIds: 2,
      position: {
        quantity: "1",
        spent: "10",
      },
      executionQuantity: "1",
      executionVwap: "10",
      positionStrategyId: "legacy-position-reducer",
      positions: [
        {
          positionId: "existing-cg-position",
          strategyId: "CG_coinGrabber",
          quantity: "3",
          spent: "6",
        },
        {
          positionId: "rs-buy-scenario-position",
          strategyId: "legacy-position-reducer",
          quantity: "1",
          spent: "10",
        },
      ],
    },
    rules: ["RS_STRATEGY_OWNERSHIP_ISOLATION"],
    invariants: ["RS_NO_CROSS_SUBSIDY"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting/rs-002-004-a-canonical-buy-fill-is-attributed-to-the-rs-pos/execution.test.js",
    caseTestTitle: "RS-002-004 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR",
})
