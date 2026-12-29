import assert from "node:assert/strict"
import test from "node:test"
import { BROKER_IDS } from "../../../shared/domain/broker-identifiers.js"
import { TRADING_ENVIRONMENTS } from "../../../domain/trading-environment.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { createGridRuntimeComposition } from "./create-runtime-composition.js"

const GRID_PAIR = Object.freeze({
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
  pricePrecision: 2,
  quantityPrecision: 5,
})

function createScenarioLogger() {
  return {
    debug() {},
    info() {},
    warn() {},
    error() {},
    system() {},
  }
}

function createScenarioStartup() {
  return {
    gridPairs: { BTCUSDT: GRID_PAIR },
    gridRuntimes: new Map(),
    logger: createScenarioLogger(),
    tradingEnabled: true,
    now: () => 20_000,
  }
}

function createScenarioEngine({ orders, positionId, reconciliationResult, reconciliations }) {
  const ownershipByClientId = new Map(orders.map((order) => [
    order.clientOrderId,
    {
      strategyId: StrategyId.GRID,
      positionId,
      purpose: order.side === "BUY" ? "GRID_BUY" : "GRID_SELL",
    },
  ]))
  return {
    getOrders: () => orders,
    getOrderOwnership: ({ clientOrderId }) => ownershipByClientId.get(clientOrderId),
    setOrderOwnership: ({ clientOrderId, ownership }) => {
      ownershipByClientId.set(clientOrderId, ownership)
    },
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
}

function createFixture({ orders = [], positionId, reconciliationResult } = {}) {
  const reconciliations = []
  const startup = createScenarioStartup()
  const resources = {
    userDataState: {
      ready: true,
      stopped: false,
      shutdownRequested: false,
      marketIntakeStopped: false,
    },
  }
  const engine = createScenarioEngine({
    orders,
    positionId,
    reconciliationResult,
    reconciliations,
  })
  const composition = createGridRuntimeComposition({
    startup,
    resources,
    engine,
  })
  return {
    composition,
    engine,
    reconciliations,
    startup,
  }
}

function createOwnedBuyOrder() {
  return {
    market: { symbol: "BTCUSDT" },
    brokerOrderId: "broker-buy-1",
    clientOrderId: "client-buy-1",
    side: "BUY",
    type: "LIMIT",
    status: "NEW",
    quantity: { amount: "1" },
    price: { amount: "11" },
  }
}

test("restores owned Grid orders into configured levels and reconciles by strategy", async () => {
  const order = createOwnedBuyOrder()
  const fixture = createFixture({ orders: [order] })
  const settingsId = fixture.startup.gridSettingsIds.get("BTCUSDT")
  fixture.engine.getOrderOwnership = ({ clientOrderId }) => ({
    strategyId: StrategyId.GRID,
    positionId: clientOrderId === order.clientOrderId ? settingsId : undefined,
    purpose: "GRID_BUY",
  })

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
  const fixture = createFixture({
    orders: [createOwnedBuyOrder()],
    positionId: "old-grid-settings",
  })
  assert.throws(
    () => fixture.composition.restoreOwnedOrders(),
    /Grid settings changed while owned orders remain for BTCUSDT/,
  )
})

test("uses a distinct settings fingerprint when the Grid trading environment changes", () => {
  const testnet = createFixture()
  const testnetSettingsId = testnet.startup.gridSettingsIds.get("BTCUSDT")
  const liveStartup = createScenarioStartup()
  liveStartup.gridPairs.BTCUSDT = {
    ...GRID_PAIR,
    tradingEnvironment: TRADING_ENVIRONMENTS.LIVE,
  }
  const liveComposition = createGridRuntimeComposition({
    startup: liveStartup,
    resources: {
      userDataState: {
        ready: true,
        stopped: false,
        shutdownRequested: false,
        marketIntakeStopped: false,
      },
    },
    engine: createScenarioEngine({
      orders: [],
      reconciliations: [],
    }),
  })
  assert.notEqual(
    liveStartup.gridSettingsIds.get("BTCUSDT"),
    testnetSettingsId,
    "Changing TESTNET to LIVE must never adopt orders from the previous environment.",
  )
  assert.ok(liveComposition)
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
test("includes token-derived quantity precision in the stable Grid settings identity", () => {
  const standard = createFixture()
  const alternateStartup = createScenarioStartup()
  alternateStartup.gridPairs.BTCUSDT = {
    ...GRID_PAIR,
    quantityPrecision: 4,
  }
  createGridRuntimeComposition({
    startup: alternateStartup,
    resources: {
      userDataState: {
        ready: true,
        stopped: false,
        shutdownRequested: false,
        marketIntakeStopped: false,
      },
    },
    engine: createScenarioEngine({
      orders: [],
      reconciliations: [],
    }),
  })
  assert.notEqual(
    alternateStartup.gridSettingsIds.get("BTCUSDT"),
    standard.startup.gridSettingsIds.get("BTCUSDT"),
    "A changed exchange quantity precision must not restore orders created with another precision.",
  )
})

test("reconciles Grid-owned orders and canonical fills before shutdown completes", async () => {
  const order = {
    market: { symbol: "BTCUSDT" },
    brokerOrderId: "grid-buy-1",
    clientOrderId: "grid-client-1",
    status: "NEW",
    side: "BUY",
    type: "LIMIT",
    price: 11,
    quantity: 1,
  }
  const fixture = createFixture({
    orders: [order],
  })
  const { composition, startup, engine, reconciliations } = fixture
  engine.setOrderOwnership({
    clientOrderId: order.clientOrderId,
    ownership: {
      strategyId: StrategyId.GRID,
      positionId: startup.gridSettingsIds.get("BTCUSDT"),
      purpose: "GRID_BUY",
    },
  })

  composition.restoreOwnedOrders()
  await composition.reconcileRestoredOrders()
  const result = await startup.gridRuntimes.get("BTCUSDT").stop()

  assert.equal(result.stopped, true)
  assert.equal(result.canceledOrders, 1)
  assert.equal(order.status, "CANCELED")
  assert.equal(
    reconciliations.filter((input) => input.activeOnly === false).length,
    3,
    "startup, pre-cancel and post-cancel reconciliation include terminal fills",
  )
})

