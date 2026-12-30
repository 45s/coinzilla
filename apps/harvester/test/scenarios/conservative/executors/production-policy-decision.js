import { Quantity } from "@coinzilla/entities"
import { Portfolio } from "../../../../src/domain/portfolio/portfolio.js"
import { StrategyId } from "../../../../src/shared/domain/strategy-ids.js"
import { evaluateTrailingBuyRepricing } from "../../../../src/strategies/coin-grabber/conservative/index.js"
import {
  assertNotCancelled,
  createAssertion,
  createRecoveryState,
  createResult,
  createSubmissionGateForOperatorPause,
  evaluatePolicy,
  recordEvaluation,
  selectAction,
} from "./production-policy-shared.js"

function evaluateEntryDecisions({ trace, emptyPortfolio }) {
  const initialDecision = evaluatePolicy({
    portfolio: emptyPortfolio,
  })
  recordEvaluation({
    trace,
    name: "initial-entry",
    decision: initialDecision,
  })
  const activeBuyDecision = evaluatePolicy({
    portfolio: emptyPortfolio,
    activeOrders: [{
      market: MARKET,
      side: "BUY",
      status: "OPEN",
    }],
  })
  recordEvaluation({
    trace,
    name: "duplicate-entry-block",
    decision: activeBuyDecision,
  })
  const investmentCapDecision = evaluatePolicy({
    portfolio: emptyPortfolio,
    pairConfig: {
      ...PAIR_CONFIG,
      investmentLimit: "5",
    },
  })
  recordEvaluation({
    trace,
    name: "investment-cap",
    decision: investmentCapDecision,
  })
  return {
    initialBuy: selectAction({
      decision: initialDecision,
      side: "BUY",
    }),
    activeBuyDecision,
    investmentCapDecision,
  }
}

function evaluateRecoveryDecision({ trace }) {
  const recoveryState = createRecoveryState()
  const decision = evaluatePolicy(recoveryState)
  recordEvaluation({
    trace,
    name: "active-recovery",
    decision,
  })
  return {
    sell: selectAction({
      decision,
      side: "SELL",
      purpose: "RECOVERY_SELL",
    }),
    positionQuantity: recoveryState.portfolio.getPosition({
      symbol: MARKET.symbol,
      strategyId: StrategyId.COIN_GRABBER,
    }).quantity.amount,
  }
}

function evaluateTrailingBuy({ trace }) {
  const result = {
    belowThreshold: evaluateTrailingBuyRepricing({
      marketPrice: "100.0499",
      referencePrice: "100",
      priceStepPercent: "0.05",
    }),
    atThreshold: evaluateTrailingBuyRepricing({
      marketPrice: "100.05",
      referencePrice: "100",
      priceStepPercent: "0.05",
    }),
  }
  trace.push(Object.freeze({
    name: "trailing-buy-threshold",
    kind: "production-domain-function",
    source: "evaluateTrailingBuyRepricing",
    result,
  }))
  return result
}

function createDecisionEntryAssertions({ output }) {
  return [
    createAssertion({
      name: "initial BUY is permitted and rounded to the price tick",
      actual: output.initialBuy,
      expected: {
        side: "BUY",
        price: "0.099",
        quantity: "100",
        reason: "INITIAL_BUY",
      },
    }),
    createAssertion({
      name: "an active BUY suppresses a duplicate BUY",
      actual: output.activeBuyDecision,
      expected: {
        action: "NO_ACTION",
        actions: [],
      },
    }),
    createAssertion({
      name: "investment cap suppresses an unaffordable BUY",
      actual: output.investmentCapDecision,
      expected: {
        action: "NO_ACTION",
        actions: [],
      },
    }),
  ]
}

function createDecisionLifecycleAssertions({ output }) {
  return [
    createAssertion({
      name: "active recovery emits only the profitable recovery SELL",
      actual: output.recoverySell,
      expected: {
        side: "SELL",
        purpose: "RECOVERY_SELL",
        price: "0.102",
        quantity: "99",
        reason: "RECOVER_INVESTED_CAPITAL_AND_MIN_PROFIT",
      },
    }),
    createAssertion({
      name: "trailing BUY waits for a full configured step",
      actual: output.trailingBuy,
      expected: {
        belowThreshold: {
          shouldReplace: false,
          adjustmentThreshold: "100.05",
        },
        atThreshold: {
          shouldReplace: true,
          adjustmentThreshold: "100.05",
        },
      },
    }),
  ]
}

function createDecisionSafetyAssertions({ output }) {
  return [
    createAssertion({
      name: "operator pause blocks the final BUY submission gate",
      actual: output.safetyGate,
      expected: {
        allowed: false,
        reason: "OPERATOR_MARKET_PAUSED",
      },
    }),
    createAssertion({
      name: "policy evaluation does not mutate Portfolio accounting",
      actual: output.emptyPortfolioPositionCount,
      expected: 0,
    }),
    createAssertion({
      name: "recovery policy evaluation preserves the authoritative Position",
      actual: output.recoveryPositionQuantity,
      expected: "100",
    }),
  ]
}

function createDecisionOutput({ entry, recovery, trailingBuy, safetyGate, emptyPortfolio }) {
  return {
    initialBuy: entry.initialBuy,
    activeBuyDecision: {
      action: entry.activeBuyDecision.action,
      actions: [...entry.activeBuyDecision.actions],
    },
    investmentCapDecision: {
      action: entry.investmentCapDecision.action,
      actions: [...entry.investmentCapDecision.actions],
    },
    recoverySell: recovery.sell,
    trailingBuy,
    safetyGate: {
      allowed: safetyGate.allowed,
      reason: safetyGate.reason,
    },
    emptyPortfolioPositionCount: emptyPortfolio.positions.length,
    recoveryPositionQuantity: recovery.positionQuantity,
  }
}

export async function executeConservativeDecisionScenario({ runId, signal } = {}) {
  assertNotCancelled({
    signal,
    stage: "before policy evaluation",
  })
  const trace = []
  const emptyPortfolio = new Portfolio()
  const entry = evaluateEntryDecisions({
    trace,
    emptyPortfolio,
  })
  const recovery = evaluateRecoveryDecision({
    trace,
  })
  const trailingBuy = evaluateTrailingBuy({
    trace,
  })
  const safetyGate = createSubmissionGateForOperatorPause({
    portfolio: emptyPortfolio,
  })
  trace.push(Object.freeze({
    name: "operator-safety-gate",
    kind: "production-application-function",
    source: "createSubmissionGate",
    result: safetyGate,
  }))
  const output = createDecisionOutput({
    entry,
    recovery,
    trailingBuy,
    safetyGate,
    emptyPortfolio,
  })
  const assertions = [
    ...createDecisionEntryAssertions({
      output,
    }),
    ...createDecisionLifecycleAssertions({
      output,
    }),
    ...createDecisionSafetyAssertions({
      output,
    }),
  ]
  assertNotCancelled({
    signal,
    stage: "after policy evaluation",
  })
  return createResult({
    runId,
    output,
    assertions,
    trace,
  })
}

