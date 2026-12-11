import { StrategyId } from "../domain/strategies/strategy-ids.js"
import { resolveAggressiveSellFillAllocations } from "../domain/strategies/aggressive/resolve-aggressive-sell-fill-allocations.js"
import nodeTest from "node:test"
import assert from "node:assert/strict"
import { Asset, CanonicalOrder, Commission, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { Portfolio } from "../domain/portfolio/portfolio.js"
import { RecoveryLedger } from "../domain/strategies/conservative/recovery-ledger.js"
import {
  applyAggressiveInventoryFill,
  createAggressiveSellAllocationFingerprint,
  getAggressiveInventorySnapshot,
} from "../domain/strategies/aggressive/aggressive-inventory-basis.js"
import { captureAggressiveGridAnchor, reconcileAggressiveGridRuntimeState, reserveAggressiveGridBuy } from "../domain/strategies/aggressive/aggressive-grid-runtime-state.js"
import { createPortfolioWorkflow } from "./create-portfolio-workflow.js"
import { createPortfolioCapabilities as createAggressivePortfolioCapabilities } from "./strategies/coin-grabber-aggressive/create-portfolio-capabilities.js"
import { createPortfolioCapabilities as createConservativePortfolioCapabilities } from "./strategies/coin-grabber-conservative/create-portfolio-capabilities.js"

const createMarket = () => {
  const baseAsset = new Asset({ id: "asset:BTC",
code: "BTC" })
  const quoteAsset = new Asset({ id: "asset:USDT",
code: "USDT" })
  return new Market({
    venue: "binance",
    symbol: "BTCUSDT",
    baseAsset,
    quoteAsset,
  })
}

const market = createMarket()
const feeAsset = new Asset({ id: "asset:BNB",
code: "BNB" })

const createFill = ({ tradeId, brokerOrderId = `broker-order-${tradeId}`, quantity, quoteQuantity, side = "BUY", price = "65000", commissions = [] }) => new Fill({
  tradeId,
  brokerOrderId,
  market,
  side,
  price: new Money({ amount: price,
asset: market.quoteAsset }),
  quantity: new Quantity({ amount: quantity,
asset: market.baseAsset }),
  quoteQuantity: new Money({ amount: quoteQuantity,
asset: market.quoteAsset }),
  commissions,
  commissionStatus: "COMPLETE",
})

const createWorkflow = (options = {}) => createPortfolioWorkflow({
  evaluateStrategy: () => ({ action: "NO_ACTION" }),
  logger: {},
  ...options,
  createPortfolioCapabilities: (capabilityOptions) => ({
    ...createConservativePortfolioCapabilities(capabilityOptions),
    ...createAggressivePortfolioCapabilities(capabilityOptions),
  }),
})

nodeTest("keeps the shared Portfolio workflow strategy-neutral until capabilities are composed", () => {
  const workflow = createPortfolioWorkflow({
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
    logger: {},
  })

  for (const capability of [
    "getRecoveryLedger",
    "updateTradingAccounting",
    "completeRecoveryCycle",
    "updateAggressiveTradingAccounting",
    "getAggressiveInventoryBasisLedger",
    "getAggressiveGridState",
    "transitionAggressiveGridState",
    "reconcileAggressiveGridBuyOrderTerminal",
    "reconcileAggressiveGridSellOrderTerminal",
  ]) {
    assert.equal(
      workflow[capability],
      undefined,
      `The shared Portfolio workflow must not own ${capability}.`,
    )
  }
})

nodeTest("validates shared Portfolio state and initial projections", () => {
  const evaluateStrategy = () => ({ action: "NO_ACTION" })
  const portfolio = new Portfolio()
  const recoveryLedgers = new Map()
  const sharedState = {
    portfolio,
    recoveryLedgers,
    updateQueue: Promise.resolve(),
  }

  assert.throws(
    () => createPortfolioWorkflow({ evaluateStrategy, sharedState: null }),
    /sharedState must be an account workflow state object/,
  )
  assert.throws(
    () => createPortfolioWorkflow({ evaluateStrategy, sharedState: {} }),
    /sharedState.portfolio must be a Portfolio/,
  )
  assert.throws(
    () => createPortfolioWorkflow({
      evaluateStrategy,
      sharedState: { portfolio },
    }),
    /sharedState.recoveryLedgers must be a Map/,
  )
  assert.throws(
    () => createPortfolioWorkflow({
      evaluateStrategy,
      sharedState: { portfolio, recoveryLedgers },
    }),
    /sharedState.updateQueue must be a Promise-like queue/,
  )
  assert.throws(
    () => createPortfolioWorkflow({
      evaluateStrategy,
      sharedState,
      initialPortfolio: new Portfolio(),
    }),
    /initialPortfolio must match sharedState.portfolio/,
  )
  assert.throws(
    () => createPortfolioWorkflow({
      evaluateStrategy,
      sharedState,
      initialRecoveryLedgers: new Map(),
    }),
    /initialRecoveryLedgers must match sharedState.recoveryLedgers/,
  )
  assert.throws(
    () => createPortfolioWorkflow({ evaluateStrategy, initialPortfolio: {} }),
    /initialPortfolio must be a Portfolio/,
  )
  assert.throws(
    () => createPortfolioWorkflow({ evaluateStrategy, initialRecoveryLedgers: [] }),
    /initialRecoveryLedgers must be a Map/,
  )
})

nodeTest("validates Portfolio capability and durable callback contracts", () => {
  const evaluateStrategy = () => ({ action: "NO_ACTION" })

  assert.throws(
    () => createPortfolioWorkflow({ evaluateStrategy, createPortfolioCapabilities: {} }),
    /createPortfolioCapabilities must be a function/,
  )
  assert.throws(
    () => createPortfolioWorkflow({ evaluateStrategy, onOperationalStateExecutionFill: {} }),
    /onOperationalStateExecutionFill must be a function/,
  )
  assert.throws(
    () => createPortfolioWorkflow({ evaluateStrategy, onOperationalStateRecoveryCycleCompleted: {} }),
    /onOperationalStateRecoveryCycleCompleted must be a function/,
  )
  assert.throws(
    () => createPortfolioWorkflow({
      evaluateStrategy,
      createPortfolioCapabilities: () => null,
    }),
    /createPortfolioCapabilities must return a capability object/,
  )
  assert.throws(
    () => createPortfolioWorkflow({
      evaluateStrategy,
      createPortfolioCapabilities: () => [],
    }),
    /createPortfolioCapabilities must return a capability object/,
  )
  assert.throws(
    () => createPortfolioWorkflow({
      evaluateStrategy,
      createPortfolioCapabilities: () => () => undefined,
    }),
    /createPortfolioCapabilities must return a capability object/,
  )
})

nodeTest("rejects contradictory third-asset identities at the shared commission collection port", () => {
  let collectThirdAssetCommissions
  createPortfolioWorkflow({
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
    createPortfolioCapabilities: (capabilityPorts) => {
      collectThirdAssetCommissions = capabilityPorts.collectThirdAssetCommissions
      return {}
    },
  })

  const contradictoryAsset = new Asset({
    id: feeAsset.id,
    code: "BNB-ALIAS",
  })
  const fill = createFill({
    tradeId: "contradictory-commission-identity",
    quantity: "1",
    quoteQuantity: "65000",
    commissions: [
      new Commission({
        amount: new Money({ amount: "0.001", asset: feeAsset }),
        quoteValue: new Money({ amount: "0.1", asset: market.quoteAsset }),
      }),
      new Commission({
        amount: new Money({ amount: "0.001", asset: contradictoryAsset }),
        quoteValue: new Money({ amount: "0.1", asset: market.quoteAsset }),
      }),
    ],
  })

  const result = collectThirdAssetCommissions({ fill })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /contradictory asset codes/)
})

const createFilledSellOrder = ({
  clientOrderId = "completed-recovery-sell",
  brokerOrderId = "broker-completed-recovery-sell",
} = {}) => new CanonicalOrder({
  clientOrderId,
  brokerOrderId,
  market,
  side: "SELL",
  type: "LIMIT",
  limitPrice: new Money({ amount: "130005",
asset: market.quoteAsset }),
  originalQuantity: new Quantity({ amount: "1",
asset: market.baseAsset }),
  executedQuantity: new Quantity({ amount: "1",
asset: market.baseAsset }),
  status: "FILLED",
  createdAt: 1,
  acknowledgedAt: 1,
  updatedAt: 2,
  completedAt: 2,
})

const test = (...args) => {
  const [name, ...testArgs] = args
  return nodeTest(`[create-portfolio-workflow.test.js] ${  name}`, ...testArgs)
}

test("captures the third-asset baseline before applying the fill to Portfolio and RecoveryLedger", async () => {
  const baselineCalls = []
  const workflow = createWorkflow({
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
    logger: {},
    onCommissionAsset: async (asset) => {
      assert.equal(workflow.getPortfolio().getPosition({ marketId: market.id }), undefined)
      assert.equal(workflow.getRecoveryLedger({ marketId: market.id }), undefined)
      baselineCalls.push(asset)
      return { ok: true,
data: { sourceTime: 100 } }
    },
  })
  const fill = createFill({
    tradeId: "trade-third-fee",
    quantity: "0.01",
    quoteQuantity: "650",
    commissions: [new Commission({
      amount: new Money({ amount: "0.001",
asset: feeAsset }),
      quoteValue: new Money({ amount: "0.1",
asset: market.quoteAsset }),
    })],
  })

  const result = await workflow.updateTradingAccounting({ fill })

  assert.equal(result.ok, true)
  assert.deepEqual(baselineCalls, [{ assetId: feeAsset.id,
assetCode: feeAsset.code }])
  assert.equal(workflow.getPortfolio().getPosition({ marketId: market.id }).spent.amount, "650.1")
  assert.equal(workflow.getRecoveryLedger({ marketId: market.id }).buyCost, "650.1")
})

function createLiveThirdAssetBuyFillOne() {
  return createFill({
    tradeId: "live-third-fee-buy-1",
    quantity: "100",
    quoteQuantity: "10",
    commissions: [
      new Commission({
        amount: new Money({
          amount: "0.001",
          asset: feeAsset,
        }),
        quoteValue: new Money({
          amount: "0.02",
          asset: market.quoteAsset,
        }),
      }),
      new Commission({
        amount: new Money({
          amount: "0.002",
          asset: feeAsset,
        }),
        quoteValue: new Money({
          amount: "0.01",
          asset: market.quoteAsset,
        }),
      }),
    ],
  })
}

function createLiveThirdAssetBuyFillTwo() {
  return createFill({
    tradeId: "live-third-fee-buy-2",
    quantity: "50",
    quoteQuantity: "5",
    commissions: [
      new Commission({
        amount: new Money({
          amount: "0.002",
          asset: feeAsset,
        }),
        quoteValue: new Money({
          amount: "0.03",
          asset: market.quoteAsset,
        }),
      }),
    ],
  })
}

function createLiveThirdAssetSellFillOne() {
  return createFill({
    tradeId: "live-third-fee-sell-1",
    side: "SELL",
    quantity: "40",
    quoteQuantity: "4.4",
    commissions: [
      new Commission({
        amount: new Money({
          amount: "0.001",
          asset: feeAsset,
        }),
        quoteValue: new Money({
          amount: "0.02",
          asset: market.quoteAsset,
        }),
      }),
    ],
  })
}

function createLiveThirdAssetSellFillTwo() {
  return createFill({
    tradeId: "live-third-fee-sell-2",
    side: "SELL",
    quantity: "50",
    quoteQuantity: "5.5",
    commissions: [
      new Commission({
        amount: new Money({
          amount: "0.001",
          asset: feeAsset,
        }),
        quoteValue: new Money({
          amount: "0.01",
          asset: market.quoteAsset,
        }),
      }),
    ],
  })
}

test("keeps live third-asset BUY and SELL multi-fill accounting in parity", async () => {
  const baselineCalls = []
  const workflow = createWorkflow({
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
    logger: {},
    onCommissionAsset: async (asset) => {
      baselineCalls.push(asset)
      return {
        ok: true,
        data: {
          sourceTime: 100,
        },
      }
    },
  })
  const fills = [
    createLiveThirdAssetBuyFillOne(),
    createLiveThirdAssetBuyFillTwo(),
    createLiveThirdAssetSellFillOne(),
    createLiveThirdAssetSellFillTwo(),
  ]

  for (const fill of fills) {
    const result = await workflow.updateTradingAccounting({ fill })
    assert.equal(result.ok, true, result.errors?.[0]?.message)
    assert.equal(result.data.applied, true)
  }

  const position = workflow.getPortfolio().getPosition({ marketId: market.id })
  const ledger = workflow.getRecoveryLedger({ marketId: market.id })
  assert.equal(position.baseQuantity.amount, "60")
  assert.equal(position.spent.amount, "15.06")
  assert.equal(position.quoteNetCashFlow.amount, "-5.19")
  assert.equal(ledger.buyCost, "15.06")
  assert.equal(ledger.netSellProceeds, "9.87")
  assert.equal(ledger.outstandingRecoveryAmount, "5.19")
  assert.equal(position.quoteNetCashFlow.amount, `-${ledger.outstandingRecoveryAmount}`)
  assert.deepEqual(baselineCalls, Array(4).fill({
    assetId: feeAsset.id,
    assetCode: feeAsset.code,
  }))
})

test("does not persist a commission baseline or mutate live accounting for contradictory fee identity", async () => {
  const contradictoryFeeAsset = new Asset({ id: feeAsset.id,
code: "BNB2" })
  const baselineCalls = []
  const workflow = createWorkflow({
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
    logger: {},
    onCommissionAsset: async (asset) => {
      baselineCalls.push(asset)
      return { ok: true,
data: { sourceTime: 100 } }
    },
  })
  const originalPortfolio = workflow.getPortfolio().value
  const result = await workflow.updateTradingAccounting({
    fill: createFill({
      tradeId: "live-contradictory-third-fee",
      quantity: "0.01",
      quoteQuantity: "650",
      commissions: [
        new Commission({
          amount: new Money({ amount: "0.001",
asset: feeAsset }),
          quoteValue: new Money({ amount: "0.1",
asset: market.quoteAsset }),
        }),
        new Commission({
          amount: new Money({ amount: "0.001",
asset: contradictoryFeeAsset }),
          quoteValue: new Money({ amount: "0.1",
asset: market.quoteAsset }),
        }),
      ],
    }),
  })

  assert.equal(result.ok, false)
  assert.deepEqual(baselineCalls, [])
  assert.deepEqual(workflow.getPortfolio().value, originalPortfolio)
  assert.equal(workflow.getRecoveryLedger({ marketId: market.id }), undefined)
})

test("accounts a valid fill when optional third-asset baseline persistence fails and warns that audit will fail closed", async () => {
  const warnings = []
  const workflow = createWorkflow({
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
    logger: { warning: (entry) => warnings.push(entry) },
    onCommissionAsset: async () => {
      throw new Error("PREFLIGHT fee-asset baseline is unavailable")
    },
  })
  const fill = createFill({
    tradeId: "trade-third-fee-baseline-failure",
    quantity: "0.01",
    quoteQuantity: "650",
    commissions: [new Commission({
      amount: new Money({ amount: "0.001",
asset: feeAsset }),
      quoteValue: new Money({ amount: "0.1",
asset: market.quoteAsset }),
    })],
  })

  const result = await workflow.updateTradingAccounting({ fill })

  assert.equal(result.ok, true)
  assert.equal(workflow.getPortfolio().getPosition({ marketId: market.id }).spent.amount, "650.1")
  assert.equal(workflow.getRecoveryLedger({ marketId: market.id }).buyCost, "650.1")
  assert.equal(warnings.length, 1)
  assert.match(warnings[0].message, /account reconciliation will fail closed/)
})

test("serializes concurrent canonical fills and commits both accounting projections", async () => {
  const workflow = createWorkflow()
  const firstFill = createFill({ tradeId: "trade-1",
quantity: "0.01",
quoteQuantity: "650" })
  const secondFill = createFill({ tradeId: "trade-2",
quantity: "0.02",
quoteQuantity: "1300" })

  const [firstResult, secondResult] = await Promise.all([
    workflow.updateTradingAccounting({ fill: firstFill }),
    workflow.updateTradingAccounting({ fill: secondFill }),
  ])

  assert.equal(firstResult.ok, true, "The first canonical fill must commit successfully.")
  assert.equal(secondResult.ok, true, "The concurrent second canonical fill must commit after the first.")
  assert.equal(
    workflow.getPortfolio().getPosition({ marketId: market.id }).baseQuantity.amount,
    "0.03",
    "Both serialized BUY fills must be reflected in the active BTC position.",
  )
  assert.equal(
    workflow.getPortfolio().getPosition({ marketId: market.id }).spent.amount,
    "1950",
    "Portfolio cost basis must include the exact quote value of both canonical fills.",
  )
})

test("does not account the same canonical fill twice when deliveries overlap", async () => {
  const workflow = createWorkflow()
  const canonicalFill = createFill({ tradeId: "duplicate-trade",
quantity: "0.01",
quoteQuantity: "650" })

  const [firstResult, duplicateResult] = await Promise.all([
    workflow.updateTradingAccounting({ fill: canonicalFill }),
    workflow.updateTradingAccounting({ fill: canonicalFill }),
  ])

  assert.equal(firstResult.ok, true, "The first delivery of a canonical fill must be accepted.")
  assert.equal(duplicateResult.ok, true, "An identical replay must be reported as a successful idempotent result.")
  assert.equal(duplicateResult.data.duplicate, true, "The replay result must explicitly identify duplicate delivery.")
  assert.equal(
    workflow.getPortfolio().getPosition({ marketId: market.id }).baseQuantity.amount,
    "0.01",
    "An identical duplicate delivery must not increase the active BTC quantity a second time.",
  )
})

test("rejects non-canonical fill input without mutating Portfolio state", async () => {
  const workflow = createWorkflow()

  const result = await workflow.updateTradingAccounting({ fill: { tradeId: "untrusted-event" } })

  assert.equal(result.ok, false, "Accounting must reject a plain event object instead of treating it as a canonical Fill.")
  assert.ok(result.errors?.[0] instanceof TypeError, "The rejected input must expose the canonical-Fill contract violation in the normalized errors array.")
  assert.equal(
    workflow.getPortfolio().positions.length,
    0,
    "Rejecting a non-canonical event must leave the Portfolio unchanged.",
  )
})



test("leaves both accounting projections unchanged when recovery ledger reset fails", async () => {
  const buyFill = createFill({
    tradeId: "recovery-reset-buy",
    quantity: "2",
    quoteQuantity: "130000",
  })
  const sellFill = createFill({
    tradeId: "recovery-reset-sell",
    quantity: "1",
    quoteQuantity: "130005",
    side: "SELL",
    price: "130005",
  })

  const initialPortfolio = new Portfolio()
    .applyFill({ fill: buyFill,
strategyId: StrategyId.COIN_GRABBER }).portfolio
    .applyFill({ fill: sellFill,
strategyId: StrategyId.COIN_GRABBER }).portfolio
  const baseLedger = RecoveryLedger.empty({ market })
    .applyFill({ fill: buyFill,
strategyId: StrategyId.COIN_GRABBER }).ledger
    .applyFill({ fill: sellFill,
strategyId: StrategyId.COIN_GRABBER }).ledger

  class FailingResetRecoveryLedger extends RecoveryLedger {
    resetCycle() {
      throw new Error("recovery ledger reset failed")
    }
  }

  const failingLedger = new FailingResetRecoveryLedger({
    market,
    buyCost: baseLedger.buyCost,
    netSellProceeds: baseLedger.netSellProceeds,
    appliedFillIds: baseLedger.appliedFillIds,
    appliedFillFingerprints: baseLedger.appliedFillFingerprints,
  })
  const workflow = createWorkflow({
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
    logger: {},
    initialPortfolio,
    initialRecoveryLedgers: new Map([[market.id, failingLedger]]),
  })
  const initialPortfolioValue = initialPortfolio.value
  const initialLedgerValue = failingLedger.value

  const result = await workflow.completeRecoveryCycle({
    marketId: market.id,
    keepQuantity: "1",
    minProfit: "5",
    sellOrder: createFilledSellOrder({ clientOrderId: "reset-failure-sell" }),
  })

  assert.equal(result.ok, false, "A failed RecoveryLedger reset must reject recovery-cycle completion.")
  assert.match(result.errors[0].message, /recovery ledger reset failed/, "The result must preserve the actual failed transition.")
  assert.equal(workflow.getPortfolio(), initialPortfolio, "A failed ledger reset must not commit the staged free-inventory allocation or cost-basis reset.")
  assert.deepEqual(workflow.getPortfolio().value, initialPortfolioValue, "The complete Portfolio projection must remain unchanged after failed cycle completion.")
  assert.equal(workflow.getRecoveryLedger({ marketId: market.id }), failingLedger, "A failed cycle reset must preserve the original RecoveryLedger projection.")
  assert.deepEqual(workflow.getRecoveryLedger({ marketId: market.id }).value, initialLedgerValue, "The complete RecoveryLedger projection must remain unchanged after failed cycle completion.")

  const unchangedPosition = workflow.getPortfolio().getPosition({ marketId: market.id })
  assert.equal(unchangedPosition.baseQuantity.amount, "1", "The active base inventory must remain available after a failed cycle reset.")
  assert.equal(unchangedPosition.freeBaseQuantity.amount, "0", "Retained inventory must not be allocated when the paired ledger reset fails.")
  assert.equal(unchangedPosition.spent.amount, "130000", "The original recovery cost basis must not be cleared when the paired ledger reset fails.")
})

test("logs Portfolio Stats for each applied BUY or SELL fill that changes inventory quantity", async () => {
  const infoLogs = []
  const workflow = createWorkflow({
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
    logger: { info: (entry) => { infoLogs.push(entry) } },
  })

  const firstPartialBuyFill = createFill({ tradeId: "stats-buy-1",
quantity: "0.004",
quoteQuantity: "260" })
  const secondPartialBuyFill = createFill({ tradeId: "stats-buy-2",
quantity: "0.006",
quoteQuantity: "390" })
  const firstBuyResult = await workflow.updateTradingAccounting({ fill: firstPartialBuyFill })
  const secondBuyResult = await workflow.updateTradingAccounting({ fill: secondPartialBuyFill })

  assert.equal(firstBuyResult.ok, true, "The first confirmed partial BUY fill must update the portfolio before its stats are logged.")
  assert.equal(secondBuyResult.ok, true, "The second confirmed partial BUY fill must update the portfolio before its stats are logged.")
  assert.equal(infoLogs.length, 2, "Each distinct applied partial BUY fill that changes inventory must produce one Portfolio Stats snapshot.")
  assert.equal(infoLogs[0].message, "Portfolio Stats", "The first inventory snapshot must use the concise Portfolio Stats heading.")
  assert.equal(infoLogs[0].symbol, "BTCUSDT", "The Portfolio Stats snapshot must identify the market whose fill changed inventory.")
  assert.deepEqual(infoLogs[0].inventory, {
    activeBaseQuantity: "0.004 BTC",
    freeBaseQuantity: "0 BTC",
    totalBaseQuantity: "0.004 BTC",
  }, "The first partial BUY snapshot must distinguish active, free, and total BTC inventory.")
  assert.deepEqual(infoLogs[1].inventory, {
    activeBaseQuantity: "0.01 BTC",
    freeBaseQuantity: "0 BTC",
    totalBaseQuantity: "0.01 BTC",
  }, "The second partial BUY snapshot must show the cumulative active and total BTC inventory.")
  assert.deepEqual(infoLogs[1].accounting, {
    spent: "650 USDT",
    quoteNetCashFlow: "-650 USDT",
  }, "The BUY snapshot must report only quote-currency accounting values exposed by Portfolio.")

  const duplicateBuyResult = await workflow.updateTradingAccounting({ fill: secondPartialBuyFill })
  assert.equal(duplicateBuyResult.data.duplicate, true, "An identical replay of the latest BUY fill must be recognized as a duplicate.")
  assert.equal(infoLogs.length, 2, "A duplicate BUY fill must not emit another Portfolio Stats snapshot.")

  const partialSellFill = createFill({
    tradeId: "stats-sell-1",
    quantity: "0.004",
    quoteQuantity: "300",
    side: "SELL",
  })
  const sellResult = await workflow.updateTradingAccounting({ fill: partialSellFill })

  assert.equal(sellResult.ok, true, "A confirmed partial SELL fill must update the portfolio before its stats are logged.")
  assert.equal(infoLogs.length, 3, "A distinct applied partial SELL fill that changes inventory must produce one Portfolio Stats snapshot.")
  assert.deepEqual(infoLogs[2].inventory, {
    activeBaseQuantity: "0.006 BTC",
    freeBaseQuantity: "0 BTC",
    totalBaseQuantity: "0.006 BTC",
  }, "The SELL snapshot must show the reduced active and total BTC inventory.")
  assert.deepEqual(infoLogs[2].accounting, {
    spent: "650 USDT",
    quoteNetCashFlow: "-350 USDT",
  }, "The SELL snapshot must show only the updated Portfolio accounting values.")
})


test("logs Portfolio Stats when recovery completion changes Portfolio accounting without changing total inventory", async () => {
  const infoLogs = []
  const buyFill = createFill({ tradeId: "stats-cycle-buy",
quantity: "2",
quoteQuantity: "130000" })
  const sellFill = createFill({
    tradeId: "stats-cycle-sell",
    quantity: "1",
    quoteQuantity: "130005",
    side: "SELL",
    price: "130005",
  })
  const initialPortfolio = new Portfolio()
    .applyFill({ fill: buyFill,
strategyId: StrategyId.COIN_GRABBER }).portfolio
    .applyFill({ fill: sellFill,
strategyId: StrategyId.COIN_GRABBER }).portfolio
  const initialLedger = RecoveryLedger.empty({ market })
    .applyFill({ fill: buyFill,
strategyId: StrategyId.COIN_GRABBER }).ledger
    .applyFill({ fill: sellFill,
strategyId: StrategyId.COIN_GRABBER }).ledger
  const workflow = createWorkflow({
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
    logger: { info: (entry) => { infoLogs.push(entry) } },
    initialPortfolio,
    initialRecoveryLedgers: new Map([[market.id, initialLedger]]),
  })

  const result = await workflow.completeRecoveryCycle({
    marketId: market.id,
    keepQuantity: "1",
    minProfit: "5",
    sellOrder: createFilledSellOrder({ clientOrderId: "stats-completion-sell" }),
  })

  assert.equal(result.ok, true, "A fully filled and profitable recovery SELL must complete its eligible recovery cycle.")
  assert.equal(result.data.eligible, true, "The completion result must confirm that the cycle is eligible for reset.")
  assert.equal(infoLogs.length, 1, "Resetting Portfolio spent must emit stats even when total inventory stays unchanged.")
  assert.deepEqual(infoLogs[0].inventory, {
    activeBaseQuantity: "0 BTC",
    freeBaseQuantity: "1 BTC",
    totalBaseQuantity: "1 BTC",
  }, "Completion stats must show the full retained inventory after active recovery quantity is cleared.")
  assert.deepEqual(infoLogs[0].accounting, {
    spent: "0 USDT",
    quoteNetCashFlow: "5 USDT",
  }, "Completion stats must show the reset cost basis and preserved realized quote cash flow.")
})


test("persists a non-completed full-SELL outcome before returning and leaves accounting projections unchanged", async () => {
  const buyFill = createFill({ tradeId: "not-completed-buy",
quantity: "2",
quoteQuantity: "130000" })
  const sellFill = createFill({
    tradeId: "not-completed-sell",
    quantity: "1",
    quoteQuantity: "130005",
    side: "SELL",
    price: "130005",
  })
  const initialPortfolio = new Portfolio()
    .applyFill({ fill: buyFill,
strategyId: StrategyId.COIN_GRABBER }).portfolio
    .applyFill({ fill: sellFill,
strategyId: StrategyId.COIN_GRABBER }).portfolio
  const initialLedger = RecoveryLedger.empty({ market })
    .applyFill({ fill: buyFill,
strategyId: StrategyId.COIN_GRABBER }).ledger
    .applyFill({ fill: sellFill,
strategyId: StrategyId.COIN_GRABBER }).ledger
  const sellOrder = createFilledSellOrder({
    clientOrderId: "harvester-sell-not-completed",
    brokerOrderId: "broker-sell-not-completed",
  })
  const calls = []
  const workflow = createWorkflow({
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
    logger: {},
    initialPortfolio,
    initialRecoveryLedgers: new Map([[market.id, initialLedger]]),
    onOperationalStateRecoveryCycleNotCompleted: async (input) => {
      calls.push(input)
      return { ok: true,
data: { durable: true } }
    },
  })

  const result = await workflow.completeRecoveryCycle({
    marketId: market.id,
    keepQuantity: "0.5",
    minProfit: "5",
    sellOrder,
  })

  assert.equal(result.ok, true, "A terminal SELL with residual sellable inventory must return a durable non-completion result.")
  assert.equal(result.data.eligible, false, "Residual sellable inventory must keep the recovery cycle open.")
  assert.equal(result.data.reason, "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH", "The cycle must identify the exact residual sell-through reason.")
  assert.equal(calls.length, 1, "Every fully filled SELL must durably record its explicit non-completion outcome.")
  assert.equal(calls[0].sellOrder, sellOrder, "The outcome must be tied to the exact terminal SELL order.")
  assert.equal(calls[0].recoveryLedger, initialLedger, "The durable non-completion fact must reference the unchanged RecoveryLedger.")
  assert.equal(calls[0].position, initialPortfolio.getPosition({ marketId: market.id }), "The durable non-completion fact must reference the unchanged Position.")
  assert.equal(workflow.getPortfolio(), initialPortfolio, "A non-completed cycle must not allocate free inventory or reset basis.")
  assert.equal(workflow.getRecoveryLedger({ marketId: market.id }), initialLedger, "A non-completed recovery cycle must preserve its original RecoveryLedger.")
})

test("does not return a non-completed cycle when its durable outcome was not committed", async () => {
  const buyFill = createFill({ tradeId: "not-completed-failure-buy",
quantity: "2",
quoteQuantity: "130000" })
  const sellFill = createFill({
    tradeId: "not-completed-failure-sell",
    quantity: "1",
    quoteQuantity: "130005",
    side: "SELL",
    price: "130005",
  })
  const initialPortfolio = new Portfolio()
    .applyFill({ fill: buyFill,
strategyId: StrategyId.COIN_GRABBER }).portfolio
    .applyFill({ fill: sellFill,
strategyId: StrategyId.COIN_GRABBER }).portfolio
  const initialLedger = RecoveryLedger.empty({ market })
    .applyFill({ fill: buyFill,
strategyId: StrategyId.COIN_GRABBER }).ledger
    .applyFill({ fill: sellFill,
strategyId: StrategyId.COIN_GRABBER }).ledger
  const workflow = createWorkflow({
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
    logger: {},
    initialPortfolio,
    initialRecoveryLedgers: new Map([[market.id, initialLedger]]),
    onOperationalStateRecoveryCycleNotCompleted: async () => ({
      ok: false,
      errors: [new Error("cycle outcome manifest was not committed")],
    }),
  })

  const result = await workflow.completeRecoveryCycle({
    marketId: market.id,
    keepQuantity: "0.5",
    minProfit: "5",
    sellOrder: createFilledSellOrder({ clientOrderId: "sell-failed",
brokerOrderId: "broker-failed" }),
  })

  assert.equal(result.ok, false, "A missing durable non-completion outcome must block the next strategy action.")
  assert.match(result.errors[0].message, /manifest was not committed/, "The failure must preserve the durable manifest-commit error.")
  assert.equal(workflow.getPortfolio(), initialPortfolio, "A failed durable non-completion fact must not publish a Portfolio transition.")
  assert.equal(workflow.getRecoveryLedger({ marketId: market.id }), initialLedger, "A failed durable non-completion fact must not publish a RecoveryLedger transition.")
})

test("binds a durable completed-cycle outcome to the exact fully filled SELL order before committing the reset", async () => {
  const buyFill = createFill({ tradeId: "completed-order-buy",
quantity: "2",
quoteQuantity: "130000" })
  const sellFill = createFill({
    tradeId: "completed-order-sell",
    quantity: "1",
    quoteQuantity: "130005",
    side: "SELL",
    price: "130005",
  })
  const initialPortfolio = new Portfolio()
    .applyFill({ fill: buyFill,
strategyId: StrategyId.COIN_GRABBER }).portfolio
    .applyFill({ fill: sellFill,
strategyId: StrategyId.COIN_GRABBER }).portfolio
  const initialLedger = RecoveryLedger.empty({ market })
    .applyFill({ fill: buyFill,
strategyId: StrategyId.COIN_GRABBER }).ledger
    .applyFill({ fill: sellFill,
strategyId: StrategyId.COIN_GRABBER }).ledger
  const sellOrder = createFilledSellOrder({
    clientOrderId: "harvester-sell-completed",
    brokerOrderId: "broker-sell-completed",
  })
  let durableInput
  const workflow = createWorkflow({
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
    logger: {},
    initialPortfolio,
    initialRecoveryLedgers: new Map([[market.id, initialLedger]]),
    onOperationalStateRecoveryCycleCompleted: async (input) => {
      durableInput = input
      assert.equal(workflow.getPortfolio(), initialPortfolio, "The durable fact must commit before either accounting projection is reset.")
      assert.equal(workflow.getRecoveryLedger({ marketId: market.id }), initialLedger, "The RecoveryLedger reset must remain unpublished until the completed-cycle fact is durable.")
      return { ok: true,
data: { durable: true } }
    },
  })

  const result = await workflow.completeRecoveryCycle({
    marketId: market.id,
    keepQuantity: "1",
    minProfit: "5",
    sellOrder,
  })

  assert.equal(result.ok, true, "A canonical terminal SELL with eligible economics must commit the recovery-cycle outcome successfully.")
  assert.equal(durableInput.sellOrder, sellOrder, "The completion fact must identify the exact terminal SELL.")
})


test("does not complete or reset a recovery cycle without a canonical fully filled terminal SELL", async () => {
  const buyFill = createFill({
    tradeId: "missing-terminal-sell-buy",
    quantity: "2",
    quoteQuantity: "130000",
  })
  const sellFill = createFill({
    tradeId: "missing-terminal-sell-accounting-fill",
    quantity: "1",
    quoteQuantity: "130005",
    side: "SELL",
    price: "130005",
  })
  const initialPortfolio = new Portfolio()
    .applyFill({ fill: buyFill,
strategyId: StrategyId.COIN_GRABBER }).portfolio
    .applyFill({ fill: sellFill,
strategyId: StrategyId.COIN_GRABBER }).portfolio
  const initialLedger = RecoveryLedger.empty({ market })
    .applyFill({ fill: buyFill,
strategyId: StrategyId.COIN_GRABBER }).ledger
    .applyFill({ fill: sellFill,
strategyId: StrategyId.COIN_GRABBER }).ledger
  const workflow = createWorkflow({
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
    logger: {},
    initialPortfolio,
    initialRecoveryLedgers: new Map([[market.id, initialLedger]]),
  })

  const result = await workflow.completeRecoveryCycle({
    marketId: market.id,
    keepQuantity: "1",
    minProfit: "5",
  })

  assert.equal(
    result.ok,
    false,
    "Economic profitability alone must not authorize a recovery-cycle reset without terminal SELL evidence.",
  )
  assert.match(
    result.errors[0].message,
    /canonical fully filled terminal SELL/,
    "The failure must identify the missing terminal-order contract.",
  )
  assert.equal(workflow.getPortfolio(), initialPortfolio, "Missing terminal SELL evidence must not reset Portfolio.")
  assert.equal(workflow.getRecoveryLedger({ marketId: market.id }), initialLedger, "Missing terminal SELL evidence must not reset RecoveryLedger.")
})


function createSerializedRecoveryCompletionFixture() {
  const buyFill = createFill({
    tradeId: "serialized-cycle-buy",
    quantity: "2",
    quoteQuantity: "130000",
  })
  const sellFill = createFill({
    tradeId: "serialized-cycle-sell",
    quantity: "1",
    quoteQuantity: "130005",
    side: "SELL",
    price: "130005",
  })
  const additionalBuyFill = createFill({
    tradeId: "serialized-cycle-additional-buy",
    quantity: "0.5",
    quoteQuantity: "65000",
    price: "130000",
  })
  const initialPortfolio = new Portfolio()
    .applyFill({ fill: buyFill, 
      strategyId: StrategyId.COIN_GRABBER }).portfolio
    .applyFill({ fill: sellFill, 
      strategyId: StrategyId.COIN_GRABBER }).portfolio
  const initialLedger = RecoveryLedger.empty({ market })
    .applyFill({ fill: buyFill, 
      strategyId: StrategyId.COIN_GRABBER }).ledger
    .applyFill({ fill: sellFill, 
      strategyId: StrategyId.COIN_GRABBER }).ledger
  let releaseDurableFill
  let markDurableFillStarted
  const durableFillStarted = new Promise((resolve) => { markDurableFillStarted = resolve })
  const durableFillGate = new Promise((resolve) => { releaseDurableFill = resolve })
  const completionCalls = []
  const workflow = createWorkflow({
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
    logger: {},
    initialPortfolio,
    initialRecoveryLedgers: new Map([[market.id, initialLedger]]),
    onOperationalStateExecutionFill: async ({ fill: received }) => {
      assert.equal(received, additionalBuyFill, "The serialization test must hold the durable barrier for the exact concurrent BUY fill.")
      markDurableFillStarted()
      await durableFillGate
      return { ok: true, 
        data: { durable: true } }
    },
    onOperationalStateRecoveryCycleCompleted: async (input) => {
      completionCalls.push(input)
      return { ok: true, 
        data: { durable: true } }
    },
  })
  return { workflow, 
    additionalBuyFill, 
    durableFillStarted, 
    releaseDurableFill, 
    completionCalls }
}

test("serializes recovery completion behind an in-flight durable fill", async () => {
  const {
    workflow,
    additionalBuyFill,
    durableFillStarted,
    releaseDurableFill,
    completionCalls,
  } = createSerializedRecoveryCompletionFixture()
  const fillPromise = workflow.updateTradingAccounting({ fill: additionalBuyFill })
  await durableFillStarted
  const completionPromise = workflow.completeRecoveryCycle({
    marketId: market.id,
    keepQuantity: "1",
    minProfit: "5",
    sellOrder: createFilledSellOrder({ clientOrderId: "serialized-cycle-terminal-sell" }),
  })

  releaseDurableFill()
  const [fillResult, completionResult] = await Promise.all([fillPromise, completionPromise])

  assert.equal(fillResult.ok, true, "The concurrent BUY fill must finish its durable accounting transition successfully.")
  assert.equal(completionResult.ok, true, "Recovery completion must finish after the queued BUY fill transition.")
  assert.equal(
    completionResult.data.eligible,
    false,
    "Completion must evaluate the state after the in-flight BUY fill has committed.",
  )
  assert.equal(
    completionResult.data.reason,
    "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY",
    "The newly committed active inventory must keep the recovery cycle open.",
  )
  assert.equal(completionCalls.length, 0, "A concurrent fill must prevent an outdated completed-cycle fact from being persisted.")
  const finalPosition = workflow.getPortfolio().getPosition({ marketId: market.id })
  assert.equal(finalPosition.baseQuantity.amount, "1.5", "The concurrent BUY fill must remain in active Position quantity after completion is evaluated.")
  assert.equal(finalPosition.spent.amount, "195000", "The concurrent BUY fill must remain included in the full recovery cost basis.")
  assert.equal(finalPosition.freeBaseQuantity.amount, "0", "No retained inventory may be allocated from a cycle invalidated by the queued BUY fill.")
  assert.equal(workflow.getRecoveryLedger({ marketId: market.id }).buyCost, "195000", "The RecoveryLedger cost must stay aligned with Portfolio after the serialized BUY fill.")
})

test("serializes GC and Conservative fills through one account Portfolio without cross-attribution", async () => {
  const workflow = createWorkflow()
  const gcFill = createFill({
    tradeId: "gc-shared-queue-buy",
    quantity: "0.02",
    quoteQuantity: "1300",
  })
  const conservativeFill = createFill({
    tradeId: "cg-shared-queue-buy",
    quantity: "0.03",
    quoteQuantity: "1950",
  })

  const [gcResult, conservativeResult] = await Promise.all([
    workflow.updateAggressiveTradingAccounting({
      fill: gcFill,
    }),
    workflow.updateTradingAccounting({
      fill: conservativeFill,
    }),
  ])

  assert.equal(gcResult.ok, true, gcResult.errors?.[0]?.message)
  assert.equal(conservativeResult.ok, true, conservativeResult.errors?.[0]?.message)
  assert.equal(workflow.getPortfolio().getPosition({
    marketId: market.id,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  }).baseQuantity.amount, "0.02")
  assert.equal(workflow.getPortfolio().getPosition({
    marketId: market.id,
    strategyId: StrategyId.COIN_GRABBER,
  }).baseQuantity.amount, "0.03")
  assert.equal(workflow.getRecoveryLedger({
    marketId: market.id,
  }).buyCost, "1950")
  assert.deepEqual(getAggressiveInventorySnapshot({
    ledger: workflow.getAggressiveInventoryBasisLedger({
      marketId: market.id,
    }),
    marketId: market.id,
  }).activeBaseQuantity, "0.02")
})


test("serializes immutable GC grid state transitions per account and isolates markets and workflows", async () => {
  const workflow = createWorkflow()
  const marketId = market.id
  const first = workflow.transitionAggressiveGridState({
    marketId,
    gridDepth: 3,
    transition: (state) => reconcileAggressiveGridRuntimeState({
      state,
      snapshot: {
        complete: true,
        buyReservations: [],
        activeLots: [],
      },
    }),
  })
  const second = workflow.transitionAggressiveGridState({
    marketId,
    gridDepth: 3,
    transition: (state) => captureAggressiveGridAnchor({
      state,
      gridAnchorPrice: "100",
    }),
  })
  await Promise.all([first, second])
  const anchored = workflow.getAggressiveGridState({
    marketId,
  })
  assert.equal(anchored.gridAnchorPrice, "100")
  const reserved = await workflow.transitionAggressiveGridState({
    marketId,
    gridDepth: 3,
    transition: (state) => reserveAggressiveGridBuy({
      state,
      reservation: {
        reservationId: "workflow-grid-buy",
        level: 1,
        quoteCommitment: "25",
      },
    }),
  })
  assert.equal(reserved.reservedQuote, "25")
  assert.deepEqual(reserved.occupiedLevels, [1])
  const otherMarket = await workflow.transitionAggressiveGridState({
    marketId: "market:ETHUSDT",
    gridDepth: 3,
    transition: (state) => state,
  })
  assert.equal(otherMarket.gridAnchorPrice, null)
  assert.equal(otherMarket.occupiedLevels.length, 0)
  assert.equal(createWorkflow().getAggressiveGridState({
    marketId,
  }), undefined)
})

test("rejects GC grid workflow transitions that return mutable or mismatched state", async () => {
  const workflow = createWorkflow()
  await assert.rejects(workflow.transitionAggressiveGridState({
    marketId: market.id,
    gridDepth: 3,
    transition: () => ({}),
  }), /immutable state/)
  await assert.rejects(workflow.transitionAggressiveGridState({
    marketId: market.id,
    gridDepth: 3,
    transition: () => Promise.resolve({}),
  }), /immutable state/)
  await assert.rejects(workflow.transitionAggressiveGridState({
    marketId: market.id,
    gridDepth: 3,
    transition: (state) => state,
  }).then(() => workflow.transitionAggressiveGridState({
    marketId: market.id,
    gridDepth: 4,
    transition: (state) => state,
  })), /gridDepth cannot change/)
  assert.throws(() => workflow.getAggressiveGridState({
    marketId: "",
  }), /requires marketId/)
})


function createAggressiveGridBuyOrder({ fill, clientOrderId, executedQuantity, status }) {
  return new CanonicalOrder({
    clientOrderId,
    brokerOrderId: fill.brokerOrderId,
    market,
    side: "BUY",
    type: "LIMIT",
    limitPrice: fill.price,
    originalQuantity: new Quantity({
      amount: "1",
      asset: market.baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: executedQuantity,
      asset: market.baseAsset,
    }),
    status,
    createdAt: 1,
    acknowledgedAt: 1,
    updatedAt: 2,
    ...(status === "FILLED" ? { completedAt: 2 } : {}),
  })
}

function createAggressiveGridSellOrder({ fill, clientOrderId, executedQuantity, status } = {}) {
  return new CanonicalOrder({
    clientOrderId,
    brokerOrderId: fill.brokerOrderId,
    market,
    side: "SELL",
    type: "LIMIT",
    limitPrice: fill.price,
    originalQuantity: new Quantity({
      amount: "0.5",
      asset: market.baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: executedQuantity,
      asset: market.baseAsset,
    }),
    status,
    createdAt: 1,
    acknowledgedAt: 1,
    updatedAt: 2,
    ...(status === "FILLED" ? { completedAt: 2 } : {}),
  })
}

async function createReservedAggressiveGridWorkflow({
  reservationId = "gc-grid-buy-reservation",
  quoteCommitment = "21",
  sharedState,
} = {}) {
  const workflow = createWorkflow({ sharedState })
  await workflow.transitionAggressiveGridState({
    marketId: market.id,
    gridDepth: 3,
    transition: (state) => reconcileAggressiveGridRuntimeState({
      state,
      snapshot: {
        complete: true,
        buyReservations: [],
        activeLots: [],
      },
    }),
  })
  await workflow.transitionAggressiveGridState({
    marketId: market.id,
    gridDepth: 3,
    transition: (state) => captureAggressiveGridAnchor({
      state,
      gridAnchorPrice: "100",
    }),
  })
  await workflow.transitionAggressiveGridState({
    marketId: market.id,
    gridDepth: 3,
    transition: (state) => reserveAggressiveGridBuy({
      state,
      reservation: {
        reservationId,
        level: 1,
        quoteCommitment,
      },
    }),
  })
  return {
    workflow,
    ownership: {
      clientOrderId: reservationId,
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      positionId: `${StrategyId.COIN_GRABBER_AGGRESSIVE}:${market.id}`,
      purpose: "GRID_BUY",
    },
  }
}

async function applyAggressiveGridBuyFill({
  workflow,
  ownership,
  tradeId,
  quantity,
  quoteQuantity,
  executedQuantity,
  status,
  commissionQuoteValue = "0",
} = {}) {
  const commissions = commissionQuoteValue === "0" ? [] : [new Commission({
    amount: new Money({
      amount: "0.001",
      asset: feeAsset,
    }),
    quoteValue: new Money({
      amount: commissionQuoteValue,
      asset: market.quoteAsset,
    }),
  })]
  const fill = createFill({
    tradeId,
    brokerOrderId: "broker-gc-grid-partial",
    quantity,
    quoteQuantity,
    commissions,
  })
  const order = createAggressiveGridBuyOrder({
    fill,
    clientOrderId: ownership.clientOrderId,
    executedQuantity,
    status,
  })
  const result = await workflow.updateAggressiveTradingAccounting({
    fill,
    order,
    ownership,
  })
  return {
    fill,
    order,
    result,
  }
}

async function createAggressiveGridPartialFillFixture() {
  const { workflow, ownership } = await createReservedAggressiveGridWorkflow()
  const first = await applyAggressiveGridBuyFill({
    workflow,
    ownership,
    tradeId: "gc-grid-partial-1",
    quantity: "0.5",
    quoteQuantity: "10",
    executedQuantity: "0.5",
    status: "PARTIALLY_FILLED",
    commissionQuoteValue: "0.1",
  })
  const firstGridState = workflow.getAggressiveGridState({ marketId: market.id })
  const second = await applyAggressiveGridBuyFill({
    workflow,
    ownership,
    tradeId: "gc-grid-partial-2",
    quantity: "0.5",
    quoteQuantity: "10.2",
    executedQuantity: "1",
    status: "FILLED",
  })
  return {
    workflow,
    ownership,
    first,
    firstGridState,
    second,
    completedGridState: workflow.getAggressiveGridState({ marketId: market.id }),
  }
}

test("accounts partial GC grid BUY fills against the exact reservation and actual fee-inclusive quote cost", async () => {
  const fixture = await createAggressiveGridPartialFillFixture()
  const { workflow, ownership, first, firstGridState, second, completedGridState } = fixture
  assert.equal(first.result.ok, true, first.result.errors?.[0]?.message)
  assert.equal(firstGridState.buyReservations[0].status, "SUBMITTED")
  assert.equal(firstGridState.buyReservations[0].brokerOrderId, first.fill.brokerOrderId)
  assert.equal(firstGridState.buyReservations[0].quoteCommitment, "10.9")
  assert.equal(firstGridState.reservedQuote, "10.9")
  assert.equal(firstGridState.activeLots[0].lotId, first.fill.id)
  assert.equal(firstGridState.activeLots[0].remainingQuoteCommitmentAfterFill, "10.9")
  assert.equal(second.result.ok, true, second.result.errors?.[0]?.message)
  assert.equal(completedGridState.buyReservations[0].quoteCommitment, "0.7")
  assert.equal(completedGridState.activeLots.length, 2)
  assert.deepEqual(completedGridState.occupiedLevels, [1])

  const duplicate = await workflow.updateAggressiveTradingAccounting({
    fill: second.fill,
    order: second.order,
    ownership,
  })
  assert.equal(duplicate.ok, true, duplicate.errors?.[0]?.message)
  assert.equal(duplicate.data.duplicate, true)
  assert.equal(workflow.getAggressiveGridState({ marketId: market.id }), completedGridState)
  assert.equal(workflow.getPortfolio().getPosition({
    marketId: market.id,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  }).baseQuantity.amount, "1")

  const terminal = await workflow.reconcileAggressiveGridBuyOrderTerminal({
    order: second.order,
    ownership,
    canonicalFills: [first.fill, second.fill],
  })
  assert.equal(terminal.ok, true, terminal.errors?.[0]?.message)
  const terminalGridState = workflow.getAggressiveGridState({ marketId: market.id })
  assert.equal(terminalGridState.buyReservations.length, 0)
  assert.equal(terminalGridState.reservedQuote, "0")
  assert.deepEqual(terminalGridState.occupiedLevels, [1])
  assert.equal(terminalGridState.activeLots.length, 2)
  const replay = await workflow.reconcileAggressiveGridBuyOrderTerminal({
    order: second.order,
    ownership,
    canonicalFills: [first.fill, second.fill],
  })
  assert.equal(replay.ok, true, replay.errors?.[0]?.message)
})

test("rejects a GC grid BUY fill without its matching reservation before publishing accounting", async () => {
  const { workflow } = await createReservedAggressiveGridWorkflow()
  const fill = createFill({
    tradeId: "gc-grid-unreserved-fill",
    quantity: "0.5",
    quoteQuantity: "10",
  })
  const order = createAggressiveGridBuyOrder({
    fill,
    clientOrderId: "missing-grid-reservation",
    executedQuantity: "0.5",
    status: "PARTIALLY_FILLED",
  })

  const result = await workflow.updateAggressiveTradingAccounting({
    fill,
    order,
    ownership: {
      clientOrderId: order.clientOrderId,
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      positionId: `${StrategyId.COIN_GRABBER_AGGRESSIVE}:${market.id}`,
      purpose: "GRID_BUY",
    },
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /grid BUY fill does not match an active reservation/)
  assert.equal(workflow.getPortfolio().getPosition({
    marketId: market.id,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  }), undefined)
  assert.equal(workflow.getAggressiveInventoryBasisLedger({
    marketId: market.id,
  }), undefined)
})


test("does not release a GC BUY reservation when terminal fill history is incomplete", async () => {
  const { workflow, ownership } = await createReservedAggressiveGridWorkflow()
  const fill = createFill({
    tradeId: "gc-grid-incomplete-terminal",
    quantity: "0.5",
    quoteQuantity: "10",
  })
  const partialOrder = createAggressiveGridBuyOrder({
    fill,
    clientOrderId: ownership.clientOrderId,
    executedQuantity: "0.5",
    status: "PARTIALLY_FILLED",
  })
  const applied = await workflow.updateAggressiveTradingAccounting({
    fill,
    order: partialOrder,
    ownership,
  })
  assert.equal(applied.ok, true, applied.errors?.[0]?.message)
  const terminalOrder = createAggressiveGridBuyOrder({
    fill,
    clientOrderId: ownership.clientOrderId,
    executedQuantity: "1",
    status: "FILLED",
  })

  const terminal = await workflow.reconcileAggressiveGridBuyOrderTerminal({
    order: terminalOrder,
    ownership,
    canonicalFills: [fill],
  })

  assert.equal(terminal.ok, false)
  assert.match(terminal.errors[0].message, /does not reconcile to canonical executed quantity/)
  const unchanged = workflow.getAggressiveGridState({
    marketId: market.id,
  })
  assert.equal(unchanged.buyReservations.length, 1)
  assert.equal(unchanged.reservedQuote, "11")
  assert.equal(unchanged.activeLots.length, 1)
})

test("releases a canceled GC BUY reservation after its partial fills are fully reconciled", async () => {
  const { workflow, ownership } = await createReservedAggressiveGridWorkflow()
  const fill = createFill({
    tradeId: "gc-grid-canceled-partial",
    quantity: "0.5",
    quoteQuantity: "10",
  })
  const partialOrder = createAggressiveGridBuyOrder({
    fill,
    clientOrderId: ownership.clientOrderId,
    executedQuantity: "0.5",
    status: "PARTIALLY_FILLED",
  })
  const applied = await workflow.updateAggressiveTradingAccounting({
    fill,
    order: partialOrder,
    ownership,
  })
  assert.equal(applied.ok, true, applied.errors?.[0]?.message)
  const canceledOrder = createAggressiveGridBuyOrder({
    fill,
    clientOrderId: ownership.clientOrderId,
    executedQuantity: "0.5",
    status: "CANCELED",
  })

  const terminal = await workflow.reconcileAggressiveGridBuyOrderTerminal({
    order: canceledOrder,
    ownership,
    canonicalFills: [fill],
  })

  assert.equal(terminal.ok, true, terminal.errors?.[0]?.message)
  const gridState = workflow.getAggressiveGridState({
    marketId: market.id,
  })
  assert.equal(gridState.buyReservations.length, 0)
  assert.equal(gridState.reservedQuote, "0")
  assert.deepEqual(gridState.occupiedLevels, [1])
  assert.equal(gridState.activeLots.length, 1)
})


async function createAccountedAggressiveGridBuyLot({ tradeId, sharedState } = {}) {
  const { workflow, ownership } = await createReservedAggressiveGridWorkflow({
    sharedState,
  })
  const buy = await applyAggressiveGridBuyFill({
    workflow,
    ownership,
    tradeId,
    quantity: "0.5",
    quoteQuantity: "10",
    executedQuantity: "0.5",
    status: "CANCELED",
  })
  assert.equal(buy.result.ok, true, buy.result.errors?.[0]?.message)
  const terminalBuy = await workflow.reconcileAggressiveGridBuyOrderTerminal({
    order: buy.order,
    ownership,
    canonicalFills: [buy.fill],
  })
  assert.equal(terminalBuy.ok, true, terminalBuy.errors?.[0]?.message)
  return {
    workflow,
    buy,
    sharedState,
  }
}

function createAggressiveGridSellOwnership({ buyFillId, clientOrderId } = {}) {
  return {
    clientOrderId,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    positionId: `${StrategyId.COIN_GRABBER_AGGRESSIVE}:${market.id}`,
    purpose: "GRID_SELL",
    inventoryLotId: buyFillId,
  }
}

async function createAggressiveGridSellExecutionFixture({
  buyTradeId,
  sellTradeId,
  sellBrokerOrderId,
  sellClientOrderId,
  quantity,
  quoteQuantity,
  executedQuantity,
  status,
  price,
  sharedState,
} = {}) {
  const { workflow, buy } = await createAccountedAggressiveGridBuyLot({
    tradeId: buyTradeId,
    sharedState,
  })
  const sellFill = createFill({
    tradeId: sellTradeId,
    brokerOrderId: sellBrokerOrderId,
    side: "SELL",
    quantity,
    quoteQuantity,
    price,
  })
  const sellOrder = createAggressiveGridSellOrder({
    fill: sellFill,
    clientOrderId: sellClientOrderId,
    executedQuantity,
    status,
  })
  const ownership = createAggressiveGridSellOwnership({
    buyFillId: buy.fill.id,
    clientOrderId: sellOrder.clientOrderId,
  })
  const accounting = await workflow.updateAggressiveTradingAccounting({
    fill: sellFill,
    order: sellOrder,
    ownership,
    allocations: resolveAggressiveSellFillAllocations({
      fill: sellFill,
      inventoryLotId: buy.fill.id,
    }),
  })
  assert.equal(accounting.ok, true, accounting.errors?.[0]?.message)
  return {
    workflow,
    buy,
    sellFill,
    sellOrder,
    ownership,
    sharedState,
  }
}

test("closes the originating GC grid lot only after complete terminal SELL fill reconciliation", async () => {
  const fixture = await createAggressiveGridSellExecutionFixture({
    buyTradeId: "gc-grid-sell-buy-1",
    sellTradeId: "gc-grid-sell-full-1",
    sellBrokerOrderId: "broker-grid-sell-full",
    sellClientOrderId: "gc-grid-sell-order-1",
    quantity: "0.5",
    quoteQuantity: "12",
    executedQuantity: "0.5",
    status: "FILLED",
    price: "24",
  })
  const terminal = await fixture.workflow.reconcileAggressiveGridSellOrderTerminal({
    order: fixture.sellOrder,
    ownership: fixture.ownership,
    canonicalFills: [fixture.sellFill],
  })

  assert.equal(terminal.ok, true, terminal.errors?.[0]?.message)
  assert.equal(terminal.data.lotClosed, true)
  assert.equal(terminal.data.remainingBaseQuantity, "0")
  const gridState = fixture.workflow.getAggressiveGridState({ marketId: market.id })
  assert.equal(gridState.activeLots.length, 0)
  assert.deepEqual(gridState.occupiedLevels, [])
})

test("replays identical GC grid SELL terminal history and rejects conflicting fill facts", async () => {
  const fixture = await createAggressiveGridSellExecutionFixture({
    buyTradeId: "gc-grid-sell-buy-replay",
    sellTradeId: "gc-grid-sell-replay-fill",
    sellBrokerOrderId: "broker-grid-sell-replay",
    sellClientOrderId: "gc-grid-sell-replay-order",
    quantity: "0.5",
    quoteQuantity: "12",
    executedQuantity: "0.5",
    status: "FILLED",
    price: "24",
  })
  const input = {
    order: fixture.sellOrder,
    ownership: fixture.ownership,
    canonicalFills: [fixture.sellFill],
  }
  const first = await fixture.workflow.reconcileAggressiveGridSellOrderTerminal(input)
  const replay = await fixture.workflow.reconcileAggressiveGridSellOrderTerminal(input)

  assert.equal(first.ok, true, first.errors?.[0]?.message)
  assert.equal(replay.ok, true, replay.errors?.[0]?.message)
  assert.equal(replay.data.lotClosed, true)
  const conflictingFill = createFill({
    tradeId: "gc-grid-sell-replay-fill",
    brokerOrderId: "broker-grid-sell-replay",
    side: "SELL",
    quantity: "0.5",
    quoteQuantity: "11",
    price: "22",
  })
  const conflict = await fixture.workflow.reconcileAggressiveGridSellOrderTerminal({
    ...input,
    canonicalFills: [conflictingFill],
  })
  assert.equal(conflict.ok, false)
  assert.match(conflict.errors[0].message, /conflicts with previously reconciled fill history/)
})

test("keeps a partially sold GC grid lot occupied after a canceled SELL is reconciled", async () => {
  const fixture = await createAggressiveGridSellExecutionFixture({
    buyTradeId: "gc-grid-sell-buy-2",
    sellTradeId: "gc-grid-sell-partial-1",
    sellBrokerOrderId: "broker-grid-sell-partial",
    sellClientOrderId: "gc-grid-sell-order-2",
    quantity: "0.2",
    quoteQuantity: "4.8",
    executedQuantity: "0.2",
    status: "CANCELED",
    price: "24",
  })
  const terminal = await fixture.workflow.reconcileAggressiveGridSellOrderTerminal({
    order: fixture.sellOrder,
    ownership: fixture.ownership,
    canonicalFills: [fixture.sellFill],
  })

  assert.equal(terminal.ok, true, terminal.errors?.[0]?.message)
  assert.equal(terminal.data.lotClosed, false)
  assert.equal(terminal.data.remainingBaseQuantity, "0.3")
  const gridState = fixture.workflow.getAggressiveGridState({ marketId: market.id })
  assert.equal(gridState.activeLots.length, 1)
  assert.deepEqual(gridState.occupiedLevels, [1])
})

test("rejects terminal GC SELL history applied with a different originating-lot allocation", async () => {
  const sharedState = {
    portfolio: new Portfolio(),
    recoveryLedgers: new Map(),
    aggressiveInventoryBasisLedgers: new Map(),
    aggressiveGridStates: new Map(),
    aggressiveGridTerminalOrders: new Map(),
    updateQueue: Promise.resolve(),
  }
  const fixture = await createAggressiveGridSellExecutionFixture({
    buyTradeId: "gc-grid-sell-allocation-buy",
    sellTradeId: "gc-grid-sell-allocation-fill",
    sellBrokerOrderId: "broker-grid-sell-allocation",
    sellClientOrderId: "gc-grid-sell-allocation-order",
    quantity: "0.5",
    quoteQuantity: "12",
    executedQuantity: "0.5",
    status: "FILLED",
    price: "24",
    sharedState,
  })
  const ledger = fixture.workflow.getAggressiveInventoryBasisLedger({
    marketId: market.id,
  })
  const conflictingAllocations = resolveAggressiveSellFillAllocations({
    fill: fixture.sellFill,
    inventoryLotId: "different-originating-buy-fill",
  })
  const conflictingFingerprint = createAggressiveSellAllocationFingerprint({
    allocations: conflictingAllocations,
  })
  sharedState.aggressiveInventoryBasisLedgers.set(market.id, {
    ...ledger,
    appliedFills: ledger.appliedFills.map((applied) =>
      applied.fillId === fixture.sellFill.id
        ? {
            ...applied,
            allocationFingerprint: conflictingFingerprint,
          }
        : applied),
  })

  const terminal = await fixture.workflow.reconcileAggressiveGridSellOrderTerminal({
    order: fixture.sellOrder,
    ownership: fixture.ownership,
    canonicalFills: [fixture.sellFill],
  })

  assert.equal(terminal.ok, false,
    "Terminal SELL reconciliation must reject a fill applied to a different originating BUY lot.")
  assert.match(terminal.errors[0].message, /not fully applied to its originating inventory basis/,
    "The rejection must identify the conflicting lot-level accounting allocation.")
  assert.equal(fixture.workflow.getAggressiveGridState({ marketId: market.id }).activeLots.length, 1,
    "A mismatched allocation fingerprint must not release the original grid lot.")
})

test("rejects GC terminal SELL history that omits an already-applied fill for the same broker order", async () => {
  const sharedState = {
    portfolio: new Portfolio(),
    recoveryLedgers: new Map(),
    aggressiveInventoryBasisLedgers: new Map(),
    aggressiveGridStates: new Map(),
    aggressiveGridTerminalOrders: new Map(),
    updateQueue: Promise.resolve(),
  }
  const fixture = await createAggressiveGridSellExecutionFixture({
    buyTradeId: "gc-grid-sell-omitted-buy",
    sellTradeId: "gc-grid-sell-omitted-first-fill",
    sellBrokerOrderId: "broker-grid-sell-omitted-history",
    sellClientOrderId: "gc-grid-sell-omitted-history-order",
    quantity: "0.2",
    quoteQuantity: "4.8",
    executedQuantity: "0.2",
    status: "CANCELED",
    price: "24",
    sharedState,
  })
  const omittedFill = createFill({
    tradeId: "gc-grid-sell-omitted-second-fill",
    brokerOrderId: fixture.sellOrder.brokerOrderId,
    side: "SELL",
    quantity: "0.1",
    quoteQuantity: "2.4",
    price: "24",
  })
  const ledger = fixture.workflow.getAggressiveInventoryBasisLedger({
    marketId: market.id,
  })
  const omittedAllocations = resolveAggressiveSellFillAllocations({
    fill: omittedFill,
    inventoryLotId: fixture.buy.fill.id,
  })
  const applied = applyAggressiveInventoryFill({
    ledger,
    fill: omittedFill,
    allocations: omittedAllocations,
  })
  sharedState.aggressiveInventoryBasisLedgers.set(market.id, applied.ledger)

  const terminal = await fixture.workflow.reconcileAggressiveGridSellOrderTerminal({
    order: fixture.sellOrder,
    ownership: fixture.ownership,
    canonicalFills: [fixture.sellFill],
  })

  assert.equal(terminal.ok, false,
    "Terminal SELL reconciliation must reject broker history that omits a fill already applied to the same order.")
  assert.match(terminal.errors[0].message, /does not include every applied execution/,
    "The rejection must identify incomplete canonical execution history.")
  assert.equal(fixture.workflow.getAggressiveGridState({ marketId: market.id }).activeLots.length, 1,
    "Incomplete terminal history must leave the originating grid lot occupied.")
})

test("rejects GC grid SELL terminal histories with wrong-order, unapplied or duplicate fills", async () => {
  const fixture = await createAggressiveGridSellExecutionFixture({
    buyTradeId: "gc-grid-sell-buy-invalid-history",
    sellTradeId: "gc-grid-sell-invalid-history",
    sellBrokerOrderId: "broker-grid-sell-invalid-history",
    sellClientOrderId: "gc-grid-sell-invalid-history-order",
    quantity: "0.5",
    quoteQuantity: "12",
    executedQuantity: "0.5",
    status: "FILLED",
    price: "24",
  })
  const wrongOrderFill = createFill({
    tradeId: "gc-grid-sell-wrong-order-fill",
    brokerOrderId: "different-broker-order",
    side: "SELL",
    quantity: "0.5",
    quoteQuantity: "12",
    price: "24",
  })
  const wrongOrder = await fixture.workflow.reconcileAggressiveGridSellOrderTerminal({
    order: fixture.sellOrder,
    ownership: fixture.ownership,
    canonicalFills: [wrongOrderFill],
  })
  assert.equal(wrongOrder.ok, false,
    "terminal SELL reconciliation must reject a fill belonging to another broker order")
  assert.match(wrongOrder.errors[0].message, /invalid or conflicting executions/,
    "wrong-order fill rejection must identify the invalid canonical execution")

  const unappliedFill = createFill({
    tradeId: "gc-grid-sell-unapplied-fill",
    brokerOrderId: fixture.sellOrder.brokerOrderId,
    side: "SELL",
    quantity: "0.5",
    quoteQuantity: "12",
    price: "24",
  })
  const unapplied = await fixture.workflow.reconcileAggressiveGridSellOrderTerminal({
    order: fixture.sellOrder,
    ownership: fixture.ownership,
    canonicalFills: [unappliedFill],
  })
  assert.equal(unapplied.ok, false,
    "terminal SELL reconciliation must not release a lot for a fill absent from the applied basis ledger")
  assert.match(unapplied.errors[0].message, /not fully applied/,
    "unapplied fill rejection must identify missing accounting application")

  const duplicate = await fixture.workflow.reconcileAggressiveGridSellOrderTerminal({
    order: fixture.sellOrder,
    ownership: fixture.ownership,
    canonicalFills: [fixture.sellFill, fixture.sellFill],
  })
  assert.equal(duplicate.ok, false,
    "duplicate canonical fill identities must not be counted twice toward terminal execution")
  assert.match(duplicate.errors[0].message, /invalid or conflicting executions/,
    "duplicate fill rejection must identify conflicting execution history")
  assert.equal(fixture.workflow.getAggressiveGridState({ marketId: market.id }).activeLots.length, 1,
    "rejected terminal histories must leave the originating BUY lot occupied")
})

test("retains GC grid lot occupancy when terminal SELL fill history is incomplete", async () => {
  const fixture = await createAggressiveGridSellExecutionFixture({
    buyTradeId: "gc-grid-sell-buy-3",
    sellTradeId: "gc-grid-sell-incomplete-1",
    sellBrokerOrderId: "broker-grid-sell-incomplete",
    sellClientOrderId: "gc-grid-sell-order-3",
    quantity: "0.2",
    quoteQuantity: "4.8",
    executedQuantity: "0.5",
    status: "FILLED",
    price: "24",
  })
  const terminal = await fixture.workflow.reconcileAggressiveGridSellOrderTerminal({
    order: fixture.sellOrder,
    ownership: fixture.ownership,
    canonicalFills: [fixture.sellFill],
  })

  assert.equal(terminal.ok, false)
  assert.match(terminal.errors[0].message, /does not reconcile to canonical executed quantity/)
  const gridState = fixture.workflow.getAggressiveGridState({ marketId: market.id })
  assert.equal(gridState.activeLots.length, 1)
  assert.deepEqual(gridState.occupiedLevels, [1])
})

nodeTest("validates shared Portfolio state and initial snapshots before composition", () => {
  const evaluateStrategy = () => ({ action: "NO_ACTION" })
  const createSharedState = () => ({
    portfolio: new Portfolio(),
    recoveryLedgers: new Map(),
    updateQueue: Promise.resolve(),
  })

  assert.throws(
    () => createPortfolioWorkflow({ evaluateStrategy, sharedState: null }),
    /sharedState must be an account workflow state object/,
  )
  assert.throws(
    () => createPortfolioWorkflow({
      evaluateStrategy,
      sharedState: { ...createSharedState(), portfolio: {} },
    }),
    /sharedState.portfolio must be a Portfolio/,
  )
  assert.throws(
    () => createPortfolioWorkflow({
      evaluateStrategy,
      sharedState: { ...createSharedState(), recoveryLedgers: [] },
    }),
    /sharedState.recoveryLedgers must be a Map/,
  )
  assert.throws(
    () => createPortfolioWorkflow({
      evaluateStrategy,
      sharedState: { ...createSharedState(), updateQueue: {} },
    }),
    /sharedState.updateQueue must be a Promise-like queue/,
  )

  const sharedState = createSharedState()
  assert.throws(
    () => createPortfolioWorkflow({
      evaluateStrategy,
      sharedState,
      initialPortfolio: new Portfolio(),
    }),
    /initialPortfolio must match sharedState.portfolio/,
  )
  assert.throws(
    () => createPortfolioWorkflow({
      evaluateStrategy,
      sharedState,
      initialRecoveryLedgers: new Map(),
    }),
    /initialRecoveryLedgers must match sharedState.recoveryLedgers/,
  )
  assert.throws(
    () => createPortfolioWorkflow({ evaluateStrategy, initialPortfolio: {} }),
    /initialPortfolio must be a Portfolio/,
  )
  assert.throws(
    () => createPortfolioWorkflow({ evaluateStrategy, initialRecoveryLedgers: {} }),
    /initialRecoveryLedgers must be a Map/,
  )
})

nodeTest("validates optional Portfolio workflow callbacks and capability composition", () => {
  const evaluateStrategy = () => ({ action: "NO_ACTION" })

  assert.throws(
    () => createPortfolioWorkflow({ evaluateStrategy, createPortfolioCapabilities: true }),
    /createPortfolioCapabilities must be a function/,
  )
  assert.throws(
    () => createPortfolioWorkflow({ evaluateStrategy, onOperationalStateExecutionFill: true }),
    /onOperationalStateExecutionFill must be a function/,
  )
  assert.throws(
    () => createPortfolioWorkflow({ evaluateStrategy, onOperationalStateRecoveryCycleCompleted: true }),
    /onOperationalStateRecoveryCycleCompleted must be a function/,
  )
  assert.throws(
    () => createPortfolioWorkflow({
      evaluateStrategy,
      createPortfolioCapabilities: () => null,
    }),
    /createPortfolioCapabilities must return a capability object/,
  )
})

nodeTest("routes market-price input through the shared workflow Portfolio operation", () => {
  const workflow = createPortfolioWorkflow({
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
  })

  const result = workflow.processMarketPrice({})

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /requires a market symbol/)
})

nodeTest("warns when third-asset commission baseline persistence returns an unsuccessful result", async () => {
  const warnings = []
  const workflow = createWorkflow({
    logger: { warning: (entry) => warnings.push(entry) },
    onCommissionAsset: async () => ({ ok: false, errors: [] }),
  })
  const fill = createFill({
    tradeId: "third-asset-baseline-unsuccessful-result",
    quantity: "0.01",
    quoteQuantity: "650",
    commissions: [new Commission({
      amount: new Money({ amount: "0.001", asset: feeAsset }),
      quoteValue: new Money({ amount: "0.1", asset: market.quoteAsset }),
    })],
  })

  const result = await workflow.updateTradingAccounting({ fill })

  assert.equal(result.ok, true)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0].errors[0].message, /Unable to persist the third-asset commission baseline/)
})

nodeTest("warns when third-asset commission baseline persistence is not configured", async () => {
  const warnings = []
  const workflow = createWorkflow({
    logger: { warning: (entry) => warnings.push(entry) },
  })
  const fill = createFill({
    tradeId: "third-asset-baseline-not-configured",
    quantity: "0.01",
    quoteQuantity: "650",
    commissions: [new Commission({
      amount: new Money({ amount: "0.001", asset: feeAsset }),
      quoteValue: new Money({ amount: "0.1", asset: market.quoteAsset }),
    })],
  })

  const result = await workflow.updateTradingAccounting({ fill })

  assert.equal(result.ok, true)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0].errors[0].message, /baseline capture is unavailable/)
})
