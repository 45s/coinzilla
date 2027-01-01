import { makeBuyCase } from "../../scenarios/buy-accounting-factory.js"

export const scenario = makeBuyCase({
    id: "RS-002-001",
    name: "an empty recovery allocation is BUY-eligible without creating inventory before a confirmed Fill",
    stepType: "evaluate-initial-buy-and-accounting-scenario",
    input: {
      policyOverrides: {},
      limitPrice: "1.999",
      originalQuantity: "5",
      fills: [],
    },
    expected: {
      policy: {
        outcome: "SUBMIT",
        reasonCode: "BUY_TRANCHE_ELIGIBLE",
        action: {
          side: "BUY",
          purpose: "RECOVERY_BUY",
          cycleId: "rs-policy-cycle",
          positionId: "rs-policy-position",
          type: "LIMIT_MAKER",
          price: "1.999",
          quantity: "5",
          notional: "9.995",
          quoteFeeRate: "0",
          reason: "INITIAL_BUY",
        },
        stopStatus: "CLEAR",
        orderIdentity: null,
      },
      accounting: {
        appliedFillIds: 0,
        position: null,
        executionQuantity: null,
        executionVwap: null,
      },
    },
    rules: ["RS_BUY_CONFIRMED_FILL_ONLY", "RS_BUY_INTENT_CONTRACT"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting/rs-002-001-an-empty-recovery-allocation-is-buy-eligible-wit/execution.test.js",
    caseTestTitle: "RS-002-001 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR",
})
