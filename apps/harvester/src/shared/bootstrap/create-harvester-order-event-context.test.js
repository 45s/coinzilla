import assert from "node:assert/strict"
import nodeTest from "node:test"
import { Asset, CanonicalOrder, Market, Money, Quantity } from "@coinzilla/entities"
import { OrderRegistry } from "../../domain/orders/order-registry.js"
import { StrategyId } from "../domain/strategy-ids.js"
import { createOrderOwnership } from "../../domain/orders/order-ownership.js"
import { createOwnedOrderManagementHandlers } from "../../strategies/coin-grabber/conservative/index.js"
import { createHarvesterOrderEventContext } from "./create-harvester-order-event-context.js"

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

function createContext({ orderRegistry, reconcileTerminalMixedSell } = {}) {
  const noOperation = async () => ({ ok: true })
  return {
    state: {
      registry: orderRegistry,
      processedFillsByOrder: new Map(),
      reconciledTerminalOrderClientIds: new Set(),
    },
    pairs: [],
    dependencies: {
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

test("wires terminal Legacy Position Reducer SELL reconciliation to the mixed ownership accounting workflow", async () => {
  const terminalOrder = new CanonicalOrder({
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
  const orderRegistry = new OrderRegistry({
    orders: [terminalOrder],
    ownerships: [ownership],
  })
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
  createConservativeEngineOrderEventContext({
    context,
    createOwnedOrderManagementHandlers,
  })

  const result = await context.reconcileTerminalOrderFills({ order: terminalOrder })

  assert.equal(result.ok, false, "A non-FILLED terminal Legacy Position Reducer SELL must fail closed after STOP.")
  assert.equal(reconciled?.order?.clientOrderId, terminalOrder.clientOrderId)
  assert.deepEqual(reconciled?.canonicalFills, [])
})
