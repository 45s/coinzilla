import assert from "node:assert/strict"
import test from "node:test"
import { Asset, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
import { RecoveryLedger } from "../domain/recovery-ledger.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { createPortfolioCapabilities } from "./create-portfolio-capabilities.js"

test("composes Conservative evaluation, accounting, and recovery-cycle capabilities", () => {
  const state = {
    portfolio: new Portfolio(),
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

function createAccountRecoveryProjection() {
  const baseAsset = new Asset({
    id: "ada",
    code: "ADA",
  })
  const quoteAsset = new Asset({
    id: "usdt",
    code: "USDT",
  })
  const market = new Market({
    venue: "binance",
    symbol: "ADAUSDT",
    baseAsset,
    quoteAsset,
  })
  const fill = new Fill({
    tradeId: "account-ledger-buy",
    brokerOrderId: "account-ledger-order",
    market,
    side: "BUY",
    price: new Money({
      amount: "0.1",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "100",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "10",
      asset: quoteAsset,
    }),
    commissionStatus: "COMPLETE",
  })
  const { portfolio } = new Portfolio().applyFill({
    fill,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const { ledger } = RecoveryLedger.empty({ market }).applyFill({ fill })
  return {
    portfolio,
    ledger,
  }
}

test("passes the account recovery ledger to the Conservative evaluator", () => {
  const { portfolio, ledger } = createAccountRecoveryProjection()
  const state = {
    portfolio,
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
    initialRecoveryLedgers: new Map([[ledger.market.id, ledger]]),
  })

  const decision = capabilities.evaluateStrategy({
    marketMetadata: { market: { id: ledger.market.id } },
  })

  assert.equal(evaluatedInput.recoveryLedger, ledger)
  assert.equal(capabilities.getRecoveryLedger({ marketId: ledger.market.id }), ledger)
  assert.equal(decision.action, "NO_ACTION")
})

test("rejects missing account recovery state and strategy evaluator", () => {
  assert.throws(
    () => createPortfolioCapabilities({ state: {} }),
    /shared account Portfolio/,
  )
  assert.throws(
    () => createPortfolioCapabilities({
      state: {
        portfolio: new Portfolio(),
      },
    }),
    /strategy evaluator/,
  )
})


test("blocks Conservative evaluation when the base-inventory mirror diverges", () => {
  const { portfolio, ledger } = createAccountRecoveryProjection()
  const recoveryLedger = new RecoveryLedger({
    market: ledger.market,
    buyCost: ledger.buyCost,
    netSellProceeds: ledger.netSellProceeds,
    netBaseQuantity: "99",
    appliedFillIds: ledger.appliedFillIds,
    appliedFillFingerprints: ledger.appliedFillFingerprints,
  })
  let evaluated = false
  const state = {
    portfolio,
    updateQueue: Promise.resolve(),
  }
  const capabilities = createPortfolioCapabilities({
    state,
    enqueueTransition: (transition) => Promise.resolve().then(transition),
    evaluateStrategy: () => {
      evaluated = true
      return { action: "NO_ACTION" }
    },
    collectThirdAssetCommissions: () => new Map(),
    captureThirdAssetCommissionBaselines: async () => undefined,
    logger: { debug() {} },
    initialRecoveryLedgers: new Map([[ledger.market.id, recoveryLedger]]),
  })

  assert.throws(
    () => capabilities.evaluateStrategy({ marketMetadata: { market: { id: ledger.market.id } } }),
    (error) => error.code === "CONSERVATIVE_ACCOUNTING_BASE_QUANTITY_MISMATCH",
  )
  assert.equal(evaluated, false, "A mismatched base-inventory projection must block evaluation before strategy logic runs.")
})
