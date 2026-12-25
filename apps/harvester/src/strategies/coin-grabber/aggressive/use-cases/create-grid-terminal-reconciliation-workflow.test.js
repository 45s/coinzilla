import assert from "node:assert/strict"
import test from "node:test"
import { Asset, CanonicalOrder, Market, Money, Quantity } from "@coinzilla/entities"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { createAggressiveGridTerminalReconciliationWorkflow } from "./create-grid-terminal-reconciliation-workflow.js"

test("exposes Aggressive grid BUY and SELL terminal-reconciliation operations", () => {
  const workflow = createAggressiveGridTerminalReconciliationWorkflow({
    state: {
      portfolio: new Portfolio(),
      recoveryLedgers: new Map(),
    },
    enqueueTransition: (transition) => Promise.resolve().then(transition),
    logger: {},
  })

  assert.equal(typeof workflow.reconcileAggressiveGridBuyOrderTerminal, "function")
  assert.equal(typeof workflow.reconcileAggressiveGridSellOrderTerminal, "function")
})

test("fails closed when a terminal BUY has no initialized Aggressive market grid state", async () => {
  const baseAsset = new Asset({
    id: "doge",
    code: "DOGE",
  })
  const quoteAsset = new Asset({
    id: "usdt",
    code: "USDT",
  })
  const market = new Market({
    venue: "binance",
    symbol: "DOGEUSDT",
    baseAsset,
    quoteAsset,
  })
  const order = new CanonicalOrder({
    clientOrderId: "grid-buy-1",
    brokerOrderId: "broker-grid-buy-1",
    market,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "0.1",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "10",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({ amount: "10", asset: baseAsset }),
    status: "FILLED",
    createdAt: 1,
  })
  const workflow = createAggressiveGridTerminalReconciliationWorkflow({
    state: {
      portfolio: new Portfolio(),
      recoveryLedgers: new Map(),
      aggressiveGridStates: new Map(),
    },
    enqueueTransition: (transition) => Promise.resolve().then(transition),
  })

  const result = await workflow.reconcileAggressiveGridBuyOrderTerminal({
    order,
    ownership: {
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      clientOrderId: order.clientOrderId,
      purpose: "GRID_BUY",
    },
    canonicalFills: [],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors?.[0]?.message ?? "", /no initialized grid runtime state/)
})
