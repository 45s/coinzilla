import { makeBuyCase } from "../../scenarios/buy-accounting-factory.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting.scenario.test.js"

export const scenario = makeBuyCase({
    id: "RS-002-020",
    name: "the per-pair investment limit enforces exact below, equal and above boundaries",
    status: "TEST-MAPPED",
    subcases: [
      {
        id: "RS-002-020-A",
        description: "the cap rejects below-limit exposure and permits exact equality using already-spent recovery quote",
        status: "TEST-MAPPED",
        test: {
          file: testFile,
          title: "RS-002-020: the per-pair investment limit enforces exact below, equal and above boundaries",
        },
        evidence: null,
      },
      {
        id: "RS-002-020-B",
        description: "a positive pending BUY commitment is included exactly once in cap arithmetic",
        status: "TEST-MAPPED",
        test: {
          file: "src/use-cases/create-recovery-seller-action-authorizer.test.js",
          title: "RS-002-020-B: counts an owned pending BUY commitment exactly once at the pair investment cap",
        },
        evidence: null,
      },
    ],
    layer: "DOMAIN",
    stepType: "evaluate-recovery-buy-policy-scenario",
    input: {
      cases: [
        {
          id: "below",
          overrides: {
            pairConfig: {
              orderQuantity: "5",
              priceStepPercent: "0.05",
              investmentLimit: "19.994",
            },
            recoveryPosition: {
              positionId: "rs-policy-position",
              quantity: "5",
              spent: "10",
            },
            lastBuyPrice: "2",
          },
        },
        {
          id: "equal",
          overrides: {
            pairConfig: {
              orderQuantity: "5",
              priceStepPercent: "0.05",
              investmentLimit: "19.995",
            },
            recoveryPosition: {
              positionId: "rs-policy-position",
              quantity: "5",
              spent: "10",
            },
            lastBuyPrice: "2",
          },
        },
        {
          id: "above",
          overrides: {
            pairConfig: {
              orderQuantity: "5",
              priceStepPercent: "0.05",
              investmentLimit: "19.996",
            },
            recoveryPosition: {
              positionId: "rs-policy-position",
              quantity: "5",
              spent: "10",
            },
            lastBuyPrice: "2",
          },
        },
        {
          id: "equal-with-existing-exposure",
          overrides: {
            pairConfig: {
              orderQuantity: "5",
              priceStepPercent: "0.05",
              investmentLimit: "20",
            },
            recoveryPosition: {
              positionId: "rs-policy-position",
              quantity: "5",
              spent: "10.005",
            },
            lastBuyPrice: "2",
          },
        },
      ],
    },
    expected: {
      cases: [
        {
          id: "below",
          outcome: "BLOCK",
          reasonCode: "INVESTMENT_LIMIT_REACHED",
          action: null,
          stopStatus: "CLEAR",
          orderIdentity: null,
        },
        {
          id: "equal",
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
            reason: "NEXT_STANDING_BUY",
          },
          stopStatus: "CLEAR",
          orderIdentity: null,
        },
        {
          id: "above",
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
            reason: "NEXT_STANDING_BUY",
          },
          stopStatus: "CLEAR",
          orderIdentity: null,
        },
        {
          id: "equal-with-existing-exposure",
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
            reason: "NEXT_STANDING_BUY",
          },
          stopStatus: "CLEAR",
          orderIdentity: null,
        },
      ],
    },
    rules: ["RS_BUY_BUDGET_LIMIT"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting/rs-002-020-the-per-pair-investment-limit-enforces-exact-bel/execution.test.js",
    caseTestTitle: "RS-002-020 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR",
})
