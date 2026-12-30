import { makeBuyCase } from "../../scenarios/buy-accounting-factory.js"

export const scenario = makeBuyCase({
    id: "RS-002-003",
    name: "the BUY policy produces the exact canonical initial BUY intent",
    layer: "DOMAIN",
    stepType: "evaluate-recovery-buy-policy-scenario",
    input: {
      cases: [{
        id: "initial-intent",
        overrides: {},
      }],
    },
    expected: {
      cases: [{
        id: "initial-intent",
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
      }],
    },
    rules: ["RS_BUY_INTENT_CONTRACT"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting/rs-002-003-the-buy-policy-produces-the-exact-canonical-init/execution.test.js",
    caseTestTitle: "RS-002-003 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR",
})
