import assert from "node:assert/strict"
import test from "node:test"
import {
  Asset,
  CanonicalOrder,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import {
  AGGRESSIVE_STRATEGY_ERROR_CODES,
  AggressiveStrategyError,
} from "../domain/strategy-error.js"
import { createAggressiveGridTerminalReconciliationWorkflow } from "./create-grid-terminal-reconciliation-workflow.js"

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

function createTerminalSellOrder() {
  return new CanonicalOrder({
    clientOrderId: "grid-sell-client",
    brokerOrderId: "grid-sell-broker",
    market,
    side: "SELL",
    type: "LIMIT",
    limitPrice: new Money({
      amount: "1",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "2",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "CANCELED",
  })
}

test("exposes Aggressive grid BUY and SELL terminal-reconciliation operations", () => {
  const workflow = createAggressiveGridTerminalReconciliationWorkflow({
    state: {
      portfolio: {},
      recoveryLedgers: new Map(),
    },
    enqueueTransition: (transition) => Promise.resolve().then(transition),
  })

  assert.equal(
    typeof workflow.reconcileAggressiveGridBuyOrderTerminal,
    "function",
    "The Aggressive terminal workflow must expose its BUY reconciliation operation.",
  )
  assert.equal(
    typeof workflow.reconcileAggressiveGridSellOrderTerminal,
    "function",
    "The Aggressive terminal workflow must expose its SELL reconciliation operation.",
  )
})

test("fails closed when Aggressive terminal SELL reconciliation lacks grid or inventory-basis state", async () => {
  const order = createTerminalSellOrder()
  const ownership = {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    clientOrderId: order.clientOrderId,
    purpose: "GRID_SELL",
    inventoryLotId: "buy-fill-1",
  }
  const incompleteStates = [
    {
      name: "grid runtime state",
      state: {
        aggressiveGridStates: new Map([[market.id, {}]]),
      },
    },
    {
      name: "inventory-basis ledger",
      state: {
        aggressiveInventoryBasisLedgers: new Map([[market.id, {}]]),
      },
    },
  ]

  for (const { name, state } of incompleteStates) {
    const workflow = createAggressiveGridTerminalReconciliationWorkflow({
      state,
      enqueueTransition: (transition) => Promise.resolve().then(transition),
    })
    const result = await workflow.reconcileAggressiveGridSellOrderTerminal({
      order,
      ownership,
      canonicalFills: [],
    })

    assert.equal(
      result.ok,
      false,
      `Aggressive SELL reconciliation must fail closed when its ${name} is absent.`,
    )
    assert.ok(
      result.errors[0] instanceof AggressiveStrategyError,
      `Missing ${name} must produce an Aggressive-owned structured error.`,
    )
    assert.equal(
      result.errors[0].code,
      AGGRESSIVE_STRATEGY_ERROR_CODES.SELL_TERMINAL_RECONCILIATION_INVALID,
      `Missing ${name} must use the stable SELL terminal-reconciliation error code.`,
    )
    assert.match(
      result.errors[0].message,
      /requires initialized grid and inventory basis state/,
      `Missing ${name} must explain the unavailable terminal-reconciliation evidence.`,
    )
  }
})
