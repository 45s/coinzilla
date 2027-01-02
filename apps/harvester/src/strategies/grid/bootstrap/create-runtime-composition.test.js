import assert from "node:assert/strict"
import test from "node:test"
import { Asset,
  Market,
  Money,
  Quantity,
  TradingRules } from "@coinzilla/entities"
import { compareDecimal,
  multiplyDecimal } from "@coinzilla/utils"
import { BROKER_IDS } from "../../../shared/domain/broker-identifiers.js"
import { TRADING_ENVIRONMENTS } from "../../../domain/trading-environment.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { createGridRuntimeComposition } from "./create-runtime-composition.js"
import {
  GRID_RUNTIME_ERROR_CODES,
  GridRuntimeError,
} from "../domain/runtime-error.js"

const GRID_PAIR = Object.freeze({
  enabled: true,
  broker: BROKER_IDS.BINANCE,
  tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
  minRangePrice: "10",
  maxRangePrice: "14",
  levels: 4,
  investmentLimit: "80",
  fees: {
    makerRate: "0.001",
    takerRate: "0.001",
  },
})

function createScenarioTradingRules({
  market,
  baseAsset,
  quoteAsset,
  priceIncrement,
  quantityIncrement,
}) {
  return new TradingRules({
    market,
    constraints: [
      {
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: new Money({
          amount: priceIncrement,
          asset: quoteAsset,
        }),
      },
      {
        type: "QUANTITY_INCREMENT",
        status: "SUPPORTED",
        value: new Quantity({
          amount: quantityIncrement,
          asset: baseAsset,
        }),
      },
      {
        type: "MIN_QUANTITY",
        status: "SUPPORTED",
        value: new Quantity({
          amount: quantityIncrement,
          asset: baseAsset,
        }),
      },
      {
        type: "MIN_NOTIONAL",
        status: "SUPPORTED",
        value: new Money({
          amount: "5",
          asset: quoteAsset,
        }),
      },
    ],
  })
}

function createScenarioMarketMetadata({
  priceIncrement = "0.01",
  quantityIncrement = "0.00001",
} = {}) {
  const baseAsset = new Asset({
    id: "asset:BTC",
    code: "BTC",
  })
  const quoteAsset = new Asset({
    id: "asset:USDT",
    code: "USDT",
  })
  const market = new Market({
    venue: "binance",
    symbol: "BTCUSDT",
    baseAsset,
    quoteAsset,
  })
  return {
    market,
    tradingRules: createScenarioTradingRules({
      market,
      baseAsset,
      quoteAsset,
      priceIncrement,
      quantityIncrement,
    }),
    supportedOrderTypes: ["LIMIT"],
    unvalidatedConstraints: [],
  }
}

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
  const clock = { now: 20_000 }
  return {
    clock,
    gridPairs: { BTCUSDT: GRID_PAIR },
    gridRuntimes: new Map(),
    logger: createScenarioLogger(),
    tradingEnabled: true,
    tradingMode: TRADING_ENVIRONMENTS.TESTNET,
    now: () => clock.now,
  }
}

function createScenarioEngine({
  orders,
  positionId,
  reconciliationResult,
  reconciliations,
  marketMetadata = createScenarioMarketMetadata(),
}) {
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
    setOrderOwnership: ({ clientOrderId,
      ownership }) => {
      ownershipByClientId.set(clientOrderId, ownership)
    },
    reconcileOwnedOrders: async (input) => {
      reconciliations.push(input)
      return reconciliationResult ?? { ok: true }
    },
    getPausedMarkets: () => [],
    getCurrentMarketMetadata: () => marketMetadata,
    submitStrategyDecision: async () => ({
      ok: true,
      data: {
        submittedOrders: [{
          brokerOrderId: "new-grid-order",
          clientOrderId: "new-grid-client-order",
          symbol: "BTCUSDT",
          side: "BUY",
          type: "LIMIT",
          quantity: "1",
          price: "11",
        }],
      },
    }),
    cancelOwnedOrder: async ({ order }) => {
      order.status = "CANCELED"
      return { ok: true }
    },
  }
}

function createFixture({ orders = [],
  positionId,
  reconciliationResult } = {}) {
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

function createRuntimeGridSettingsId({ pair,
  tradingMode,
  marketMetadata }) {
  const startup = createScenarioStartup()
  startup.gridPairs.BTCUSDT = pair
  startup.tradingMode = tradingMode
  const resources = {
    userDataState: {
      ready: true,
      stopped: false,
      shutdownRequested: false,
      marketIntakeStopped: false,
    },
  }
  createGridRuntimeComposition({
    startup,
    resources,
    engine: createScenarioEngine({
      orders: [],
      reconciliations: [],
      marketMetadata,
    }),
  })
  return startup.gridSettingsIds.get("BTCUSDT")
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


test("changes the Grid settings identity when maker or taker fee policy changes", () => {
  const baseline = createRuntimeGridSettingsId({
    pair: GRID_PAIR,
    tradingMode: TRADING_ENVIRONMENTS.TESTNET,
  })
  const changedMakerRate = createRuntimeGridSettingsId({
    pair: {
      ...GRID_PAIR,
      fees: {
        ...GRID_PAIR.fees,
        makerRate: "0.0005",
      },
    },
    tradingMode: TRADING_ENVIRONMENTS.TESTNET,
  })
  const changedTakerRate = createRuntimeGridSettingsId({
    pair: {
      ...GRID_PAIR,
      fees: {
        ...GRID_PAIR.fees,
        takerRate: "0.002",
      },
    },
    tradingMode: TRADING_ENVIRONMENTS.TESTNET,
  })

  assert.notEqual(baseline, changedMakerRate)
  assert.notEqual(baseline, changedTakerRate)
})

test("changes Grid settings identity when the total investment limit changes", () => {
  const baseline = createRuntimeGridSettingsId({
    pair: GRID_PAIR,
    tradingMode: TRADING_ENVIRONMENTS.TESTNET,
  })
  const changedInvestmentLimit = createRuntimeGridSettingsId({
    pair: {
      ...GRID_PAIR,
      investmentLimit: "81",
    },
    tradingMode: TRADING_ENVIRONMENTS.TESTNET,
  })
  assert.notEqual(
    baseline,
    changedInvestmentLimit,
    "Changing the total Grid budget must create a distinct settings identity.",
  )
})

test("fails startup when Grid fee policy is missing", () => {
  const startup = createScenarioStartup()
  startup.gridPairs.BTCUSDT = {
    ...GRID_PAIR,
    fees: undefined,
  }

  assert.throws(
    () => createGridRuntimeComposition({
      startup,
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
    }),
    (error) => error.code === "HARVESTER_GRID_SETTINGS_INVALID_FEES",
  )
})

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
  assert.equal(runtime.getSnapshot().levels.get("11").orders.length, 1)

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
    (error) => error instanceof GridRuntimeError
      && error.code === GRID_RUNTIME_ERROR_CODES.SETTINGS_CHANGED_WITH_OWNED_ORDERS,
  )
})

test("isolates Grid order restoration by effective trading mode and exchange price precision", () => {
  const pair = {
    ...GRID_PAIR,
    tradingEnvironment: TRADING_ENVIRONMENTS.BOTH,
  }
  const testnetSettingsId = createRuntimeGridSettingsId({
    symbol: "BTCUSDT",
    pair,
    tradingMode: TRADING_ENVIRONMENTS.TESTNET,
  })
  const liveSettingsId = createRuntimeGridSettingsId({
    symbol: "BTCUSDT",
    pair,
    tradingMode: TRADING_ENVIRONMENTS.LIVE,
  })
  const alternatePricePrecisionSettingsId = createRuntimeGridSettingsId({
    pair,
    tradingMode: TRADING_ENVIRONMENTS.TESTNET,
    marketMetadata: createScenarioMarketMetadata({
      priceIncrement: "0.1",
    }),
  })

  assert.notEqual(
    testnetSettingsId,
    liveSettingsId,
    "A BOTH-enabled pair must not restore TESTNET orders into a LIVE runtime.",
  )
  assert.notEqual(
    testnetSettingsId,
    alternatePricePrecisionSettingsId,
    "A changed exchange price precision must not reuse the previous Grid settings identity.",
  )
})

test("uses a distinct settings fingerprint when the Grid trading environment changes", () => {
  const testnet = createFixture()
  const testnetSettingsId = testnet.startup.gridSettingsIds.get("BTCUSDT")
  const liveStartup = createScenarioStartup()
  liveStartup.tradingMode = TRADING_ENVIRONMENTS.LIVE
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
test("includes exchange-derived quantity precision in the stable Grid settings identity", () => {
  const standard = createFixture()
  const alternateStartup = createScenarioStartup()
  alternateStartup.gridPairs.BTCUSDT = {
    ...GRID_PAIR,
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
      marketMetadata: createScenarioMarketMetadata({
        quantityIncrement: "0.0001",
      }),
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
    price: { amount: "11" },
    quantity: { amount: "1" },
  }
  const fixture = createFixture({
    orders: [order],
  })
  const { composition,
    startup,
    engine,
    reconciliations } = fixture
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

test("submits initial Grid BUYs through the neutral strategy decision engine after warmup", async () => {
  const fixture = createFixture()
  fixture.startup.clock.now = 31_000
  const submitted = []
  fixture.engine.submitStrategyDecision = async ({ decision }) => {
    const [order] = decision.actions
    submitted.push(order)
    return {
      ok: true,
      data: {
        submittedOrders: [{
          ...order,
          symbol: "BTCUSDT",
          brokerOrderId: `grid-broker-${submitted.length}`,
          clientOrderId: `grid-client-${submitted.length}`,
        }],
      },
    }
  }

  const runtime = fixture.startup.gridRuntimes.get("BTCUSDT")
  await runtime.observePrice({ currentPrice: "12" })

  assert.deepEqual(submitted.map(({ side,
    price }) => ({
    side,
    price,
  })), [
    {
      side: "BUY",
      price: "11",
    },
    {
      side: "BUY",
      price: "10",
    },
  ])
  assert.equal(submitted.length, 2)
  for (const order of submitted) {
    const reservedQuote = multiplyDecimal({
      left: multiplyDecimal({
        left: order.price,
        right: order.quantity,
      }),
      right: "1.001",
    })
    assert.ok(compareDecimal({
      left: reservedQuote,
      right: "20",
    }) <= 0,
    `Initial BUY at ${order.price} must fit within investmentLimit / levels including its fee reserve; quantity=${order.quantity}, reservedQuote=${reservedQuote}`)
  }
  assert.notEqual(submitted[0].quantity, submitted[1].quantity,
    "Different BUY prices must receive different base quantities for the same per-level quote budget.")
  assert.equal(runtime.getSnapshot().levels.get("11").orders.length, 1)
  assert.equal(runtime.getSnapshot().levels.get("10").orders.length, 1)
})

test("does not submit Grid orders before every host readiness gate is open", async () => {
  const fixture = createFixture()
  fixture.startup.clock.now = 31_000
  fixture.startup.tradingEnabled = false
  let submissionCalls = 0
  fixture.engine.submitStrategyDecision = async () => {
    submissionCalls += 1
    return {
      ok: true,
      data: { submittedOrders: [] },
    }
  }

  const runtime = fixture.startup.gridRuntimes.get("BTCUSDT")
  await runtime.observePrice({ currentPrice: "12" })

  assert.equal(submissionCalls, 0)
  assert.equal(runtime.getSnapshot().running, false)
})

test("keeps Grid submission unresolved when the neutral engine reports an unknown outcome", async () => {
  const fixture = createFixture()
  fixture.startup.clock.now = 31_000
  let submissionCalls = 0
  const unknown = new Error("Broker outcome unknown")
  unknown.outcomeUnknown = true
  unknown.clientOrderId = "unknown-grid-client"
  fixture.engine.submitStrategyDecision = async () => {
    submissionCalls += 1
    return {
      ok: false,
      errors: [unknown],
    }
  }

  const runtime = fixture.startup.gridRuntimes.get("BTCUSDT")
  await runtime.observePrice({ currentPrice: "11" })

  assert.equal(submissionCalls, 1)
  assert.equal(runtime.getSnapshot().submissionUnresolved, true)
  assert.equal(
    runtime.getSnapshot().unresolvedSubmissionOrder.clientOrderId,
    "unknown-grid-client",
  )
})

test("does not resolve an unknown Grid submission against an unrelated terminal order at the same price", async () => {
  const unrelatedTerminalOrder = {
    market: { symbol: "BTCUSDT" },
    brokerOrderId: "previous-grid-order",
    clientOrderId: "previous-grid-client",
    side: "BUY",
    type: "LIMIT",
    status: "CANCELED",
    quantity: { amount: "1" },
    price: { amount: "10" },
  }
  const fixture = createFixture({ orders: [unrelatedTerminalOrder] })
  fixture.startup.clock.now = 31_000
  const unknown = new Error("Broker outcome unknown")
  unknown.outcomeUnknown = true
  fixture.engine.submitStrategyDecision = async () => ({
    ok: false,
    errors: [unknown],
  })

  const runtime = fixture.startup.gridRuntimes.get("BTCUSDT")
  await runtime.observePrice({ currentPrice: "11" })
  assert.equal(runtime.getSnapshot().submissionUnresolved, true)

  await assert.rejects(
    runtime.stop(),
    /Grid shutdown cannot prove the unresolved submission reached a terminal broker state/,
  )
  assert.equal(runtime.getSnapshot().stopping, true)
  assert.equal(runtime.getSnapshot().submissionUnresolved, true)
})

test("fails startup when a restored FILLED Grid order has not been processed", async () => {
  const order = {
    market: { symbol: "BTCUSDT" },
    brokerOrderId: "filled-grid-buy",
    clientOrderId: "filled-grid-client",
    side: "BUY",
    type: "LIMIT",
    status: "FILLED",
    quantity: { amount: "1" },
    price: { amount: "11" },
  }
  const fixture = createFixture({ orders: [order] })
  const settingsId = fixture.startup.gridSettingsIds.get("BTCUSDT")
  fixture.engine.getOrderOwnership = () => ({
    strategyId: StrategyId.GRID,
    positionId: settingsId,
    purpose: "GRID_BUY",
  })

  fixture.composition.restoreOwnedOrders()
  await assert.rejects(
    fixture.composition.reconcileRestoredOrders(),
    (error) => error instanceof GridRuntimeError
      && error.code === GRID_RUNTIME_ERROR_CODES.STARTUP_RECONCILIATION_INCOMPLETE,
  )
})

test("fails closed when startup reconciliation throws", async () => {
  const fixture = createFixture()
  const failure = new Error("authoritative Grid reconciliation failed")
  fixture.engine.reconcileOwnedOrders = async () => {
    throw failure
  }

  await assert.rejects(
    fixture.composition.reconcileRestoredOrders(),
    (error) => error === failure,
  )
  assert.equal(
    fixture.startup.gridRuntimes.get("BTCUSDT").getSnapshot().stopping,
    false,
  )
})

test("fails closed when a Grid-owned order cancellation is rejected", async () => {
  const order = {
    market: { symbol: "BTCUSDT" },
    brokerOrderId: "grid-cancel-rejected",
    clientOrderId: "grid-cancel-client",
    status: "NEW",
    side: "BUY",
    type: "LIMIT",
    price: { amount: "11" },
    quantity: { amount: "1" },
  }
  const fixture = createFixture({ orders: [order] })
  const settingsId = fixture.startup.gridSettingsIds.get("BTCUSDT")
  fixture.engine.getOrderOwnership = () => ({
    strategyId: StrategyId.GRID,
    positionId: settingsId,
    purpose: "GRID_BUY",
  })
  fixture.engine.cancelOwnedOrder = async () => ({
    ok: false,
    errors: [new Error("Grid cancellation rejected")],
  })

  fixture.composition.restoreOwnedOrders()
  await fixture.composition.reconcileRestoredOrders()
  await assert.rejects(
    fixture.startup.gridRuntimes.get("BTCUSDT").stop(),
    /Grid cancellation rejected|Grid-owned order cancellation was not acknowledged|Grid shutdown left owned orders active/,
  )
  assert.equal(
    fixture.startup.gridRuntimes.get("BTCUSDT").getSnapshot().stopping,
    true,
    "A failed cancellation must leave Grid shutdown fail-closed.",
  )
})

test("keeps an explicitly classified definite Grid rejection recoverable", async () => {
  const fixture = createFixture()
  fixture.startup.clock.now = 31_000
  fixture.engine.submitStrategyDecision = async () => ({
    ok: false,
    errors: [Object.assign(new Error("definite broker filter rejection"), {
      code: "DEFINITE_EXCHANGE_FILTER_REJECTED",
    })],
  })

  const runtime = fixture.startup.gridRuntimes.get("BTCUSDT")
  await runtime.observePrice({ currentPrice: "11" })

  assert.equal(runtime.getSnapshot().submissionUnresolved, false)
  assert.equal(runtime.getSnapshot().levels.get("10").orders.length, 0)
})

test("retains an unclassified Grid submission failure as UNKNOWN until reconciliation", async () => {
  const fixture = createFixture()
  fixture.startup.clock.now = 31_000
  fixture.engine.submitStrategyDecision = async () => ({
    ok: false,
    errors: [new Error("broker transport closed before acknowledgement")],
  })

  const runtime = fixture.startup.gridRuntimes.get("BTCUSDT")
  await runtime.observePrice({ currentPrice: "11" })

  assert.equal(runtime.getSnapshot().submissionUnresolved, true)
  assert.deepEqual(runtime.getSnapshot().unresolvedSubmissionOrder, {
    side: "BUY",
    price: "10",
  })
  assert.equal(runtime.getSnapshot().levels.get("10").orders.length, 0)
})

test("preserves a deferred Grid submission without treating it as an acknowledgement", async () => {
  const fixture = createFixture()
  fixture.startup.clock.now = 31_000
  fixture.engine.submitStrategyDecision = async () => ({
    ok: true,
    data: { deferred: true },
  })

  const runtime = fixture.startup.gridRuntimes.get("BTCUSDT")
  await runtime.observePrice({ currentPrice: "11" })

  assert.equal(runtime.getSnapshot().submissionUnresolved, false)
  assert.equal(runtime.getSnapshot().levels.get("10").orders.length, 0)
})

test("marks a successful engine response without an acknowledged order as unresolved", async () => {
  const fixture = createFixture()
  fixture.startup.clock.now = 31_000
  fixture.engine.submitStrategyDecision = async () => ({
    ok: true,
    data: { submittedOrders: [] },
  })

  const runtime = fixture.startup.gridRuntimes.get("BTCUSDT")
  await runtime.observePrice({ currentPrice: "11" })

  assert.equal(runtime.getSnapshot().submissionUnresolved, true)
})

test("does not cancel a Grid-owned order without a broker order id", async () => {
  const order = {
    market: { symbol: "BTCUSDT" },
    clientOrderId: "grid-client-without-broker-id",
    status: "NEW",
    side: "BUY",
    type: "LIMIT",
    price: { amount: "11" },
    quantity: { amount: "1" },
  }
  const fixture = createFixture({ orders: [order] })
  fixture.engine.getOrderOwnership = () => ({
    strategyId: StrategyId.GRID,
    positionId: fixture.startup.gridSettingsIds.get("BTCUSDT"),
  })
  fixture.composition.restoreOwnedOrders()

  await assert.rejects(
    fixture.startup.gridRuntimes.get("BTCUSDT").stop(),
    /Grid-owned order has no broker identity and cannot be safely cancelled/,
  )
})

test("fails closed when a Grid-owned order cancellation throws", async () => {
  const order = {
    market: { symbol: "BTCUSDT" },
    brokerOrderId: "grid-cancel-throws",
    clientOrderId: "grid-client-cancel-throws",
    status: "NEW",
    side: "BUY",
    type: "LIMIT",
    price: { amount: "11" },
    quantity: { amount: "1" },
  }
  const fixture = createFixture({ orders: [order] })
  fixture.engine.getOrderOwnership = () => ({
    strategyId: StrategyId.GRID,
    positionId: fixture.startup.gridSettingsIds.get("BTCUSDT"),
  })
  fixture.engine.cancelOwnedOrder = async () => {
    throw new Error("Grid cancellation transport failed")
  }
  fixture.composition.restoreOwnedOrders()
  await fixture.composition.reconcileRestoredOrders()

  await assert.rejects(
    fixture.startup.gridRuntimes.get("BTCUSDT").stop(),
    /Grid cancellation transport failed|Grid-owned order cancellation was not acknowledged|Grid shutdown left owned orders active/,
  )
})

test("confirms an unknown Grid submission only after its exact broker and client identity is terminal", async () => {
  const order = {
    market: { symbol: "BTCUSDT" },
    brokerOrderId: "confirmed-broker-order",
    clientOrderId: "confirmed-client-order",
    side: "BUY",
    type: "LIMIT",
    status: "CANCELED",
    quantity: { amount: "1" },
    price: { amount: "10" },
  }
  const fixture = createFixture({ orders: [order] })
  fixture.engine.getOrderOwnership = () => ({ strategyId: StrategyId.GRID })
  fixture.startup.clock.now = 31_000
  const unknown = Object.assign(new Error("Broker outcome unknown"), {
    outcomeUnknown: true,
    clientOrderId: "confirmed-client-order",
    brokerOrderId: "confirmed-broker-order",
  })
  fixture.engine.submitStrategyDecision = async () => ({
    ok: false,
    errors: [unknown],
  })

  const runtime = fixture.startup.gridRuntimes.get("BTCUSDT")
  await runtime.observePrice({ currentPrice: "11" })
  assert.equal(runtime.getSnapshot().submissionUnresolved, true)

  const stopped = await runtime.stop()

  assert.equal(stopped.stopped, true)
  assert.equal(runtime.getSnapshot().submissionUnresolved, false)
})


function assertGridTraceDiagnostics({ debugRecords, warningRecords, errorRecords }) {
  const messages = debugRecords.map((record) => record.message)
  const expectedMessages = [
    "GRID_ORDER_TRACE diagnostics.configuration",
    "GRID_ORDER_TRACE market_price.observation.input",
    "GRID_ORDER_TRACE market_price.decision.output",
    "GRID_ORDER_TRACE order.validation.output",
    "GRID_ORDER_TRACE order.submission.input",
    "GRID_ORDER_TRACE order.submission.output",
    "GRID_ORDER_TRACE order.acknowledgement.output",
  ]
  for (const message of expectedMessages) {
    assert.ok(
      messages.includes(message),
      `Opt-in Grid diagnostics must include the ${message} lifecycle stage.`,
    )
  }
  const traceRecords = debugRecords.filter((record) =>
    record.message?.startsWith("GRID_ORDER_TRACE "))
  assert.ok(
    traceRecords.every((record) => record.strategyId === StrategyId.GRID),
    "Every Grid trace must retain canonical Grid strategy ownership.",
  )
  assert.ok(
    traceRecords.every((record) => typeof record.observedAt === "string"),
    "Every Grid trace must carry its operation observation timestamp.",
  )
  assert.ok(
    traceRecords.some((record) =>
      record.message === "GRID_ORDER_TRACE market_price.decision.output" &&
      typeof record.REASON === "string"),
    "Every Grid market-price decision must expose its human-readable REASON.",
  )
  assert.equal(
    warningRecords.length,
    0,
    "Grid diagnostic tracing must never promote DEBUG records to WARN.",
  )
  assert.equal(
    errorRecords.length,
    0,
    "A successful Grid order lifecycle must not emit error records.",
  )
}

test("emits opt-in Grid decision and order lifecycle diagnostics through DEBUG only", async () => {
  const debugRecords = []
  const warningRecords = []
  const errorRecords = []
  const startup = createScenarioStartup()
  startup.env = { DEBUG_GRID_ORDER: "enabled" }
  startup.logger = {
    debug: (record) => debugRecords.push(record),
    info: () => {},
    warn: (record) => warningRecords.push(record),
    error: (record) => errorRecords.push(record),
    system: () => {},
  }
  const resources = {
    userDataState: {
      ready: true,
      stopped: false,
      shutdownRequested: false,
      marketIntakeStopped: false,
    },
  }
  const engine = createScenarioEngine({
    orders: [],
    reconciliations: [],
  })
  createGridRuntimeComposition({ startup,
    resources,
    engine })
  startup.clock.now = 31_000

  const result = await startup.gridRuntimes.get("BTCUSDT").observePrice({
    currentPrice: "12",
  })

  assert.equal(
    result.decision.outcome,
    "ACCEPTED",
    "A ready Grid runtime past warm-up must accept its eligible initial BUY batch.",
  )
  assertGridTraceDiagnostics({
    debugRecords,
    warningRecords,
    errorRecords,
  })
})

test("keeps Grid order traces disabled unless DEBUG_GRID_ORDER is exactly enabled", async () => {
  const debugRecords = []
  const startup = createScenarioStartup()
  startup.env = { DEBUG_GRID_ORDER: "true" }
  startup.logger = {
    debug: (record) => debugRecords.push(record),
    info: () => {},
    warn: () => {},
    error: () => {},
    system: () => {},
  }
  const resources = {
    userDataState: {
      ready: true,
      stopped: false,
      shutdownRequested: false,
      marketIntakeStopped: false,
    },
  }
  createGridRuntimeComposition({
    startup,
    resources,
    engine: createScenarioEngine({
      orders: [],
      reconciliations: [],
    }),
  })
  startup.clock.now = 31_000

  await startup.gridRuntimes.get("BTCUSDT").observePrice({
    currentPrice: "12",
  })

  assert.equal(
    debugRecords.some((record) => record.message?.startsWith("GRID_ORDER_TRACE ")),
    false,
    "Grid must not emit opt-in order traces when DEBUG_GRID_ORDER is unset.",
  )
})
