import { StrategyId } from "../shared/domain/strategy-ids.js"
import assert from "node:assert/strict"
import test from "node:test"
import { Asset, CanonicalOrder, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { RecoveryLedger, recordRecoveryCycleCompleted } from "../strategies/coin-grabber/conservative/index.js"
import { Portfolio } from "../domain/portfolio/portfolio.js"
import { createFileOperationalStateStore } from "../infrastructure/operational-state/create-file-store.js"
import { createConservativePortfolioWorkflow } from "../../test-support/conservative-portfolio-workflow.js"
import { createHarvesterStrategyFactValidators } from "../shared/bootstrap/create-harvester-strategy-fact-validators.js"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

function isRecoveryCyclePublicationFailure(record) {
  if (record.code !== "RECOVERY_CYCLE_COMPLETION_PUBLICATION_FAILED") {
    return false
  }
  return record.errors?.some((error) =>
    error.message === "notification transport unavailable",
  ) === true
}

const baseAsset = new Asset({ id: "binance:DOGE",
code: "DOGE" })
const quoteAsset = new Asset({ id: "binance:USDT",
code: "USDT" })
const market = new Market({ venue: "binance",
symbol: "DOGEUSDT",
baseAsset,
quoteAsset })
const makeFill = ({ tradeId, side, price, quantity, quoteQuantity }) => new Fill({
  tradeId,
  brokerOrderId: `broker-${  tradeId}`,
  clientOrderId: `client-${  tradeId}`,
  market,
  side,
  price: new Money({ amount: price,
asset: quoteAsset }),
  quantity: new Quantity({ amount: quantity,
asset: baseAsset }),
  quoteQuantity: new Money({ amount: quoteQuantity,
asset: quoteAsset }),
  commissions: [],
  commissionStatus: "COMPLETE",
})
const buyFill = makeFill({ tradeId: "cycle-buy",
side: "BUY",
price: "100",
quantity: "2",
quoteQuantity: "200" })
const sellFill = makeFill({ tradeId: "cycle-sell",
side: "SELL",
price: "210",
quantity: "1",
quoteQuantity: "210" })
const initialPortfolio = new Portfolio().applyFill({ fill: buyFill,
strategyId: StrategyId.COIN_GRABBER }).portfolio.applyFill({ fill: sellFill,
strategyId: StrategyId.COIN_GRABBER }).portfolio
const initialLedger = RecoveryLedger.empty({ market }).applyFill({ fill: buyFill,
strategyId: StrategyId.COIN_GRABBER }).ledger.applyFill({ fill: sellFill,
strategyId: StrategyId.COIN_GRABBER }).ledger
const sellOrder = new CanonicalOrder({
  clientOrderId: "client-cycle-sell",
  brokerOrderId: "broker-cycle-sell",
  market,
  side: "SELL",
  type: "LIMIT",
  limitPrice: new Money({ amount: "210",
asset: quoteAsset }),
  originalQuantity: new Quantity({ amount: "1",
asset: baseAsset }),
  executedQuantity: new Quantity({ amount: "1",
asset: baseAsset }),
  status: "FILLED",
  createdAt: 1,
  acknowledgedAt: 1,
  updatedAt: 2,
  completedAt: 2,
})

const createStore = async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-recovery-cycle-"))
  t.after(() => rm(directory, { recursive: true,
force: true }))
  const store = createFileOperationalStateStore({
    directory,
    runtimeSessionId: "recovery-cycle-test",
    strategyFactValidators: createHarvesterStrategyFactValidators(),
    now: () => new Date("2026-11-12T00:00:00.000Z"),
  })
  await store.initialize()
  return store
}

test("records a deterministic completed-cycle fact with its fill boundary and exact accounting values", async (t) => {
  const operationalStateStore = await createStore(t)
  const position = initialPortfolio.getPosition({ marketId: market.id })
  const completion = {
    eligible: true,
    activeQuantity: position.baseQuantity.amount,
    keepQuantity: "1",
    minProfit: "5",
    freeQuantity: "1",
    realizedNetProfit: initialLedger.realizedNetProfit,
  }
  const result = await recordRecoveryCycleCompleted({
    operationalStateStore,
    recoveryLedger: initialLedger,
    position,
    sellOrder,
    completion,
    minProfit: "5",
    inventoryDisposition: null,
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; ") || "The production Portfolio workflow must complete and durably record the profitable recovery cycle with validated dust.")
  assert.equal(result.data.durable, true)
  assert.match(result.data.record.data.cycleId, /^[0-9a-f]{64}$/)
  assert.equal(result.data.record.factId, `recovery-cycle-completed:${  market.id  }:${  result.data.record.data.cycleId}`)
  assert.equal(result.data.record.factType, "RECOVERY_CYCLE_COMPLETED")
  assert.deepEqual(result.data.record.data.appliedFillIds, [buyFill.id, sellFill.id])
  assert.equal(result.data.record.data.spent, "200")
  assert.equal(result.data.record.data.buyCost, "200")
  assert.equal(result.data.record.data.netSellProceeds, "210")
  assert.equal(result.data.record.data.realizedNetProfit, "10")
  assert.equal(result.data.record.data.minProfit, "5")
  assert.equal(result.data.record.data.freeQuantity, "1")
})

test("commits the cycle fact before publishing the reset Portfolio and RecoveryLedger", async () => {
  let observed = false
  let recoveryEventPublished = false
  const workflow = createConservativePortfolioWorkflow({
    evaluateStrategy: () => ({ actions: [] }),
    logger: {},
    initialPortfolio,
    initialRecoveryLedgers: new Map([[market.id, initialLedger]]),
    onOperationalStateRecoveryCycleCompleted: async ({ recoveryLedger, position, completion }) => {
      observed = true
      assert.equal(recoveryLedger, initialLedger)
      assert.equal(position, initialPortfolio.getPosition({ marketId: market.id }))
      assert.equal(completion.eligible, true)
      assert.equal(workflow.getPortfolio(), initialPortfolio, "The Portfolio reset must not publish before the durable cycle fact.")
      assert.equal(workflow.getRecoveryLedger({ marketId: market.id }), initialLedger, "The RecoveryLedger reset must not publish before the durable cycle fact.")
      return { ok: true,
data: { durable: true } }
    },
    onRecoveryCycleCompleted: async ({ marketId: completedMarketId, sellOrder: completedSellOrder, completion, minProfit }) => {
      recoveryEventPublished = true
      assert.equal(completedMarketId, market.id)
      assert.equal(completedSellOrder.brokerOrderId, sellOrder.brokerOrderId)
      assert.equal(completion.eligible, true)
      assert.equal(minProfit, "5")
      assert.equal(workflow.getPortfolio().getPosition({ marketId: market.id }).spent.amount, "0")
      assert.equal(workflow.getRecoveryLedger({ marketId: market.id }).buyCost, "0")
      return {
        ok: true,
        data: { published: true },
      }
    },
  })

  const result = await workflow.completeRecoveryCycle({
    marketId: market.id,
    keepQuantity: "1",
    minProfit: "5",
    sellOrder,
  })

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(observed, true)
  assert.equal(recoveryEventPublished, true, "The completed-cycle notification port must run after the durable fact and state reset.")
  assert.equal(workflow.getPortfolio().getPosition({ marketId: market.id }).spent.amount, "0")
  assert.equal(workflow.getRecoveryLedger({ marketId: market.id }).buyCost, "0")
})

test("does not reset Portfolio or RecoveryLedger when the completed-cycle fact is not durable", async () => {
  const workflow = createConservativePortfolioWorkflow({
    evaluateStrategy: () => ({ actions: [] }),
    logger: {},
    initialPortfolio,
    initialRecoveryLedgers: new Map([[market.id, initialLedger]]),
    onOperationalStateRecoveryCycleCompleted: async () => ({
      ok: false,
      errors: [new Error("cycle fact fsync failed")],
    }),
  })

  const result = await workflow.completeRecoveryCycle({
    marketId: market.id,
    keepQuantity: "1",
    minProfit: "5",
    sellOrder,
  })

  assert.equal(result.ok, false, "A failed durable cycle fact must prevent recovery completion from being published.")
  assert.match(result.errors[0].message, /cycle fact fsync failed/, "The durable write failure must remain visible to the caller.")
  assert.equal(workflow.getPortfolio(), initialPortfolio, "The Portfolio must remain unchanged when the completed-cycle fact is not durable.")
  assert.equal(workflow.getRecoveryLedger({ marketId: market.id }), initialLedger, "The RecoveryLedger must remain unchanged when the completed-cycle fact is not durable.")
})


function createDustAccountingState({ dustBuyFill, dustSellFill }) {
  const { portfolio: portfolioAfterBuy } = new Portfolio().applyFill({
    fill: dustBuyFill,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const { portfolio } = portfolioAfterBuy.applyFill({
    fill: dustSellFill,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const { ledger: ledgerAfterBuy } = RecoveryLedger.empty({ market }).applyFill({
    fill: dustBuyFill,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const { ledger: recoveryLedger } = ledgerAfterBuy.applyFill({
    fill: dustSellFill,
    strategyId: StrategyId.COIN_GRABBER,
  })
  return {
    portfolio,
    recoveryLedger,
  }
}

function createDustCompletionFills() {
  return {
    dustBuyFill: makeFill({
      tradeId: "cycle-dust-buy",
      side: "BUY",
      price: "100",
      quantity: "2.005",
      quoteQuantity: "200.5",
    }),
    dustSellFill: makeFill({
      tradeId: "cycle-dust-sell",
      side: "SELL",
      price: "210",
      quantity: "1",
      quoteQuantity: "210",
    }),
  }
}

async function createDustCompletionWorkflowFixture({ t }) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-recovery-cycle-dust-workflow-"))
  t.after(() => rm(directory, { recursive: true,
force: true }))
  const operationalStateStore = createFileOperationalStateStore({
    directory,
    runtimeSessionId: "recovery-cycle-dust-workflow-test",
    strategyFactValidators: createHarvesterStrategyFactValidators(),
    now: () => new Date("2026-11-28T00:00:00.000Z"),
  })
  await operationalStateStore.initialize()

  const { dustBuyFill, dustSellFill } = createDustCompletionFills()
  const { portfolio: dustPortfolio, recoveryLedger: dustRecoveryLedger } = createDustAccountingState({
    dustBuyFill,
    dustSellFill,
  })
  const inventoryDisposition = {
    status: "EXCHANGE_CONSTRAINED_DUST",
    quantity: "0.005",
    reason: "QUANTITY_INCREMENT",
    quantityStepSize: "0.01",
    evaluatedQuantity: "0",
    evaluatedPrice: "1.089",
    evaluatedNotional: "0.005445",
  }
  const workflow = createConservativePortfolioWorkflow({
    evaluateStrategy: () => ({ actions: [] }),
    logger: {},
    initialPortfolio: dustPortfolio,
    initialRecoveryLedgers: new Map([[market.id, dustRecoveryLedger]]),
    onOperationalStateRecoveryCycleCompleted: ({ recoveryLedger, position, sellOrder: terminalSellOrder, completion, minProfit }) =>
      recordRecoveryCycleCompleted({
        operationalStateStore,
        recoveryLedger,
        position,
        sellOrder: terminalSellOrder,
        completion,
        minProfit,
      }),
  })

  return {
    directory,
    dustBuyFill,
    dustSellFill,
    inventoryDisposition,
    operationalStateStore,
    workflow,
  }
}

async function readCompletedRecoveryCycleAfterRestart({ directory }) {
  const restartedStore = createFileOperationalStateStore({
    directory,
    runtimeSessionId: "recovery-cycle-dust-workflow-test",
    strategyFactValidators: createHarvesterStrategyFactValidators(),
    now: () => new Date("2026-11-28T00:00:01.000Z"),
  })
  const verification = await restartedStore.verify()
  assert.equal(verification.ok, true, verification.errors?.map(({ message }) => message).join("; ") || "The reopened Operational State Store must verify its durable ledger before readback.")
  const readback = await restartedStore.readAll()
  assert.equal(readback.ok, true, readback.errors?.map(({ message }) => message).join("; ") || "The completed recovery fact must be readable after reopening the file-backed store.")
  return readback.data.records.find(({ factType }) => factType === "RECOVERY_CYCLE_COMPLETED")
}

test("completes and durably restores a recovery cycle with exchange-constrained dust through the Portfolio workflow", async (t) => {
  const fixture = await createDustCompletionWorkflowFixture({ t })
  const result = await fixture.workflow.completeRecoveryCycle({
    marketId: market.id,
    keepQuantity: "1",
    minProfit: "5",
    sellOrder,
    inventoryDisposition: fixture.inventoryDisposition,
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; ") || "The Portfolio workflow must complete and durably persist valid exchange-constrained dust.")
  assert.equal(result.data.eligible, true, "The validated exchange-constrained dust must make the otherwise profitable recovery cycle eligible for completion.")
  assert.equal(result.data.freeQuantity, "1.005", "The completed cycle must retain the configured 1.00 quantity plus the exact 0.005 dust bonus.")
  const retainedPosition = fixture.workflow.getPortfolio().getPosition({ marketId: market.id })
  assert.equal(retainedPosition.baseQuantity.amount, "0", "A completed cycle must move all retained inventory out of active strategy quantity.")
  assert.equal(retainedPosition.freeBaseQuantity.amount, "1.005", "Portfolio free inventory must preserve keepQuantity plus exchange-constrained dust.")
  assert.equal(fixture.workflow.getRecoveryLedger({ marketId: market.id }).buyCost, "0", "The RecoveryLedger cost basis must reset only after durable completion succeeds.")

  const completedFact = await readCompletedRecoveryCycleAfterRestart({ directory: fixture.directory })
  assert.ok(completedFact, "The reopened Operational State Store must contain the completed recovery-cycle fact.")
  assert.deepEqual(completedFact.data.inventoryDisposition, fixture.inventoryDisposition, "Restart readback must preserve every exact decision-time dust field.")
  assert.deepEqual(completedFact.data.appliedFillIds, [fixture.dustBuyFill.id, fixture.dustSellFill.id], "The durable completion fact must bind the exact BUY and SELL fills already applied to accounting.")
  assert.equal(completedFact.data.sellOrderBrokerOrderId, sellOrder.brokerOrderId, "The durable completion fact must retain the terminal SELL broker identity.")
})

test("keeps a completed recovery cycle successful when notification publication fails", async () => {
  const loggerCalls = []
  const workflow = createConservativePortfolioWorkflow({
    evaluateStrategy: () => ({ actions: [] }),
    logger: {
      warn(record) {
        loggerCalls.push(record)
      },
    },
    initialPortfolio,
    initialRecoveryLedgers: new Map([[market.id, initialLedger]]),
    onOperationalStateRecoveryCycleCompleted: async () => ({
      ok: true,
      data: { durable: true },
    }),
    onRecoveryCycleCompleted: async () => ({
      ok: false,
      errors: [new Error("notification transport unavailable")],
    }),
  })

  const result = await workflow.completeRecoveryCycle({
    marketId: market.id,
    keepQuantity: "1",
    minProfit: "5",
    sellOrder,
  })

  assert.equal(result.ok, true, "A best-effort notification failure must not undo an already durable completed cycle.")
  assert.equal(workflow.getPortfolio().getPosition({ marketId: market.id }).spent.amount, "0")
  assert.equal(workflow.getRecoveryLedger({ marketId: market.id }).buyCost, "0")
  assert.ok(
    loggerCalls.some(isRecoveryCyclePublicationFailure),
    "A failed completion notification must be visible as a bounded diagnostic.",
  )
})

