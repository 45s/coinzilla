import { makeBuyCase } from "../../scenarios/buy-accounting-factory.js"

export const scenario = makeBuyCase({
    id: "RS-002-014",
    name: "BUY fills with unowned, wrong-strategy, wrong-position, wrong-order, wrong-market or wrong-side identity are rejected",
    layer: "APPLICATION",
    stepType: "reject-invalid-buy-fill-ownership",
    input: {
      cases: [
        {
          id: "unowned-order",
          owned: false,
          fillInput: {
            tradeId: "rs-unowned-buy-fill",
            price: "10",
            quantity: "1",
            quoteQuantity: "10",
          },
        },
        {
          id: "wrong-strategy",
          strategyId: "CG_coinGrabber",
          fillInput: {
            tradeId: "rs-wrong-strategy-buy-fill",
            price: "10",
            quantity: "1",
            quoteQuantity: "10",
          },
        },
        {
          id: "wrong-position",
          seedPositionId: "foreign-position",
          seedFillInput: {
            tradeId: "rs-wrong-position-buy-fill",
            price: "10",
            quantity: "1",
            quoteQuantity: "10",
          },
          fillInput: {
            tradeId: "rs-wrong-position-buy-fill",
            price: "10",
            quantity: "1",
            quoteQuantity: "10",
          },
        },
        {
          id: "wrong-broker-order",
          fillInput: {
            tradeId: "rs-wrong-order-buy-fill",
            price: "10",
            brokerOrderId: "foreign-broker-order",
            quantity: "1",
            quoteQuantity: "10",
          },
        },
        {
          id: "wrong-market",
          fillInput: {
            tradeId: "rs-wrong-market-buy-fill",
            price: "10",
            marketSymbol: "ZROFDUSD",
            quantity: "1",
            quoteQuantity: "10",
          },
        },
        {
          id: "wrong-side",
          fillInput: {
            tradeId: "rs-wrong-side-buy-fill",
            price: "10",
            side: "SELL",
            quantity: "1",
            quoteQuantity: "10",
          },
        },
      ],
    },
    expected: {
      cases: [
        {
          id: "unowned-order",
          accepted: false,
          appliedFillIdsBefore: 0,
          appliedFillIdsAfter: 0,
          positionIdsBefore: [],
          positionIdsAfter: [],
        },
        {
          id: "wrong-strategy",
          accepted: false,
          appliedFillIdsBefore: 0,
          appliedFillIdsAfter: 0,
          positionIdsBefore: [],
          positionIdsAfter: [],
        },
        {
          id: "wrong-position",
          accepted: false,
          appliedFillIdsBefore: 1,
          appliedFillIdsAfter: 1,
          positionIdsBefore: ["foreign-position"],
          positionIdsAfter: ["foreign-position"],
        },
        {
          id: "wrong-broker-order",
          accepted: false,
          appliedFillIdsBefore: 0,
          appliedFillIdsAfter: 0,
          positionIdsBefore: [],
          positionIdsAfter: [],
        },
        {
          id: "wrong-market",
          accepted: false,
          appliedFillIdsBefore: 0,
          appliedFillIdsAfter: 0,
          positionIdsBefore: [],
          positionIdsAfter: [],
        },
        {
          id: "wrong-side",
          accepted: false,
          appliedFillIdsBefore: 0,
          appliedFillIdsAfter: 0,
          positionIdsBefore: [],
          positionIdsAfter: [],
        },
      ],
    },
    rules: ["RS_STRATEGY_OWNERSHIP_ISOLATION"],
    invariants: ["RS_STABLE_OWNERSHIP", "RS_NO_CROSS_SUBSIDY", "RS_CONFLICT_REJECTION"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting/rs-002-014-buy-fills-with-unowned-wrong-strategy-wrong-posi/execution.test.js",
    caseTestTitle: "RS-002-014 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR",
})
