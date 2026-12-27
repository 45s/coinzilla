import assert from "node:assert/strict"
import nodeTest from "node:test"
import { Asset, CanonicalOrder, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { OrderRegistry } from "../domain/orders/order-registry.js"
import { StrategyId } from "../shared/domain/strategy-ids.js"
import { createOrderOwnership } from "../domain/orders/order-ownership.js"
import { createOwnedOrderManagementHandlers } from "../strategies/coin-grabber/conservative/index.js"
import { createHarvesterOrderEventContext } from "../shared/bootstrap/create-harvester-order-event-context.js"

const test = (...[name, ...args]) => nodeTest(`[create-harvester-order-event-context.test.js] ${name}`, ...args)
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

function createContext({
  orderRegistry,
  reconcileTerminalMixedSell,
  updateTradingAccounting,
  recordBuyExecutionFill,
  recordSellExecutionFill,
} = {}) {
  const noOperation = async () => ({ ok: true })
  return {
    state: {
      registry: orderRegistry,
      processedFillsByOrder: new Map(),
      reconciledTerminalOrderClientIds: new Set(),
      completedRecoverySellSymbols: new Set(),
      completedRecoverySellOrdersBySymbol: new Map(),
    },
    pairs: [],
    dependencies: {
      updateTradingAccounting,
      broker: {
        getFills: async () => ({
          ok: true,
          data: [],
        }),
      },
      legacyPositionReducerWorkflow: { reconcileTerminalMixedSellFromCanonicalOrder: reconcileTerminalMixedSell },
      legacyPositionReducerStopWorkflow: {
        latch: async () => ({
          ok: true,
          data: { durable: true },
        }),
      },
      eventPublisher: { publish: noOperation },
      isStopping: () => false,
      logger: {},
      completeRecoveryCycle: noOperation,
      onUnownedExternalOrderObserved: noOperation,
    },
    recordBuyExecutionFill,
    recordSellExecutionFill,
    pause: noOperation,
    processExecutionFillTransition: noOperation,
    ensureCancellationEligible: noOperation,
    processUserDataEventTransition: noOperation,
    publishDurableIntent: noOperation,
    cancelOrderWithOperationalState: noOperation,
    markCancellationUnknown: noOperation,
    markCancellationFailure: noOperation,
    publishOrderCancelled: noOperation,
    publishOrderCancelFailed: noOperation,
    runTransition: async ({ task }) => task(),
  }
}

function createTerminalLegacyPositionReducerSellOrder() {
  return new CanonicalOrder({
    clientOrderId: "rs-terminal-sell-1",
    brokerOrderId: "broker-rs-terminal-sell-1",
    market,
    side: "SELL",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "100",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "1",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "CANCELED",
    createdAt: 1,
    acknowledgedAt: 2,
    updatedAt: 3,
    completedAt: 3,
  })
}

function createLegacyPositionReducerSellOrderRegistry(terminalOrder) {
  const ownership = createOrderOwnership({
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "rs-position-1",
      purpose: "RECOVERY_SELL",
      cycleId: "rs-cycle-1",
    },
    clientOrderId: terminalOrder.clientOrderId,
    brokerOrderId: terminalOrder.brokerOrderId,
  })
  return new OrderRegistry({
    orders: [terminalOrder],
    ownerships: [ownership],
  })
}

function installDurableStopRecorder(context) {
  const stopCalls = []
  context.dependencies.latchLegacyPositionReducerSubmissionFailure = async (input) => {
    stopCalls.push(input)
    return {
      ok: true,
      data: { durable: true },
    }
  }
  return stopCalls
}

test("wires terminal Legacy Position Reducer SELL reconciliation to the mixed ownership accounting workflow", async () => {
  const terminalOrder = createTerminalLegacyPositionReducerSellOrder()
  const orderRegistry = createLegacyPositionReducerSellOrderRegistry(terminalOrder)
  let reconciled
  const context = createContext({
    orderRegistry,
    reconcileTerminalMixedSell: async (input) => {
      reconciled = input
      return {
        ok: true,
        data: { applied: true },
      }
    },
  })
  const stopCalls = installDurableStopRecorder(context)
  createHarvesterOrderEventContext({
    context,
    createOwnedOrderManagementHandlers,
  })

  const result = await context.reconcileTerminalOrderFills({ order: terminalOrder })

  assert.equal(result.ok, false, "A non-FILLED terminal Legacy Position Reducer SELL must fail closed after STOP.")
  assert.equal(stopCalls.length, 1, "The composed LPR adapter must receive the durable STOP capability.")
  assert.equal(stopCalls[0].order.clientOrderId, terminalOrder.clientOrderId)
  assert.equal(stopCalls[0].reason, "RS_TERMINAL_SELL_NOT_FILLED_STOP")
  assert.equal(reconciled?.order?.clientOrderId, terminalOrder.clientOrderId)
  assert.deepEqual(reconciled?.canonicalFills, [])
})

function createConservativeBuyOrder() {
  return new CanonicalOrder({
    clientOrderId: "conservative-buy-1",
    brokerOrderId: "broker-conservative-buy-1",
    market,
    side: "BUY",
    type: "LIMIT",
    limitPrice: new Money({
      amount: "100",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "1",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "1",
      asset: baseAsset,
    }),
    status: "FILLED",
    createdAt: 1,
    acknowledgedAt: 2,
    updatedAt: 3,
    completedAt: 3,
  })
}

function createConservativeBuyFill({ order } = {}) {
  return new Fill({
    tradeId: "conservative-trade-1",
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    market,
    side: "BUY",
    price: new Money({
      amount: "100",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "1",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "100",
      asset: quoteAsset,
    }),
    executedAt: 4,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

test("forwards Conservative execution-fill recorders through production order-event composition", async () => {
  const order = createConservativeBuyOrder()
  const ownership = createOrderOwnership({
    ownership: {
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "conservative-position-1",
      purpose: "CONSERVATIVE_BUY",
    },
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  const orderRegistry = new OrderRegistry({
    orders: [order],
    ownerships: [ownership],
  })
  const recordedBuyFills = []
  const fill = createConservativeBuyFill({ order })
  const context = createContext({
    orderRegistry,
    updateTradingAccounting: async () => ({
      ok: true,
      data: {
        applied: true,
        duplicate: false,
      },
    }),
    recordBuyExecutionFill: ({ fill: recordedFill }) =>
      recordedBuyFills.push(recordedFill),
    recordSellExecutionFill: () =>
      assert.fail("A BUY fill must not update SELL execution totals."),
  })
  createHarvesterOrderEventContext({
    context,
    createOwnedOrderManagementHandlers,
  })

  const result = await context.processExecutionFillTransition({
    order,
    fill,
  })

  assert.equal(result.ok, true, "A valid Conservative BUY fill must complete through the composed strategy adapter.")
  assert.deepEqual(recordedBuyFills, [fill], "The composed adapter must record the canonical BUY fill exactly once.")
})
