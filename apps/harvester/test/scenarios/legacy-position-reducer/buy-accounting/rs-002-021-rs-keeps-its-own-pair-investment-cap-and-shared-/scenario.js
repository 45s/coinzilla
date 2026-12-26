import { makeBuyCase } from "../../scenarios/buy-accounting-factory.js"

export const scenario = makeBuyCase({
    id: "RS-002-021",
    name: "RS keeps its own pair investment cap and shared account reservations include CG commitments",
    stepType: "evaluate-recovery-buy-budget-isolation",
    input: {
      otherStrategyInvestment: "1000",
    },
    expected: {
      otherStrategyInvestment: "1000",
      rsPairBudgetOutcome: "BLOCK",
      rsPairBudgetReason: "INVESTMENT_LIMIT_REACHED",
      sharedAccountAllocation: {
        ok: true,
        allowed: false,
        skipped: true,
        reason: "INSUFFICIENT_QUOTE_BALANCE",
      },
      stopLatchCount: 0,
    },
    rules: [
      "RS_NO_CROSS_SUBSIDY",
      "RS_BUY_BUDGET_LIMIT",
      "RS_ACCOUNT_QUOTE_RESERVATION",
    ],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting/rs-002-021-rs-keeps-its-own-pair-investment-cap-and-shared-/execution.test.js",
    caseTestTitle: "RS-002-021 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR",
})
