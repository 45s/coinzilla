import assert from "node:assert/strict"
import test from "node:test"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
import { createPortfolioCapabilities } from "./create-portfolio-capabilities.js"

test("composes Conservative evaluation, accounting, and recovery-cycle capabilities", () => {
  const state = {
    portfolio: new Portfolio(),
    recoveryLedgers: new Map(),
    updateQueue: Promise.resolve(),
  }
  const capabilities = createPortfolioCapabilities({
    state,
    enqueueTransition: (transition) => Promise.resolve().then(transition),
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
    collectThirdAssetCommissions: () => new Map(),
    captureThirdAssetCommissionBaselines: async () => undefined,
    logger: { debug() {} },
  })

  assert.equal(typeof capabilities.evaluateStrategy, "function")
  assert.equal(typeof capabilities.getRecoveryLedger, "function")
  assert.equal(typeof capabilities.updateTradingAccounting, "function")
  assert.equal(capabilities.updatePortfolio, capabilities.updateTradingAccounting)
  assert.equal(typeof capabilities.completeRecoveryCycle, "function")
})

test("passes the account recovery ledger to the Conservative evaluator", () => {
  const ledger = {
    market: {
      id: "ADAUSDT",
      symbol: "ADAUSDT",
    },
    buyCost: "20",
    netSellProceeds: "5",
    outstandingRecoveryAmount: "15",
    realizedNetProfit: "0",
    appliedFillIds: [],
  }
  const state = {
    portfolio: new Portfolio(),
    recoveryLedgers: new Map([["ADAUSDT", ledger]]),
    updateQueue: Promise.resolve(),
  }
  let evaluatedInput
  const capabilities = createPortfolioCapabilities({
    state,
    enqueueTransition: (transition) => Promise.resolve().then(transition),
    evaluateStrategy: (input) => {
      evaluatedInput = input
      return { action: "NO_ACTION" }
    },
    collectThirdAssetCommissions: () => new Map(),
    captureThirdAssetCommissionBaselines: async () => undefined,
    logger: { debug() {} },
  })

  const decision = capabilities.evaluateStrategy({
    marketMetadata: { market: { id: "ADAUSDT" } },
  })

  assert.equal(evaluatedInput.recoveryLedger, ledger)
  assert.equal(capabilities.getRecoveryLedger({ marketId: "ADAUSDT" }), ledger)
  assert.equal(decision.action, "NO_ACTION")
})

test("rejects missing account recovery state and strategy evaluator", () => {
  assert.throws(
    () => createPortfolioCapabilities({ state: {} }),
    /account RecoveryLedger state/,
  )
  assert.throws(
    () => createPortfolioCapabilities({
      state: {
        portfolio: new Portfolio(),
        recoveryLedgers: new Map(),
      },
    }),
    /strategy evaluator/,
  )
})
