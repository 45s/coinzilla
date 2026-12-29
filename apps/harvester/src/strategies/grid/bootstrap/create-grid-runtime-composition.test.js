import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { TRADING_ENVIRONMENTS } from "../../../domain/trading-environment.js"
import { BROKER_IDS } from "../../../shared/domain/broker-identifiers.js"
import { createGridRuntimeComposition } from "./create-grid-runtime-composition.js"

function createFixture({ orders = [], positionId, reconciliationResult } = {}) {
  let now = 0
  const ownershipByClientId = new Map(orders.map((order) => [
    order.clientOrderId,
    {
      strategyId: StrategyId.GRID,
      positionId,
      purpose: order.side === "BUY" ? "GRID_BUY" : "GRID_SELL",
    },
  ]))
  const reconciliations = []
  const startup = {
    gridPairs: {
      BTCUSDT: {
        enabled: true,
        broker: BROKER_IDS.BINANCE,
        tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
        minRangePrice: 10,
        maxRangePrice: 14,
        levels: 4,
        amount: 80,
        makerFee: 0.001,
        takerFee: 0.001,
        precision: 5,
        sizePrecision: 2,
      },
    },
    gridRuntimes: new Map(),
    logger: {
      debug() {},
      info() {},
      warn() {},
      error() {},
      system() {},
    },
    tradingEnabled: true,
    now: () => now,
  }
  const resources = {
    userDataState: {
      ready: true,
      stopped: false,
      shutdownRequested: false,
      marketIntakeStopped: false,
    },
  }
  const engine = {
    getOrders: () => orders,
    getOrderOwnership: ({ clientOrderId }) => ownershipByClientId.get(clientOrderId),
    reconcileOwnedOrders: async (input) => {
      reconciliations.push(input)
      return reconciliationResult ?? { ok: true }
    },
    getPausedMarkets: () => [],
    getCurrentMarketMetadata: () => ({}),
    submitStrategyDecision: async () => ({
      ok: true,
      data: {
        submittedOrders: [{
          brokerOrderId: "new-grid-order",
          clientOrderId: "new-grid-client-order",
          symbol: "BTCUSDT",
          side: "BUY",
          type: "LIMIT",
          quantity: 1,
          price: 11,
        }],
      },
    }),
    cancelOwnedOrder: async ({ order }) => {
      order.status = "CANCELED"
      return { ok: true }
    },
  }
  const composition = createGridRuntimeComposition({
    startup,
    resources,
    engine,
  })
  return {
    composition,
    engine,
    now: (value) => { now = value },
    reconciliations,
    startup,
  }
}

test("restores owned Grid orders into configured levels and reconciles by strategy", async () => {
  const order = {
    market: { symbol: "BTCUSDT" },
    brokerOrderId: "broker-buy-1",
    clientOrderId: "client-buy-1",
    side: "BUY",
    type: "LIMIT",
    status: "NEW",
    quantity: { amount: "1" },
    price: { amount: "11" },
  }
  const fixture = createFixture({ orders: [order] })
  const settingsId = fixture.startup.gridSettingsIds.get("BTCUSDT")
  const ownership = {
    strategyId: StrategyId.GRID,
    positionId: settingsId,
    purpose: "GRID_BUY",
  }
  const engine = fixture.engine
  engine.getOrderOwnership = ({ clientOrderId }) =>
    clientOrderId === order.clientOrderId ? ownership : undefined

  fixture.composition.restoreOwnedOrders()
  const runtime = fixture.startup.gridRuntimes.get("BTCUSDT")
  assert.equal(runtime.getSnapshot().levels.get(11).orders.length, 1)

  await fixture.composition.reconcileRestoredOrders()
  assert.deepEqual(fixture.reconciliations, [{
    symbol: "BTCUSDT",
    strategyId: StrategyId.GRID,
    activeOnly: false,
  }])
})

test("refuses to restore orders created under a different Grid settings fingerprint", () => {
  const order = {
    market: { symbol: "BTCUSDT" },
    brokerOrderId: "broker-buy-1",
    clientOrderId: "client-buy-1",
    side: "BUY",
    type: "LIMIT",
    status: "NEW",
    quantity: { amount: "1" },
    price: { amount: "11" },
  }
  const fixture = createFixture({ orders: [order], positionId: "old-grid-settings" })
  assert.throws(
    () => fixture.composition.restoreOwnedOrders(),
    /Grid settings changed while owned orders remain for BTCUSDT/,
  )
})

test("fails startup when the neutral engine cannot reconcile restored Grid orders", async () => {
  const failure = new Error("Grid reconciliation unavailable")
  const fixture = createFixture({
    reconciliationResult: {
      ok: false,
      errors: [failure],
    },
  })
  await assert.rejects(
    fixture.composition.reconcileRestoredOrders(),
    (error) => error === failure,
  )
})
