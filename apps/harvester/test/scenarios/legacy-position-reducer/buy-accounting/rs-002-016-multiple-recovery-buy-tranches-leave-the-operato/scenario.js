import { makeBuyCase } from "../../scenarios/buy-accounting-factory.js"

export const scenario = makeBuyCase({
    id: "RS-002-016",
    name: "multiple recovery BUY tranches leave the operator-declared legacy basis unchanged",
    input: {
      originalQuantity: "3",
      includeLegacyBasis: true,
      legacyInvested: "50",
      legacyQuantity: "10",
      fills: [
        {
          tradeId: "rs-tranche-buy-fill-a",
          price: "10",
          quantity: "1",
          quoteQuantity: "10",
          baseCommission: "0.001",
        },
        {
          tradeId: "rs-tranche-buy-fill-b",
          price: "12",
          quantity: "2",
          quoteQuantity: "24",
          quoteCommission: "0.024",
        },
      ],
      assertStrategyOwnership: true,
    },
    expected: {
      appliedFillIds: 2,
      position: {
        quantity: "2.999",
        spent: "34.024",
      },
      executionQuantity: "3",
      executionVwap: "11.333333333333333333",
      positionStrategyId: "legacy-position-reducer",
      legacyPosition: {
        invested: "50",
        originalQuantity: "10",
        averageCost: "5",
        remainingQuantity: "10",
      },
    },
    configFields: [
      "RS_PAIR.orderQuantity",
      "RS_PAIR.investment",
      "RS_PAIR.legacyPosition.invested",
      "RS_PAIR.legacyPosition.quantity",
    ],
    rules: ["RS_BUY_NET_BASE_AFTER_FEES", "RS_BUY_ACTUAL_QUOTE_COST"],
    invariants: ["RS_FINANCIAL_CONSERVATION", "RS_NO_CROSS_SUBSIDY"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting/rs-002-016-multiple-recovery-buy-tranches-leave-the-operato/execution.test.js",
    caseTestTitle: "RS-002-016 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR",
})
