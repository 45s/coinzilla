import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import nodeTest from "node:test"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
const isDirectTestExecution = process.env.NODE_TEST_CONTEXT !== undefined &&
  resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)
const test = (...[name, ...args]) => {
  if (isDirectTestExecution) {
    nodeTest(`[trading-engine.multi-market.test.js] ${name}`, ...args)
  }
}
import assert from "node:assert/strict"
import {
  Asset,
  CanonicalOrder,
  Commission,
  Fill,
  Market,
  Money,
  Order,
  Quantity,
  TradingRules,
} from "@coinzilla/entities"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
import { OrderRegistry } from "../../../../domain/orders/order-registry.js"
import { makeVolatilityProtectionWorkflow } from "../../../../use-cases/volatility-protection-workflow.js"
import { conservativeStrategyPolicy, RecoveryLedger } from "../index.js"
import { createHarvesterTradingEngine } from "../../../../bootstrap/create-harvester-trading-engine.js"
import { createLatestTransitionEvaluator } from "../../../../bootstrap/create-latest-transition-evaluator.js"

const quoteAsset = new Asset({ id: "asset:USDT",
code: "USDT" })
const feeAsset = new Asset({ id: "asset:BNB",
code: "BNB" })
const dogeAsset = new Asset({ id: "asset:DOGE",
code: "DOGE" })
const solAsset = new Asset({ id: "asset:SOL",
code: "SOL" })
const adaAsset = new Asset({ id: "asset:ADA",
code: "ADA" })
const linkAsset = new Asset({
  id: "asset:LINK",
  code: "LINK",
})
const zroAsset = new Asset({
  id: "asset:ZRO",
  code: "ZRO",
})
const markets = [
  new Market({
  venue: "binance",
  symbol: "DOGEUSDT",
baseAsset: dogeAsset,
quoteAsset }),
  new Market({
  venue: "binance",
  symbol: "SOLUSDT",
baseAsset: solAsset,
quoteAsset }),
  new Market({
  venue: "binance",
  symbol: "ADAUSDT",
baseAsset: adaAsset,
quoteAsset }),
  new Market({
  venue: "binance",
  symbol: "LINKUSDT",
baseAsset: linkAsset,
quoteAsset }),
  new Market({
  venue: "binance",
  symbol: "ZROUSDT",
baseAsset: zroAsset,
quoteAsset }),
]
const marketsBySymbol = new Map(markets.map((market) => [market.symbol, market]))
const marketsById = new Map(markets.map((market) => [market.id, market]))
const assetsById = new Map([
  [quoteAsset.id, quoteAsset],
  [feeAsset.id, feeAsset],
  [dogeAsset.id, dogeAsset],
  [solAsset.id, solAsset],
  [adaAsset.id, adaAsset],
  [linkAsset.id, linkAsset],
  [zroAsset.id, zroAsset],
])

function makeMarketMetadata(market) {
  return {
    market,
    metadataCapturedAt: Date.now(),
    orderType: "LIMIT_MAKER",
    supportedOrderTypes: ["LIMIT_MAKER", "LIMIT"],
    unvalidatedConstraints: [],
    tradingRules: new TradingRules({
      market,
      constraints: [
        { type: "PRICE_INCREMENT",
status: "SUPPORTED",
value: new Money({ amount: "0.01",
asset: quoteAsset }) },
        { type: "QUANTITY_INCREMENT",
status: "SUPPORTED",
value: new Quantity({ amount: "0.1",
asset: market.baseAsset }) },
        { type: "MIN_QUANTITY",
status: "SUPPORTED",
value: new Quantity({ amount: "0.1",
asset: market.baseAsset }) },
        { type: "MIN_NOTIONAL",
status: "SUPPORTED",
value: new Money({ amount: "5",
asset: quoteAsset }) },
      ],
    }),
  }
}

function makeMarketMetadataWithMinimumNotional({ market, minimumNotional } = {}) {
  const metadata = makeMarketMetadata(market)
  return {
    ...metadata,
    tradingRules: new TradingRules({
      market,
      constraints: metadata.tradingRules.constraints.map((constraint) =>
        constraint.type === "MIN_NOTIONAL"
          ? {
            ...constraint,
            value: new Money({
              amount: minimumNotional,
              asset: quoteAsset,
            }),
          }
          : constraint,
      ),
    }),
  }
}

function createRecoverySellTestStrategyPolicy({ onEvaluate, lastBuyPrice = "100" } = {}) {
  const withSeededVwap = (input = {}) => ({
    ...input,
    lastBuyPrice,
  })
  return {
    ...conservativeStrategyPolicy,
    evaluate: (input) => {
      onEvaluate?.(input)
      return conservativeStrategyPolicy.evaluate(withSeededVwap(input))
    },
    evaluateTrailingBuyRepricing: (input) =>
      conservativeStrategyPolicy.evaluateTrailingBuyRepricing(withSeededVwap(input)),
  }
}

function createHarnessAppConfig({
  externalOrdersPolicyBySymbol = {},
  symbols = ["DOGEUSDT", "SOLUSDT"],
} = {}) {
  return {
    strategies: {
      [StrategyId.COIN_GRABBER]: {
        enabled: true,
        settings: { conservative: { enabled: true },
aggressive: { enabled: false } },
        pairs: Object.fromEntries(markets.filter((market) => symbols.includes(market.symbol)).map((market) => [market.symbol, {
          enabled: true,
          enableVolatilityProtection: true,
          ...(externalOrdersPolicyBySymbol[market.symbol] === undefined
            ? {}
            : { externalOrdersPolicy: externalOrdersPolicyBySymbol[market.symbol] }),
          investmentLimit: "1000",
          orderQuantity: "1",
          keepQuantity: 0.1,
          minProfit: market.symbol === "DOGEUSDT" ? 0.1 : 0.01,
          priceStepPercent: 0.05,
          fees: {
            makerRate: "0",
            takerRate: "0.00075",
          },
        }])),
      },
    },
  }
}

function createHarnessBroker({ orders, cancelledOrderIds, brokerOverrides = {} } = {}) {
  return {
    placeOrder: async ({ order }) => {
      orders.push(order)
      const market = marketsBySymbol.get(order.symbol)
      return {
        ok: true,
        data: new CanonicalOrder({
          clientOrderId: order.clientOrderId,
          brokerOrderId: `broker-${  order.clientOrderId}`,
          market,
          side: order.side,
          type: order.type,
          limitPrice: new Money({ amount: order.price,
asset: market.quoteAsset }),
          originalQuantity: new Quantity({ amount: order.quantity,
asset: market.baseAsset }),
          executedQuantity: new Quantity({ amount: "0",
asset: market.baseAsset }),
          status: "OPEN",
          createdAt: 1,
          acknowledgedAt: 1,
          updatedAt: 1,
        }),
      }
    },
    cancelOrder: async ({ order }) => {
      cancelledOrderIds?.push(order.brokerOrderId)
      return {
      ok: true,
      data: new CanonicalOrder({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
        market: order.market,
        side: order.side,
        type: order.type,
        limitPrice: order.limitPrice,
        originalQuantity: order.originalQuantity,
        executedQuantity: order.executedQuantity,
        status: "CANCELED",
        createdAt: order.createdAt,
        acknowledgedAt: order.acknowledgedAt,
        updatedAt: 2,
        completedAt: 2,
      }),
    }
    },
    getFills: async () => ({ ok: true,
data: [] }),
    ...brokerOverrides,
    getSymbolFilters: brokerOverrides.getSymbolFilters ?? (async ({ symbol }) => ({
      ok: true,
      data: makeMarketMetadata(marketsBySymbol.get(symbol)),
    })),
  }
}

function createHarnessAccountSnapshot({ quoteFreeBalance, baseFreeBalance }) {
  return () => ({
    getFreeBalance: ({ assetId }) => new Quantity({
      amount: assetId === quoteAsset.id ? quoteFreeBalance : baseFreeBalance,
      asset: assetsById.get(assetId),
    }),
    getPortfolioBaseQuantityBaseline: () => "0",
    getCommittedQuoteBalanceBaseline: () => "0",
    getCommittedBaseBalanceBaseline: () => "0",
  })
}

function createHarnessAccountingPorts({ accountedFillIds, accountedFills }) {
  return {
    updateTradingAccounting: async ({ fill }) => {
      if (accountedFillIds.has(fill.id)) {
        return {
          ok: true,
          data: {
            applied: false,
            duplicate: true,
          },
        }
      }
      accountedFillIds.add(fill.id)
      accountedFills.push(fill)
      return {
        ok: true,
        data: {
          applied: true,
          duplicate: false,
        },
      }
    },
    completeRecoveryCycle: async () => ({
      ok: true,
      data: {
        eligible: true,
        freeQuantity: "0.1",
        realizedNetProfit: "1",
      },
    }),
  }
}

function createHarnessEnginePorts({
  portfolio,
  recoveryLedgersByMarket,
  metadataBySymbol,
  quoteFreeBalance,
  baseFreeBalance,
  accountedFillIds,
  accountedFills,
  pauses,
  volatilityProtectionEnabled,
  onUnownedExternalOrderObserved,
  hasUnownedOpenOrdersForSymbol,
  onOperationalStateCancellationIntent = async () => ({
    ok: true,
    data: { durable: true },
  }),
  onOperationalStateCancellationOutcome = async () => ({
    ok: true,
    data: { durable: true },
  }),
}) {
  return {
    getPortfolio: () => portfolio,
    hasUnownedOpenOrdersForSymbol,
    getRecoveryLedger: ({ marketId }) =>
      recoveryLedgersByMarket.get(marketId) ?? RecoveryLedger.empty({ market: marketsById.get(marketId) }),
    getMarketMetadata: ({ symbol }) => metadataBySymbol.get(symbol),
    getAccountSnapshot: createHarnessAccountSnapshot({
      quoteFreeBalance,
      baseFreeBalance,
    }),
    ...createHarnessAccountingPorts({
      accountedFillIds,
      accountedFills,
    }),
    canTrade: () => true,
    isMarketPriceFresh: () => true,
    isMarketBookFresh: () => true,
    onUnownedExternalOrderObserved,
    onOperationalStateCancellationIntent,
    onOperationalStateCancellationOutcome,
    isStopping: () => false,
    onPause: async ({ symbol, reason }) => pauses.push({
      symbol,
      reason,
    }),
    getVolatilityData: volatilityProtectionEnabled
      ? () => ({
          ok: false,
          error: new Error("test volatility snapshot unavailable"),
        })
      : undefined,
  }
}

const testEventPublisher = Object.freeze({
  publish: () => ({ ok: true }),
  flush: async () => ({
    ok: true,
    durable: true,
  }),
  flushWrites: async () => ({
    ok: true,
    durable: true,
  }),
})

function createHarnessEngine({
  broker,
  portfolio,
  strategyPolicy,
  appConfig,
  recoveryLedgersByMarket,
  metadataBySymbol,
  quoteFreeBalance,
  baseFreeBalance,
  accountedFillIds,
  accountedFills,
  pauses,
  volatilityProtectionEnabled,
  onUnownedExternalOrderObserved,
  hasUnownedOpenOrdersForSymbol,
  onOperationalStateCancellationIntent,
  onOperationalStateCancellationOutcome,
  initialState,
  eventPublisher,
} = {}) {
  return createHarvesterTradingEngine({
    createLatestTransitionEvaluator,
    broker,
    strategyPolicy,
    appConfig,
    eventPublisher: eventPublisher ?? testEventPublisher,
    ...createHarnessEnginePorts({
      portfolio,
      recoveryLedgersByMarket,
      metadataBySymbol,
      quoteFreeBalance,
      baseFreeBalance,
      accountedFillIds,
      accountedFills,
      pauses,
      volatilityProtectionEnabled,
      onUnownedExternalOrderObserved,
      hasUnownedOpenOrdersForSymbol,
      onOperationalStateCancellationIntent,
      onOperationalStateCancellationOutcome,
    }),
    initialState,
  })
}

async function initializeHarnessBooks({ engine, symbols = ["DOGEUSDT", "SOLUSDT"] } = {}) {
  for (const market of markets.filter((candidate) => symbols.includes(candidate.symbol))) {
    await engine.processBookTicker({
      symbol: market.symbol,
      bookTicker: {
        symbol: market.symbol,
        bestBidPrice: "0.01",
        bestBidQuantity: "1",
        bestAskPrice: "1000",
        bestAskQuantity: "1",
        timestamp: 1,
      },
    })
  }
}

async function finishHarness({ engine, symbols, orders, pauses, accountedFills, cancelledOrderIds }) {
  await initializeHarnessBooks({
    engine,
    symbols,
  })
  return {
    engine,
    orders,
    pauses,
    accountedFills,
    cancelledOrderIds,
  }
}

export async function createHarness({
  quoteFreeBalance = "10000",
  baseFreeBalance = "10000",
  portfolio: initialPortfolio,
  initialState,
  strategyPolicy = conservativeStrategyPolicy,
  recoveryLedgersByMarket = new Map(),
  volatilityProtectionEnabled = false,
  externalOrdersPolicyBySymbol = {},
  onUnownedExternalOrderObserved,
  hasUnownedOpenOrdersForSymbol,
  onOperationalStateCancellationIntent,
  onOperationalStateCancellationOutcome,
  eventPublisher,
  brokerOverrides,
  symbols = ["DOGEUSDT", "SOLUSDT"],
} = {}) {
  const orders = [], cancelledOrderIds = [], pauses = []
  const accountedFillIds = new Set(), accountedFills = []
  const portfolio = initialPortfolio ?? new Portfolio()
  const metadataBySymbol = new Map(markets.filter((market) => symbols.includes(market.symbol))
    .map((market) => [market.symbol, makeMarketMetadata(market)]))
  const appConfig = createHarnessAppConfig({
    externalOrdersPolicyBySymbol,
    symbols,
  })
  const broker = createHarnessBroker({
    orders,
    cancelledOrderIds,
    brokerOverrides,
  })
  const engine = createHarnessEngine({
    broker,
    portfolio,
    strategyPolicy,
    appConfig,
    recoveryLedgersByMarket,
    metadataBySymbol,
    quoteFreeBalance,
    baseFreeBalance,
    accountedFillIds,
    accountedFills,
    pauses,
    volatilityProtectionEnabled,
    onUnownedExternalOrderObserved,
    hasUnownedOpenOrdersForSymbol,
    onOperationalStateCancellationIntent,
    onOperationalStateCancellationOutcome,
    initialState,
    eventPublisher,
  })
  return finishHarness({
    engine,
    symbols,
    orders,
    pauses,
    accountedFills,
    cancelledOrderIds,
  })
}

async function startBothMarkets({ engine, symbols = ["DOGEUSDT", "SOLUSDT"] } = {}) {
  for (const market of markets.filter((candidate) => symbols.includes(candidate.symbol))) {
    const result = await engine.processMarketPrice({
      symbol: market.symbol,
      priceEvent: { symbol: market.symbol,
price: "100",
timestamp: 1 },
    })
    assert.equal(result.ok, true, result.errors?.map((error) => error.message).join("; ") ?? "Market evaluation failed")
  }
}


function makeOpenOrderSnapshot({ ownedOrder }) {
  const openOrder = new Order({
    symbol: ownedOrder.market.symbol,
    type: ownedOrder.type,
    side: ownedOrder.side,
    quantity: Number(ownedOrder.originalQuantity.amount),
    price: Number(ownedOrder.limitPrice.amount),
    id: ownedOrder.brokerOrderId,
    clientOrderId: ownedOrder.clientOrderId,
  })
  openOrder.originalQuantity = ownedOrder.originalQuantity.amount
  openOrder.executedQuantity = ownedOrder.executedQuantity.amount
  openOrder.status = ownedOrder.executedQuantity.amount === "0" ? "NEW" : "PARTIALLY_FILLED"
  return openOrder
}

async function createReconciliationHarness({
  symbols = ["DOGEUSDT", "SOLUSDT"],
  startSymbols = symbols,
} = {}) {
  const harnessState = { engine: undefined }
  const brokerOverrides = {
    getOpenOrders: async ({ symbol }) => ({
      ok: true,
      data: harnessState.engine.getOrders()
        .filter((ownedOrder) => ownedOrder.market.symbol === symbol)
        .map((ownedOrder) => makeOpenOrderSnapshot({ ownedOrder })),
    }),
    getCanonicalOrderHistory: async ({ symbol, orderId }) => {
      const ownedOrder = harnessState.engine.getOrders().find((order) =>
        order.market.symbol === symbol && order.brokerOrderId === orderId)
      return {
        ok: true,
        data: ownedOrder ? [ownedOrder] : [],
      }
    },
    getFills: async () => ({
      ok: true,
      data: [],
    }),
  }
  const harness = await createHarness({
    brokerOverrides,
    symbols,
  })
  harnessState.engine = harness.engine
  await startBothMarkets({
    engine: harnessState.engine,
    symbols: startSymbols,
  })
  return harness
}

function createUnownedSolOrder() {
  return new CanonicalOrder({
    clientOrderId: "manual-sol-client",
    brokerOrderId: "manual-sol-order",
    market: marketsBySymbol.get("SOLUSDT"),
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: new Money({ amount: "99.95",
asset: quoteAsset }),
    originalQuantity: new Quantity({ amount: "1",
asset: solAsset }),
    executedQuantity: new Quantity({ amount: "0",
asset: solAsset }),
    status: "OPEN",
    createdAt: 1,
    acknowledgedAt: 1,
    updatedAt: 1,
  })
}

function makePartialFillEvent({ order, tradeId, quantity, quoteQuantity, commissionAmount = "0.01", commissionAsset = feeAsset }) {
  const executedOrder = new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    market: order.market,
    side: order.side,
    type: order.type,
    limitPrice: order.limitPrice,
    originalQuantity: order.originalQuantity,
    executedQuantity: new Quantity({ amount: quantity,
asset: order.market.baseAsset }),
    status: "PARTIALLY_FILLED",
    createdAt: order.createdAt,
    acknowledgedAt: order.acknowledgedAt,
    updatedAt: 2,
  })
  const fill = new Fill({
    tradeId,
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    market: order.market,
    side: order.side,
    price: order.limitPrice,
    quantity: new Quantity({ amount: quantity,
asset: order.market.baseAsset }),
    quoteQuantity: new Money({ amount: quoteQuantity,
asset: order.market.quoteAsset }),
    commissions: [new Commission({
      amount: new Money({
        amount: commissionAmount,
        asset: commissionAsset,
      }),
    })],
    commissionStatus: "COMPLETE",
    executedAt: 2,
  })
  return { executionType: "TRADE",
executedOrder,
fill }
}

test("publishes verified ownership with the acknowledged order history event", async () => {
  const events = []
  const { engine } = await createHarness({
    symbols: ["DOGEUSDT"],
    eventPublisher: {
      publish: (event) => {
        events.push(event)
        return { ok: true }
      },
      flush: async () => ({
        ok: true,
        durable: true,
      }),
      flushWrites: async () => ({
        ok: true,
        durable: true,
      }),
    },
  })
  await startBothMarkets({
    engine,
    symbols: ["DOGEUSDT"],
  })

  const submittedEvent = events.find(({ name }) => name === "order.submitted")
  assert.ok(submittedEvent, "An acknowledged order must publish its submitted lifecycle event.")
  assert.equal(submittedEvent.data.ownership?.strategyId, StrategyId.COIN_GRABBER, "The submitted event must retain the registered strategy.")
  assert.equal(typeof submittedEvent.data.ownership?.positionId, "string", "The submitted event must retain the registered Position.")
  assert.equal(typeof submittedEvent.data.ownership?.purpose, "string", "The submitted event must retain the registered order purpose.")
})

test("publishes verified ownership with a broker-confirmed cancellation event", async () => {
  const events = []
  const { engine } = await createHarness({
    symbols: ["DOGEUSDT"],
    eventPublisher: {
      publish: (event) => {
        events.push(event)
        return { ok: true }
      },
      flush: async () => ({
        ok: true,
        durable: true,
      }),
      flushWrites: async () => ({
        ok: true,
        durable: true,
      }),
    },
  })
  await startBothMarkets({
    engine,
    symbols: ["DOGEUSDT"],
  })
  const cancellation = await engine.cancelOwnedBuyOrdersForShutdown({
    symbol: "DOGEUSDT",
  })
  assert.equal(cancellation.ok, true, "The owned BUY cancellation must be confirmed by the test broker.")

  const cancelledEvent = events.find(({ name }) => name === "order.cancelled")
  assert.ok(cancelledEvent, "A broker-confirmed cancellation must publish its lifecycle event.")
  assert.equal(cancelledEvent.data.ownership?.strategyId, StrategyId.COIN_GRABBER, "The cancellation event must retain the registered strategy.")
  assert.equal(typeof cancelledEvent.data.ownership?.positionId, "string", "The cancellation event must retain the registered Position.")
  assert.equal(typeof cancelledEvent.data.ownership?.purpose, "string", "The cancellation event must retain the registered order purpose.")
})

test("publishes verified ownership with an unconfirmed cancellation failure", async () => {
  const events = []
  const { engine } = await createHarness({
    symbols: ["DOGEUSDT"],
    brokerOverrides: {
      cancelOrder: async () => {
        throw new Error("test cancellation transport failure")
      },
    },
    eventPublisher: {
      publish: (event) => {
        events.push(event)
        return { ok: true }
      },
      flush: async () => ({
        ok: true,
        durable: true,
      }),
      flushWrites: async () => ({
        ok: true,
        durable: true,
      }),
    },
  })
  await startBothMarkets({
    engine,
    symbols: ["DOGEUSDT"],
  })
  const cancellation = await engine.cancelOwnedBuyOrdersForShutdown({
    symbol: "DOGEUSDT",
  })
  assert.equal(cancellation.ok, false, "A thrown broker cancellation must remain unconfirmed.")

  const failedEvent = events.find(({ name }) => name === "order.cancel_failed")
  assert.ok(failedEvent, "An unconfirmed cancellation must publish its lifecycle failure event.")
  assert.equal(failedEvent.data.ownership?.strategyId, StrategyId.COIN_GRABBER, "The cancellation failure event must retain the registered strategy.")
  assert.equal(typeof failedEvent.data.ownership?.positionId, "string", "The cancellation failure event must retain the registered Position.")
  assert.equal(typeof failedEvent.data.ownership?.purpose, "string", "The cancellation failure event must retain the registered order purpose.")
})

test("shared quote-asset BUY commitments are reserved across markets", async () => {
  const { engine, orders } = await createHarness({ quoteFreeBalance: "150" })
  const [dogeResult, solResult] = await Promise.all([
    engine.processMarketPrice({
      symbol: "DOGEUSDT",
      priceEvent: { symbol: "DOGEUSDT",
price: "100",
timestamp: 1 },
    }),
    engine.processMarketPrice({
      symbol: "SOLUSDT",
      priceEvent: { symbol: "SOLUSDT",
price: "100",
timestamp: 1 },
    }),
  ])

  assert.equal(dogeResult.ok, true)
  assert.equal(solResult.ok, true)
  const deferred = [dogeResult, solResult].find((result) => result.data.waitingForAvailableQuoteBalance)
  assert.ok(deferred)
  assert.equal(deferred.data.deferredActions[0].reason, "INSUFFICIENT_QUOTE_BALANCE")
  assert.equal(orders.length, 1)
  assert.ok(["DOGEUSDT", "SOLUSDT"].includes(orders[0].symbol))
  assert.equal(engine.getOrders().length, 1)
  assert.equal(orders.length, 1)
})

test("shared quote cash flow from another market reduces the account-wide BUY budget", async () => {
  const priorDogeBuy = new Fill({
    tradeId: "prior-doge-buy",
    brokerOrderId: "broker-prior-doge-buy",
    clientOrderId: "prior-doge-client",
    market: marketsBySymbol.get("DOGEUSDT"),
    side: "BUY",
    price: new Money({ amount: "99.95",
asset: quoteAsset }),
    quantity: new Quantity({ amount: "1",
asset: dogeAsset }),
    quoteQuantity: new Money({ amount: "99.95",
asset: quoteAsset }),
    commissions: [],
    commissionStatus: "COMPLETE",
    executedAt: 1,
  })
  const {portfolio} = new Portfolio().applyFill({ fill: priorDogeBuy,
strategyId: StrategyId.COIN_GRABBER })
  const { engine, orders } = await createHarness({
    quoteFreeBalance: "150",
    portfolio,
  })

  const result = await engine.processMarketPrice({
    symbol: "SOLUSDT",
    priceEvent: { symbol: "SOLUSDT",
price: "100",
timestamp: 1 },
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.waitingForAvailableQuoteBalance, true)
  assert.equal(result.data.deferredActions[0].reason, "INSUFFICIENT_QUOTE_BALANCE")
  assert.equal(orders.length, 0)
})

test("a newly observed external order triggers symbol-scoped reconciliation without halting other markets", async () => {
  const externalOrderObservations = []
  const { engine, pauses, accountedFills } = await createHarness({
    externalOrdersPolicyBySymbol: { SOLUSDT: "block" },
    onUnownedExternalOrderObserved: ({ order }) => {
      externalOrderObservations.push({
        symbol: order.market.symbol,
        clientOrderId: order.clientOrderId,
      })
    },
  })
  await startBothMarkets({ engine })
  const dogeOrder = engine.getOrders().find((order) => order.market.symbol === "DOGEUSDT")
  const unownedSolOrder = createUnownedSolOrder()

  const unowned = await engine.processUserDataEvent({
    event: { eventType: "executionReport",
executedOrder: unownedSolOrder },
  })
  assert.equal(unowned.ok, true,
    "A manual external order under BLOCK policy must be isolated to its symbol instead of failing the shared user-data stream.")
  assert.equal(unowned.data.ignored, true,
    "An unowned external order must remain outside Harvester order ownership and accounting.")
  assert.equal(unowned.data.externalOrderReconciliationPending, true,
    "The affected symbol must remain guarded while an authoritative account-wide open-order snapshot is pending.")
  assert.deepEqual(externalOrderObservations, [{
    symbol: "SOLUSDT",
    clientOrderId: "manual-sol-client",
  }], "The engine must request authoritative reconciliation for the exact symbol and client identity observed.")
  assert.deepEqual(pauses, [],
    "A manual external order must not create a terminal accounting pause or halt unrelated user-data processing.")
  assert.deepEqual(accountedFills, [],
    "An unowned external order report must never be applied to Harvester Portfolio or RecoveryLedger.")

  const dogeFillEvent = makePartialFillEvent({
    order: dogeOrder,
    tradeId: "doge-execution-1",
    quantity: "0.4",
    quoteQuantity: "39.98",
  })
  const accepted = await engine.processUserDataEvent({ event: dogeFillEvent })

  assert.equal(accepted.ok, true,
    "A DOGE execution on an unaffected market must continue through the same user-data stream.")
  assert.equal(accepted.data.waitingForFullFill, true,
    "The unaffected DOGE BUY must retain its ordinary partial-fill lifecycle.")
  assert.deepEqual(accountedFills.map((fill) => fill.tradeId), ["doge-execution-1"],
    "Only the owned DOGE fill may reach Harvester accounting in this scenario.")
  assert.deepEqual(engine.getPausedMarkets(), [],
    "External-order isolation must not turn a manual SOL order into a sticky strategy pause.")
})

test("accounts the same broker trade ID independently for different markets", async () => {
  const { engine, accountedFills } = await createHarness()
  await startBothMarkets({ engine })
  const dogeOrder = engine.getOrders().find((order) => order.market.symbol === "DOGEUSDT")
  const solOrder = engine.getOrders().find((order) => order.market.symbol === "SOLUSDT")
  const dogeEvent = makePartialFillEvent({
    order: dogeOrder,
    tradeId: "shared-trade-id",
    quantity: "0.4",
    quoteQuantity: "39.98",
  })
  const solEvent = makePartialFillEvent({
    order: solOrder,
    tradeId: "shared-trade-id",
    quantity: "0.3",
    quoteQuantity: "29.985",
  })

  assert.notEqual(
    dogeEvent.fill.id,
    solEvent.fill.id,
    "Canonical Fill identity must include market identity even when two markets reuse the same broker trade ID.",
  )
  const dogeResult = await engine.processUserDataEvent({ event: dogeEvent })
  const solResult = await engine.processUserDataEvent({ event: solEvent })

  assert.equal(
    dogeResult.ok,
    true,
    "The DOGEUSDT execution must be accepted for its own market-scoped Fill identity.",
  )
  assert.equal(
    solResult.ok,
    true,
    "The SOLUSDT execution must be accepted independently even though its trade ID matches the DOGEUSDT execution.",
  )
  assert.deepEqual(
    accountedFills.map((fill) => ({ symbol: fill.market.symbol,
tradeId: fill.tradeId })),
    [
      { symbol: "DOGEUSDT",
tradeId: "shared-trade-id" },
      { symbol: "SOLUSDT",
tradeId: "shared-trade-id" },
    ],
    "Both executions must reach accounting; deduplication by raw tradeId alone must not suppress the second market's fill.",
  )
  assert.deepEqual(
    engine.getPausedMarkets(),
    [],
    "Reusing a trade ID across markets is valid and must not pause either market.",
  )
})

test("duplicate fills and stale order updates do not double-account across markets", async () => {
  const { engine, pauses, accountedFills } = await createHarness()
  await startBothMarkets({ engine })
  const dogeOrder = engine.getOrders().find((order) => order.market.symbol === "DOGEUSDT")
  const solOrder = engine.getOrders().find((order) => order.market.symbol === "SOLUSDT")
  const dogeEvent = makePartialFillEvent({
    order: dogeOrder,
    tradeId: "doge-execution-2",
    quantity: "0.4",
    quoteQuantity: "39.98",
  })
  const solEvent = makePartialFillEvent({
    order: solOrder,
    tradeId: "sol-execution-1",
    quantity: "0.3",
    quoteQuantity: "29.985",
  })

  const dogeResult = await engine.processUserDataEvent({ event: dogeEvent })
  const solResult = await engine.processUserDataEvent({ event: solEvent })
  const duplicate = await engine.processUserDataEvent({ event: dogeEvent })
  const staleOpen = new CanonicalOrder({
    clientOrderId: dogeOrder.clientOrderId,
    brokerOrderId: dogeOrder.brokerOrderId,
    market: dogeOrder.market,
    side: dogeOrder.side,
    type: dogeOrder.type,
    limitPrice: dogeOrder.limitPrice,
    originalQuantity: dogeOrder.originalQuantity,
    executedQuantity: new Quantity({ amount: "0",
asset: dogeAsset }),
    status: "OPEN",
    createdAt: dogeOrder.createdAt,
    acknowledgedAt: dogeOrder.acknowledgedAt,
    updatedAt: 1,
  })
  const stale = await engine.processUserDataEvent({ event: { executedOrder: staleOpen } })

  assert.equal(dogeResult.ok, true)
  assert.equal(solResult.ok, true)
  assert.equal(duplicate.ok, true)
  assert.equal(duplicate.data.ignored, true)
  assert.equal(stale.ok, true)
  assert.equal(stale.data.ignored, true)
  assert.deepEqual(accountedFills.map((fill) => fill.tradeId), [
    "doge-execution-2",
    "sol-execution-1",
  ])
  assert.equal(engine.getOrders().find((order) => order.market.symbol === "DOGEUSDT").status, "PARTIALLY_FILLED")
  assert.equal(engine.getOrders().find((order) => order.market.symbol === "SOLUSDT").status, "PARTIALLY_FILLED")
  assert.deepEqual(pauses, [])
})


test("operator pause blocks new BUY exposure only for the selected market", async () => {
  const { engine, orders } = await createHarness()

  assert.equal(
    typeof engine.pauseMarket,
    "function",
    "The trading engine must expose a serialized operator-pause boundary before the operator capability can be used.",
  )

  const pauseResult = await engine.pauseMarket({
    symbol: "DOGEUSDT",
    beforeApply: async () => ({ ok: true,
data: { durable: true } }),
  })

  assert.equal(
    pauseResult.ok,
    true,
    "A configured market must accept an operator pause after its durable fact has been committed.",
  )
  assert.deepEqual(
    engine.getOperatorPausedMarkets(),
    ["DOGEUSDT"],
    "The operator pause must be tracked independently for the selected market.",
  )
  assert.deepEqual(
    engine.getPausedMarkets(),
    [],
    "An operator pause must not be represented as or overwrite a safety pause.",
  )

  await startBothMarkets({ engine })

  assert.deepEqual(
    orders.map(({ symbol, side }) => ({ symbol,
side })),
    [{ symbol: "SOLUSDT",
side: "BUY" }],
    "Pausing DOGEUSDT must suppress its new BUY while leaving SOLUSDT eligible for normal strategy evaluation.",
  )
})

test("supports process-local operator pause and resume when recovery storage is disabled", async () => {
  const { engine } = await createHarness()

  const paused = await engine.pauseMarket({ symbol: "DOGEUSDT" })
  assert.equal(paused.ok, true)
  assert.equal(paused.data.durable, false)
  assert.deepEqual(engine.getOperatorPausedMarkets(), ["DOGEUSDT"])

  const resumed = await engine.resumeMarket({ symbol: "DOGEUSDT" })
  assert.equal(resumed.ok, true)
  assert.equal(resumed.data.durable, false)
  assert.deepEqual(engine.getOperatorPausedMarkets(), [])
})

test("operator pause does not change in-memory state when the durable fact commit fails", async () => {
  const { engine, orders } = await createHarness()

  assert.equal(
    typeof engine.pauseMarket,
    "function",
    "The trading engine must expose the operator-pause boundary for durable-before-apply verification.",
  )

  const pauseResult = await engine.pauseMarket({
    symbol: "DOGEUSDT",
    beforeApply: async () => ({
      ok: false,
      errors: [new Error("durable fact commit failed")],
    }),
  })

  assert.equal(
    pauseResult.ok,
    false,
    "A failed durable-fact append must reject the pause instead of acknowledging an unpersisted control change.",
  )
  assert.deepEqual(
    engine.getOperatorPausedMarkets(),
    [],
    "A failed durable-fact append must leave the operator-pause projection unchanged.",
  )

  await startBothMarkets({ engine })

  assert.deepEqual(
    orders.map(({ symbol, side }) => ({ symbol,
side })),
    [
      { symbol: "DOGEUSDT",
side: "BUY" },
      { symbol: "SOLUSDT",
side: "BUY" },
    ],
    "A rejected pause must not partially block either market's ordinary BUY evaluation.",
  )
})

test("operator pause leaves existing exchange orders untouched and suppresses trailing-BUY replacement", async () => {
  const { engine, orders } = await createHarness()
  await startBothMarkets({ engine })
  const beforePause = engine.getOrders().map(({ clientOrderId, status, market }) => ({
    clientOrderId,
    status,
    symbol: market.symbol,
  }))

  assert.equal(
    typeof engine.pauseMarket,
    "function",
    "The trading engine must expose operator pause without routing it through exchange cancellation.",
  )

  const pauseResult = await engine.pauseMarket({
    symbol: "DOGEUSDT",
    beforeApply: async () => ({ ok: true,
data: { durable: true } }),
  })
  assert.equal(
    pauseResult.ok,
    true,
    "An operator pause must succeed without requiring cancellation of an already acknowledged order.",
  )

  const priceResult = await engine.processMarketPrice({
    symbol: "DOGEUSDT",
    priceEvent: { symbol: "DOGEUSDT",
price: "100.1",
timestamp: 2 },
  })

  assert.equal(
    priceResult.ok,
    true,
    "Market-price intake must continue while an operator pause is active.",
  )
  assert.deepEqual(
    engine.getOrders().map(({ clientOrderId, status, market }) => ({
      clientOrderId,
      status,
      symbol: market.symbol,
    })),
    beforePause,
    "Operator pause must preserve existing order identities and statuses without cancellation or replacement.",
  )
  assert.equal(
    orders.length,
    2,
    "Operator pause must not submit a trailing-BUY replacement or any other new order for the paused market.",
  )
})

test("operator pause restored from durable facts is active before the first market evaluation", async () => {
  const { engine, orders } = await createHarness({
    initialState: { operatorPausedMarkets: ["DOGEUSDT"] },
  })

  assert.equal(
    typeof engine.getOperatorPausedMarkets,
    "function",
    "The engine must expose its restored operator-pause projection for startup verification.",
  )
  assert.deepEqual(
    engine.getOperatorPausedMarkets(),
    ["DOGEUSDT"],
    "A restored operator pause must be available before any market event is evaluated.",
  )

  await startBothMarkets({ engine })

  assert.deepEqual(
    orders.map(({ symbol, side }) => ({ symbol,
side })),
    [{ symbol: "SOLUSDT",
side: "BUY" }],
    "The first DOGEUSDT strategy evaluation must observe the restored pause and submit no BUY.",
  )
})


export function createOperatorPauseRecoveryPosition({ market }) {
  const recoveryFill = new Fill({
    tradeId: "operator-pause-recovery-buy",
    brokerOrderId: "operator-pause-recovery-order",
    clientOrderId: "operator-pause-recovery-client",
    market,
    side: "BUY",
    price: new Money({ amount: "100", 
      
      asset: quoteAsset }),
    
    quantity: new Quantity({ amount: "1", 
      
      asset: dogeAsset }),
    quoteQuantity: new Money({ amount: "100", 
      asset: quoteAsset }),
    commissions: [],
    commissionStatus: "COMPLETE",
    executedAt: 1,
  })
  const { portfolio } = new Portfolio().applyFill({
    fill: recoveryFill,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const recoveryLedger = RecoveryLedger.empty({ market }).applyFill({
    fill: recoveryFill
    ,
    strategyId: StrategyId.COIN_GRABBER,
  }).ledger
  return {
    portfolio,
    recoveryLedger,
  }
}

export function createOperatorPauseStrategyPolicy() {
  return {
    evaluate: ({ marketPrice, activeOrders = [] }) => {
      const buy = {
        side: "BUY",
        type: "LIMIT_MAKER",
        price: "99.95",
        quantity: "1",
        reason: "TEST_STANDING_BUY",
      }
      const recoverySell = {
        side: "SELL",
        purpose: "RECOVERY_SELL",
        type: "LIMIT_MAKER",
        price: "100.01",
        quantity: "0.9",
        reason: "TEST_RECOVERY_SELL",
      }
      let actions = [buy]
      if (marketPrice.symbol === "DOGEUSDT") {
        const hasActiveRecoverySell = activeOrders.some((order) =>
          order.market?.symbol === marketPrice.symbol && order.side === "SELL")
        actions = hasActiveRecoverySell ? [] : [recoverySell]
      }
      return {
        strategy: "CONSERVATIVE",
        symbol: marketPrice.symbol,
        action: actions.length > 0 ? "PLACE_ORDERS" : "NO_ACTION",
        reason: "TEST_OPERATOR_PAUSE",
        actions,
      }
    },
    evaluateTrailingBuyRepricing: conservativeStrategyPolicy.evaluateTrailingBuyRepricing,
  }
}


function createFilledCancellationOrder({ order }) {
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    market: order.market,
    side: order.side,
    type: order.type,
    limitPrice: order.limitPrice,
    originalQuantity: order.originalQuantity,
    executedQuantity: order.originalQuantity,
    status: "FILLED",
    createdAt: order.createdAt,
    acknowledgedAt: order.acknowledgedAt,
    updatedAt: 2,
    completedAt: 2,
  })
}

function createCancellationRaceFill({ order }) {
  return new Fill({
    tradeId: "doge-cancel-race",
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    market: order.market,
    side: "BUY",
    price: order.limitPrice,
    quantity: order.originalQuantity,
    quoteQuantity: new Money({
      amount: "99.95",
      asset: order.market.quoteAsset,
    }),
    commissions: [new Commission({
      amount: new Money({
        amount: "0.01",
        asset: feeAsset,
      }),
    })],
    commissionStatus: "COMPLETE",
    executedAt: 2,
  })
}

function createCancellationRaceBrokerOverrides({ harnessState }) {
  return {
    cancelOrder: async ({ order }) => ({
      ok: true,
      data: createFilledCancellationOrder({ order }),
    }),
    getFills: async ({ symbol, orderId }) => {
      const order = harnessState.engine.getOrders().find((candidate) =>
        candidate.market.symbol === symbol && candidate.brokerOrderId === orderId)
      return {
        ok: true,
        data: [createCancellationRaceFill({ order })],
      }
    },
  }
}

test("a fill racing owned-BUY cancellation is applied once with its actual commission facts", async () => {
  const harnessState = { engine: undefined }
  const brokerOverrides = createCancellationRaceBrokerOverrides({ harnessState })
  const harness = await createHarness({ brokerOverrides })
  harnessState.engine = harness.engine
  await startBothMarkets({
    engine: harnessState.engine,
    symbols: ["DOGEUSDT"],
  })
  const result = await harnessState.engine.cancelOwnedBuyOrdersForShutdown({
    symbol: "DOGEUSDT",
  })

  assert.equal(result.ok, true, "A FILLED cancellation race must complete after authoritative fill reconciliation.")
  assert.equal(harness.accountedFills.length, 1, "The terminal cancellation fill must be applied exactly once.")
  assert.equal(harness.accountedFills[0].tradeId, "doge-cancel-race")
  assert.equal(harness.accountedFills[0].commissions[0].amount.asset.id, feeAsset.id)
  assert.equal(harness.accountedFills[0].commissions[0].amount.amount, "0.01")
  assert.equal(
    harnessState.engine.getOrders().find((order) => order.market.symbol === "DOGEUSDT").status,
    "FILLED",
  )
})

function compareActiveOrderDescriptions(...entries) {
  const [left, right] = entries
  return `${left.symbol}:${left.side}`.localeCompare(`${right.symbol}:${right.side}`)
}

function describeActiveOrders({ engine }) {
  return engine.getActiveOrders()
    .map((order) => ({
      symbol: order.market.symbol,
      side: order.side,
    }))
    .sort(compareActiveOrderDescriptions)
}

function createSeededDogeOrder({
  market,
  side,
  clientOrderId,
  price,
  quantity,
  status,
  brokerOrderId,
  acknowledgedAt,
}) {
  const order = {
    clientOrderId,
    market,
    side,
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: price,
      asset: market.quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: quantity,
      asset: market.baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: market.baseAsset,
    }),
    status,
    createdAt: 1,
    updatedAt: acknowledgedAt ?? 1,
  }
  if (brokerOrderId) {
    order.brokerOrderId = brokerOrderId
  }
  if (acknowledgedAt) {
    order.acknowledgedAt = acknowledgedAt
  }
  return new CanonicalOrder(order)
}

function createSeededOpenDogeOrdersRegistry({ market, positionId }) {
  const ownership = {
    strategyId: StrategyId.COIN_GRABBER,
    positionId,
  }
  const pendingBuy = createSeededDogeOrder({
    market,
    side: "BUY",
    clientOrderId: "seeded-doge-standing-buy",
    price: "99",
    quantity: "1",
    status: "PENDING",
  })
  const withPendingBuy = OrderRegistry.empty().registerPending({
    order: pendingBuy,
    ownership: {
      ...ownership,
      purpose: "CONSERVATIVE_BUY",
    },
  }).registry
  const withOpenBuy = withPendingBuy.applyUpdate({
    order: createSeededDogeOrder({
      market,
      side: "BUY",
      clientOrderId: "seeded-doge-standing-buy",
      price: "99",
      quantity: "1",
      status: "OPEN",
      brokerOrderId: "broker-seeded-doge-standing-buy",
      acknowledgedAt: 2,
    }),
  }).registry
  const pendingSell = createSeededDogeOrder({
    market,
    side: "SELL",
    clientOrderId: "seeded-doge-recovery-sell",
    price: "100.01",
    quantity: "0.9",
    status: "PENDING",
  })
  const withPendingSell = withOpenBuy.registerPending({
    order: pendingSell,
    ownership: {
      ...ownership,
      purpose: "RECOVERY_SELL",
    },
  }).registry
  return withPendingSell.applyUpdate({
    order: createSeededDogeOrder({
      market,
      side: "SELL",
      clientOrderId: "seeded-doge-recovery-sell",
      price: "100.01",
      quantity: "0.9",
      status: "OPEN",
      brokerOrderId: "broker-seeded-doge-recovery-sell",
      acknowledgedAt: 2,
    }),
  }).registry
}

async function createShutdownSellCancellationHarness() {
  const dogeMarket = marketsBySymbol.get("DOGEUSDT")
  const { portfolio, recoveryLedger } = createOperatorPauseRecoveryPosition({ market: dogeMarket })
  const position = portfolio.getPosition({
    marketId: dogeMarket.id,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const orderRegistry = createSeededOpenDogeOrdersRegistry({
    market: dogeMarket,
    positionId: position.positionId,
  })
  const strategyPolicy = createOperatorPauseStrategyPolicy()
  const { engine } = await createHarness({
    portfolio,
    strategyPolicy,
    recoveryLedgersByMarket: new Map([[dogeMarket.id, recoveryLedger]]),
    initialState: {
      orderRegistry,
    },
  })
  await startBothMarkets({ engine })
  engine.beginShutdown()
  return engine
}

test("shutdown owned-BUY cancellation leaves an active recovery SELL untouched", async () => {
  const engine = await createShutdownSellCancellationHarness()
  const before = describeActiveOrders({ engine })
  assert.deepEqual(before, [
    {
      symbol: "DOGEUSDT",
      side: "BUY",
    },
    {
      symbol: "DOGEUSDT",
      side: "SELL",
    },
    {
      symbol: "SOLUSDT",
      side: "BUY",
    },
  ])

  const cancellation = await engine.cancelOwnedBuyOrdersForShutdown({
    symbol: "DOGEUSDT",
  })

  assert.equal(cancellation.ok, true)
  assert.equal(cancellation.data.canceled, 1)
  assert.deepEqual(describeActiveOrders({ engine }), [
    {
      symbol: "DOGEUSDT",
      side: "SELL",
    },
    {
      symbol: "SOLUSDT",
      side: "BUY",
    },
  ])
})

test("operator pause preserves recovery SELL execution while suppressing the same market's BUY", async () => {
  const dogeMarket = marketsBySymbol.get("DOGEUSDT")
  const { portfolio, recoveryLedger } = createOperatorPauseRecoveryPosition({ market: dogeMarket })
  const strategyPolicy = createOperatorPauseStrategyPolicy()
  const { engine, orders } = await createHarness({
    portfolio,
    strategyPolicy,
    recoveryLedgersByMarket: new Map([[dogeMarket.id, recoveryLedger]]),
  })

  assert.equal(
    typeof engine.pauseMarket,
    "function",
    "The engine must expose operator pause before recovery-Sell coexistence can be verified.",
  )
  const paused = await engine.pauseMarket({
    symbol: "DOGEUSDT",
    beforeApply: async () => ({ ok: true, 
      data: { durable: true } }),
  })
  assert.equal(
    paused.ok,
    true,
    "The operator pause must be established before evaluating the market's recovery and entry intents.",
  )
  

  await startBothMarkets({ engine })

  
  assert.deepEqual(
    orders.map(({ symbol, side }) => ({ symbol, 
      side })),
    [
      { symbol: "DOGEUSDT", 
        side: "SELL" },
      { symbol: "SOLUSDT", 
        side: "BUY" },
    ],
    "The paused market must retain its risk-reducing recovery SELL while suppressing only its new BUY; another market remains active.",
  )
})

test("resume refuses to clear operator pause while a safety pause is active", async () => {
  const { engine } = await createHarness({
    initialState: {
      operatorPausedMarkets: ["DOGEUSDT"],
      pausedMarkets: ["DOGEUSDT"],
    },
  })
  let durableCommits = 0

  assert.equal(
    typeof engine.resumeMarket,
    "function",
    "The engine must expose an explicit resume boundary rather than reusing the safety-pause API.",
  )
  const result = await engine.resumeMarket({
    symbol: "DOGEUSDT",
    beforeApply: async () => {
      durableCommits += 1
      return { ok: true,
data: { durable: true } }
    },
  })

  assert.equal(
    result.ok,
    false,
    "An operator resume must be rejected while the independent safety pause remains active.",
  )
  assert.equal(
    result.errors[0].code,
    "SAFETY_BLOCKER_ACTIVE",
    "The rejection must identify the unresolved safety blocker.",
  )
  assert.equal(
    durableCommits,
    0,
    "A rejected resume must not append a durable resume fact.",
  )
  assert.deepEqual(
    engine.getOperatorPausedMarkets(),
    ["DOGEUSDT"],
    "A rejected resume must preserve the operator-owned pause.",
  )
  assert.deepEqual(
    engine.getPausedMarkets(),
    ["DOGEUSDT"],
    "A rejected resume must preserve the independent safety pause.",
  )
})

test("repeated operator pause is idempotent and does not append another durable fact", async () => {
  const { engine } = await createHarness()
  let durableCommits = 0
  const beforeApply = async () => {
    durableCommits += 1
    return { ok: true,
data: { durable: true } }
  }

  const first = await engine.pauseMarket({ symbol: "DOGEUSDT",
beforeApply })
  const second = await engine.pauseMarket({ symbol: "DOGEUSDT",
beforeApply })

  assert.equal(first.ok, true, "The first durable operator pause must succeed.")
  assert.equal(second.ok, true, "Repeating an already-active operator pause must be harmless.")
  assert.equal(
    second.data.alreadyPaused,
    true,
    "The repeated pause result must identify that the market was already paused.",
  )
  assert.equal(
    durableCommits,
    1,
    "An already-active pause must not append another durable fact.",
  )
})


test("resume removes only the operator pause after its durable fact commits", async () => {
  const { engine, orders } = await createHarness({
    initialState: { operatorPausedMarkets: ["DOGEUSDT"] },
  })
  let durableCommits = 0

  const result = await engine.resumeMarket({
    symbol: "DOGEUSDT",
    beforeApply: async () => {
      durableCommits += 1
      assert.deepEqual(
        engine.getOperatorPausedMarkets(),
        ["DOGEUSDT"],
        "The operator pause must remain active while the durable resume fact is being committed.",
      )
      return { ok: true,
data: { durable: true } }
    },
  })

  assert.equal(result.ok, true, "A resume without safety or recovery blockers must succeed.")
  assert.equal(durableCommits, 1, "A successful resume must commit exactly one durable fact.")
  assert.deepEqual(
    engine.getOperatorPausedMarkets(),
    [],
    "The in-memory operator pause may be removed only after durable resume acknowledgement.",
  )

  await startBothMarkets({ engine })

  assert.deepEqual(
    orders.map(({ symbol, side }) => ({ symbol,
side })),
    [
      { symbol: "DOGEUSDT",
side: "BUY" },
      { symbol: "SOLUSDT",
side: "BUY" },
    ],
    "A durably resumed market must return to normal strategy evaluation without changing other markets.",
  )
})

test("failed durable resume leaves the operator pause active", async () => {
  const { engine } = await createHarness({
    initialState: { operatorPausedMarkets: ["DOGEUSDT"] },
  })
  const result = await engine.resumeMarket({
    symbol: "DOGEUSDT",
    beforeApply: async () => ({
      ok: false,
      errors: [new Error("durable resume commit failed")],
    }),
  })

  assert.equal(result.ok, false, "A failed durable resume commit must reject the state transition.")
  assert.deepEqual(
    engine.getOperatorPausedMarkets(),
    ["DOGEUSDT"],
    "A failed durable resume commit must leave the operator pause unchanged.",
  )
})


test("resume remains blocked while enabled high-volatility protection is in startup warmup", async () => {
  const { engine } = await createHarness({
    initialState: { operatorPausedMarkets: ["DOGEUSDT"] },
    volatilityProtectionEnabled: true,
  })
  let durableCommits = 0
  const result = await engine.resumeMarket({
    symbol: "DOGEUSDT",
    beforeApply: async () => {
      durableCommits += 1
      return { ok: true,
data: { durable: true } }
    },
  })

  assert.equal(
    result.ok,
    false,
    "Operator resume must not bypass the enabled high-volatility startup-warmup protection.",
  )
  assert.equal(
    result.errors[0].code,
    "SAFETY_BLOCKER_ACTIVE",
    "The enabled volatility protection state must be reported as an independent safety blocker.",
  )
  assert.equal(
    durableCommits,
    0,
    "The resume fact must not be appended while high-volatility protection is still active.",
  )
  assert.deepEqual(
    engine.getOperatorPausedMarkets(),
    ["DOGEUSDT"],
    "The operator pause must remain active until the independent volatility blocker clears.",
  )
})

test("tracks Conservative shutdown safety independently for every market", async () => {
  const harness = await createHarness()
  await startBothMarkets({ engine: harness.engine })
  harness.engine.beginShutdown()

  const dogeCancellation = await harness.engine.cancelOwnedBuyOrdersForShutdown({
    symbol: "DOGEUSDT",
  })
  assert.equal(dogeCancellation.ok, true, "Expected dogeCancellation.ok to equal true in \"tracks Conservative shutdown safety independently for every market\".")

  const dogeCoverage = await harness.engine.auditShutdownRecoverySellCoverage({
    symbols: ["DOGEUSDT"],
  })
  const dogeSafety = await harness.engine.auditShutdownSafety({
    symbol: "DOGEUSDT",
    reconciliationComplete: true,
    journalDurable: true,
    coverageResult: dogeCoverage,
  })
  const solCoverage = await harness.engine.auditShutdownRecoverySellCoverage({
    symbols: ["SOLUSDT"],
  })
  const solSafety = await harness.engine.auditShutdownSafety({
    symbol: "SOLUSDT",
    reconciliationComplete: true,
    journalDurable: true,
    coverageResult: solCoverage,
  })

  assert.equal(dogeSafety.data.markets.find((market) => market.symbol === "DOGEUSDT").status, "SAFE_TO_SHUTDOWN", "Expected dogeSafety.data.markets.find((market) => market.symbol === \"DOGEU to equal \"SAFE_TO_SHUTDOWN\" in \"tracks Conservative shutdown safety independently for every market\".")
  assert.equal(solSafety.data.markets.find((market) => market.symbol === "SOLUSDT").status, "UNSAFE", "Expected solSafety.data.markets.find((market) => market.symbol === \"SOLUSD to equal \"UNSAFE\" in \"tracks Conservative shutdown safety independently for every market\".")
  assert.ok(
    solSafety.data.markets.find((market) => market.symbol === "SOLUSDT").blockers.includes("OWNED_BUY_ORDER_UNRESOLVED"),
    "The second market must retain its own unresolved BUY blocker.",
  )
  assert.deepEqual(
    harness.engine.getShutdownSafetySnapshot().markets.map(({ symbol, status }) => ({ symbol,
      status })),
    [
      { symbol: "DOGEUSDT",
        status: "SAFE_TO_SHUTDOWN" },
      { symbol: "SOLUSDT",
        status: "UNSAFE" },
    ],
    "A safe market must not overwrite or hide another market's unsafe marker.",
  )
})


test("per-market emergency BUY pause cancels only that market's owned BUY and leaves other markets active", async () => {
  const { engine, orders } = await createHarness({
    eventPublisher: {
      publish: () => ({ ok: true }),
      flush: async () => ({
        ok: true,
        durable: true,
      }),
      flushWrites: async () => ({
        ok: true,
        durable: true,
      }),
    },
  })
  await startBothMarkets({ engine })

  const paused = await engine.pauseBuys({
    symbol: "DOGEUSDT",
    beforeApply: async () => ({
      ok: true,
      data: { durable: true },
    }),
  })

  assert.equal(paused.ok, true, "The market BUY pause must be acknowledged after owned BUY cancellation is confirmed.")
  assert.equal(paused.data.canceled, 1, "Only the selected market's active owned BUY must be canceled.")
  const marketSnapshots = await engine.getOperatorMarketSnapshots()
  assert.equal(marketSnapshots.ok, true)
  assert.equal(marketSnapshots.data.markets.find((market) => market.symbol === "DOGEUSDT").operatorBuysPaused, true, "The selected market snapshot must expose its emergency BUY gate.")
  assert.deepEqual(
    engine.getActiveOrders().filter((order) => order.side === "BUY").map((order) => order.market.symbol),
    ["SOLUSDT"],
    "A market-scoped emergency pause must leave another market's owned BUY order untouched.",
  )

  const solEvaluation = await engine.processMarketPrice({
    symbol: "SOLUSDT",
    priceEvent: {
      symbol: "SOLUSDT",
      price: "100",
      timestamp: 1,
    },
  })
  assert.equal(solEvaluation.ok, true)
  assert.equal(orders.length, 2, "The unpaused market must still be able to submit a new BUY after the other market is paused.")
  await engine.processMarketPrice({
    symbol: "DOGEUSDT",
    priceEvent: {
      symbol: "DOGEUSDT",
      price: "99",
      timestamp: 2000,
    },
  })
  assert.equal(orders.length, 2, "A later price transition must not reprice or replace a BUY while the market emergency gate is active.")
})

test("global emergency BUY pause cancels all owned BUYs and suppresses new BUYs across markets", async () => {
  const { engine, orders } = await createHarness({
    eventPublisher: {
      publish: () => ({ ok: true }),
      flush: async () => ({
        ok: true,
        durable: true,
      }),
      flushWrites: async () => ({
        ok: true,
        durable: true,
      }),
    },
  })
  await startBothMarkets({ engine })

  const paused = await engine.pauseBuys({
    beforeApply: async () => ({
      ok: true,
      data: { durable: true },
    }),
  })

  assert.equal(paused.ok, true, "The global BUY pause must complete after all current-process-owned BUY orders are canceled.")
  assert.equal(paused.data.canceled, 2, "The global BUY pause must cancel both markets' active owned BUY orders.")
  assert.equal(engine.getActiveOrders().filter((order) => order.side === "BUY").length, 0, "No active owned BUY may remain after a successful global emergency pause.")

  await startBothMarkets({ engine })

  assert.equal(orders.length, 2, "A global BUY pause must prevent both markets from submitting replacement BUY orders.")
  assert.equal(engine.getOperatorBuyPauseState().allBuysPaused, true, "The global BUY pause state must remain visible until explicitly resumed.")
  const marketSnapshots = await engine.getOperatorMarketSnapshots()
  assert.equal(marketSnapshots.ok, true)
  assert.equal(marketSnapshots.data.markets.every((market) => market.operatorBuysPaused), true, "A global BUY pause must be visible in every configured market snapshot.")
})

test("global and market BUY pauses remain independent when either scope is resumed", async () => {
  const { engine, orders } = await createHarness({
    eventPublisher: {
      publish: () => ({ ok: true }),
      flush: async () => ({
        ok: true,
        durable: true,
      }),
      flushWrites: async () => ({
        ok: true,
        durable: true,
      }),
    },
  })
  await engine.pauseBuys({ symbol: "DOGEUSDT" })
  await engine.pauseBuys()

  const marketResume = await engine.resumeBuys({
    symbol: "DOGEUSDT",
    beforeApply: async () => ({
      ok: true,
      data: { durable: true },
    }),
  })
  assert.equal(marketResume.ok, true, "Resuming the market-specific BUY pause must clear only that scope.")
  assert.equal(engine.getOperatorBuyPauseState().allBuysPaused, true, "The global BUY pause must remain active after the market-specific pause is resumed.")

  const globalResume = await engine.resumeBuys({
    beforeApply: async () => ({
      ok: true,
      data: { durable: true },
    }),
  })
  assert.equal(globalResume.ok, true, "The global BUY pause must be independently resumable.")
  assert.deepEqual(engine.getOperatorBuyPauseState().pausedMarkets, [], "Resuming both scopes must leave no emergency market BUY pause active.")

  await startBothMarkets({ engine })
  assert.equal(orders.length, 2, "BUY submissions may resume only after both independent pause scopes have been cleared.")
})

test("emergency BUY pause preserves recovery SELL submission while blocking the same market's BUY", async () => {
  const dogeMarket = marketsBySymbol.get("DOGEUSDT")
  const { portfolio, recoveryLedger } = createOperatorPauseRecoveryPosition({ market: dogeMarket })
  const { engine, orders } = await createHarness({
    portfolio,
    strategyPolicy: createOperatorPauseStrategyPolicy(),
    recoveryLedgersByMarket: new Map([[dogeMarket.id, recoveryLedger]]),
    eventPublisher: {
      publish: () => ({ ok: true }),
      flush: async () => ({
        ok: true,
        durable: true,
      }),
      flushWrites: async () => ({
        ok: true,
        durable: true,
      }),
    },
  })

  const paused = await engine.pauseBuys({
    symbol: "DOGEUSDT",
    beforeApply: async () => ({
      ok: true,
      data: { durable: true },
    }),
  })
  assert.equal(paused.ok, true, "The emergency BUY gate must be active before the recovery decision is evaluated.")

  await startBothMarkets({ engine })

  assert.deepEqual(
    orders.map(({ symbol, side }) => ({
      symbol,
      side,
    })),
    [{
      symbol: "DOGEUSDT",
      side: "SELL",
    }, {
      symbol: "SOLUSDT",
      side: "BUY",
    }],
    "The market emergency BUY pause must preserve the selected market recovery SELL, suppress that market BUY, and leave another market eligible.",
  )
})

test("global emergency BUY pause never cancels an unowned external order", async () => {
  const externalOrderObservations = []
  const unownedExternalOrderSymbols = new Set()
  const { engine, cancelledOrderIds } = await createHarness({
    externalOrdersPolicyBySymbol: { SOLUSDT: "block" },
    hasUnownedOpenOrdersForSymbol: ({ symbol }) => unownedExternalOrderSymbols.has(symbol),
    onUnownedExternalOrderObserved: ({ order }) => {
      externalOrderObservations.push(order.brokerOrderId)
      unownedExternalOrderSymbols.add(order.market.symbol)
    },
    eventPublisher: {
      publish: () => ({ ok: true }),
      flush: async () => ({
        ok: true,
        durable: true,
      }),
      flushWrites: async () => ({
        ok: true,
        durable: true,
      }),
    },
  })
  await startBothMarkets({ engine })
  const solMarket = marketsBySymbol.get("SOLUSDT")
  const externalOrder = new CanonicalOrder({
    clientOrderId: "manual-sol-client",
    brokerOrderId: "manual-sol-order",
    market: solMarket,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "99.95",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "1",
      asset: solAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: solAsset,
    }),
    status: "OPEN",
    createdAt: 1,
    acknowledgedAt: 1,
    updatedAt: 1,
  })
  const observed = await engine.processUserDataEvent({
    event: {
      eventType: "executionReport",
      executedOrder: externalOrder,
    },
  })
  assert.equal(observed.ok, true, "An unowned external order report must be accepted without adopting it into Harvester ownership.")
  assert.deepEqual(externalOrderObservations, ["manual-sol-order"], "The test must establish that the external order was observed as unowned.")

  const paused = await engine.pauseBuys()

  assert.equal(paused.ok, true, "The global BUY pause must still cancel the current process's owned BUYs.")
  assert.equal(cancelledOrderIds.length, 2, "Only the two current-process-owned BUYs may be sent to the broker cancellation port.")
  assert.equal(cancelledOrderIds.includes("manual-sol-order"), false, "The unowned external BUY must never be canceled by emergency BUY pause.")
})

test("emergency BUY pause state is not restored from a previous process snapshot", async () => {
  const { engine } = await createHarness({
    initialState: {
      operatorAllBuysPaused: true,
      operatorBuyPausedMarkets: ["DOGEUSDT"],
    },
  })

  assert.deepEqual(engine.getOperatorBuyPauseState(), {
    allBuysPaused: false,
    pausedMarkets: [],
  }, "Emergency BUY pause state must remain process-lifetime only and must not be restored from prior process state.")
})

test("resuming the global BUY pause does not clear a market-specific BUY pause", async () => {
  const { engine } = await createHarness({
    eventPublisher: {
      publish: () => ({ ok: true }),
      flush: async () => ({
        ok: true,
        durable: true,
      }),
      flushWrites: async () => ({
        ok: true,
        durable: true,
      }),
    },
  })
  await engine.pauseBuys({
    symbol: "DOGEUSDT",
  })
  await engine.pauseBuys()

  const globalResume = await engine.resumeBuys()
  assert.equal(globalResume.ok, true)
  assert.equal(globalResume.data.stillPaused, true, "A market-specific BUY gate must remain after the global gate is cleared.")

  const marketResume = await engine.resumeBuys({
    symbol: "DOGEUSDT",
  })
  assert.equal(marketResume.ok, true)
  assert.equal(marketResume.data.stillPaused, false, "The market gate clears only after its own resume command.")
})


test("the four-market incident fixture reconciles one market without pausing the other three", async () => {
  const symbols = ["ADAUSDT", "DOGEUSDT", "LINKUSDT", "ZROUSDT"]
  const { engine } = await createReconciliationHarness({ symbols })

  assert.deepEqual(
    engine.getOrders().map((order) => order.market.symbol).sort(),
    [...symbols].sort(),
    "The incident fixture must begin with an owned order in each of ADA, DOGE, LINK and ZRO.",
  )

  const result = await engine.reconcileOwnedOrders({
    symbol: "DOGEUSDT",
  })

  assert.equal(
    result.ok,
    true,
    "A DOGE-only REST snapshot must not be rejected because ADA, LINK and ZRO orders remain in the global registry.",
  )
  assert.deepEqual(
    engine.getPausedMarkets(),
    [],
    "Unrelated markets in the four-market incident fixture must not trigger a false registry-race pause.",
  )
})

test("symbol-scoped REST reconciliation ignores owned orders from unrelated markets", async () => {
  const { engine } = await createReconciliationHarness()

  const result = await engine.reconcileOwnedOrders({
    symbol: "DOGEUSDT",
  })

  assert.equal(
    result.ok,
    true,
    "DOGEUSDT reconciliation must succeed while an unrelated SOLUSDT owned order remains in the global registry.",
  )
  assert.equal(
    result.data.reconciled,
    1,
    "A DOGEUSDT snapshot must reconcile only the one owned DOGEUSDT order.",
  )
  assert.deepEqual(
    result.data.symbols,
    ["DOGEUSDT"],
    "A symbol-scoped reconciliation result must retain only the requested market.",
  )
  assert.deepEqual(
    engine.getPausedMarkets(),
    [],
    "An unrelated SOLUSDT registry entry must not pause either market during DOGEUSDT reconciliation.",
  )
})

test("concurrent symbol-scoped REST reconciliations do not invalidate each other's snapshots", async () => {
  const { engine } = await createReconciliationHarness()

  const [dogeResult, solResult] = await Promise.all([
    engine.reconcileOwnedOrders({ symbol: "DOGEUSDT" }),
    engine.reconcileOwnedOrders({ symbol: "SOLUSDT" }),
  ])

  assert.equal(
    dogeResult.ok,
    true,
    "The DOGEUSDT snapshot must apply even while SOLUSDT has an independent reconciliation in flight.",
  )
  assert.equal(
    solResult.ok,
    true,
    "The SOLUSDT snapshot must apply even while DOGEUSDT has an independent reconciliation in flight.",
  )
  assert.deepEqual(
    engine.getPausedMarkets(),
    [],
    "Concurrent reconciliation of different markets must not create a false REST_STREAM_REGISTRY_RACE pause.",
  )
})

test("symbol-scoped REST reconciliation still rejects a same-market fill racing snapshot application", async () => {
  const { engine, accountedFills } = await createReconciliationHarness()
  const dogeOrder = engine.getOrders().find((order) => order.market.symbol === "DOGEUSDT")

  const result = await engine.reconcileOwnedOrders({
    symbol: "DOGEUSDT",
    beforeApply: async () => {
      const fillEvent = makePartialFillEvent({
        order: dogeOrder,
        tradeId: "doge-snapshot-race",
        quantity: "0.4",
        quoteQuantity: "39.98",
      })
      const fillResult = await engine.processUserDataEvent({ event: fillEvent })
      assert.equal(
        fillResult.ok,
        true,
        "The same-market stream fill must be accepted before the previously collected REST snapshot is applied.",
      )
    },
  })

  assert.equal(
    result.ok,
    false,
    "A REST snapshot collected before a same-market execution must fail closed rather than overwrite newer registry state.",
  )
  assert.match(
    result.errors[0].message,
    /REST order history is behind the registered cumulative execution quantity/,
    "The failure must identify the stale same-market REST execution quantity.",
  )
  assert.deepEqual(
    accountedFills.map((fill) => fill.tradeId),
    ["doge-snapshot-race"],
    "The stream execution racing reconciliation must be applied exactly once before the stale REST snapshot is rejected.",
  )
  assert.equal(
    accountedFills[0].commissions[0].amount.asset.id,
    feeAsset.id,
    "The execution racing reconciliation must retain its actual third-asset commission identity.",
  )
  assert.equal(
    accountedFills[0].commissions[0].amount.amount,
    "0.01",
    "The execution racing reconciliation must retain its actual commission amount.",
  )
  assert.deepEqual(
    engine.getPausedMarkets(),
    ["DOGEUSDT"],
    "Only the market whose REST snapshot became stale must enter the reconciliation safety pause.",
  )
})


test("explicit reconciliation scope detects an order added in a requested market absent from the initial snapshot", async () => {
  const { engine } = await createReconciliationHarness({
    symbols: ["DOGEUSDT", "SOLUSDT"],
    startSymbols: ["DOGEUSDT"],
  })

  const result = await engine.reconcileOwnedOrders({
    symbols: ["DOGEUSDT", "SOLUSDT"],
    beforeApply: async () => {
      const added = await engine.processMarketPrice({
        symbol: "SOLUSDT",
        priceEvent: {
          symbol: "SOLUSDT",
          price: "100",
          timestamp: 2,
        },
      })
      assert.equal(
        added.ok,
        true,
        "The requested but initially empty SOLUSDT market must be able to register an order during the REST collection window.",
      )
    },
  })

  assert.equal(
    result.ok,
    false,
    "A newly registered SOLUSDT order must invalidate a snapshot scoped to both DOGEUSDT and SOLUSDT even though the initial snapshot contained only DOGEUSDT.",
  )
  assert.match(
    result.errors[0].message,
    /Order registry changed while REST reconciliation was in progress/,
    "The new same-scope order must fail the registry-membership parity check.",
  )
  assert.deepEqual(
    engine.getPausedMarkets(),
    ["SOLUSDT"],
    "The registry race must pause the market where the new owned order appeared.",
  )
})

test("unfiltered REST reconciliation retains global registry race detection", async () => {
  const { engine } = await createReconciliationHarness()
  const solOrder = engine.getOrders().find((order) => order.market.symbol === "SOLUSDT")

  const result = await engine.reconcileOwnedOrders({
    beforeApply: async () => {
      const fillEvent = makePartialFillEvent({
        order: solOrder,
        tradeId: "sol-global-snapshot-race",
        quantity: "0.4",
        quoteQuantity: "39.98",
      })
      const fillResult = await engine.processUserDataEvent({ event: fillEvent })
      assert.equal(
        fillResult.ok,
        true,
        "The SOL stream fill must be accepted before an unfiltered REST snapshot is applied.",
      )
    },
  })

  assert.equal(
    result.ok,
    false,
    "An unfiltered reconciliation must still compare every market in the global registry.",
  )
  assert.match(
    result.errors[0].message,
    /REST order history is behind the registered cumulative execution quantity/,
    "The global snapshot must reject a newer SOL execution fact.",
  )
  assert.deepEqual(
    engine.getPausedMarkets(),
    ["SOLUSDT"],
    "A global reconciliation failure must identify and pause the market with the newer execution fact.",
  )
})


test("reuses startup exchange filters when planning a recovery SELL without a runtime request", async () => {
  const market = marketsBySymbol.get("DOGEUSDT")
  const seeded = createOperatorPauseRecoveryPosition({ market })
  const recoveryLedgersByMarket = new Map([[market.id, seeded.recoveryLedger]])
  const startupMetadata = makeMarketMetadata(market)
  const laterMetadata = makeMarketMetadataWithMinimumNotional({
    market,
    minimumNotional: "200",
  })
  let evaluatedMetadata
  let runtimeFilterReads = 0
  const harness = await createHarness({
    symbols: ["DOGEUSDT"],
    portfolio: seeded.portfolio,
    recoveryLedgersByMarket,
    strategyPolicy: createRecoverySellTestStrategyPolicy({
      onEvaluate: (input) => {
        evaluatedMetadata = input.marketMetadata
      },
      lastBuyPrice: "100",
    }),
    brokerOverrides: {
      getSymbolFilters: async ({ symbol }) => {
        runtimeFilterReads += 1
        assert.equal(symbol, market.symbol, "An explicit refresh must be scoped to the active recovery market.")
        return {
          ok: true,
          data: laterMetadata,
        }
      },
    },
  })

  const result = await harness.engine.processMarketPrice({
    symbol: market.symbol,
    priceEvent: {
      symbol: market.symbol,
      price: "101",
      timestamp: 1,
    },
  })

  const evaluatedMinimumNotional = evaluatedMetadata?.tradingRules?.constraints?.find((constraint) => constraint.type === "MIN_NOTIONAL")?.value?.amount
  assert.equal(result.ok, true, "Recovery SELL planning must proceed from the validated startup filter snapshot.")
  assert.equal(runtimeFilterReads, 0, "Normal recovery SELL planning must not make a second exchange-filter request.")
  assert.equal(evaluatedMinimumNotional, startupMetadata.tradingRules.constraints.find((constraint) => constraint.type === "MIN_NOTIONAL").value.amount, "Strategy evaluation must receive the startup minimum-notional rule, not an unrequested later snapshot.")
  assert.ok(harness.orders.some((order) => order.side === "SELL"), "A recovery SELL satisfying startup exchange filters must be submitted.")
  assert.deepEqual(harness.pauses, [], "Normal recovery SELL planning must not pause the market because an unused refresh endpoint would be unavailable.")
})

test("does not let an unavailable filter endpoint block normal recovery SELL planning", async () => {
  const market = marketsBySymbol.get("DOGEUSDT")
  const seeded = createOperatorPauseRecoveryPosition({ market })
  const recoveryLedgersByMarket = new Map([[market.id, seeded.recoveryLedger]])
  const refreshError = new Error("exchangeInfo request unavailable")
  let runtimeFilterReads = 0
  const harness = await createHarness({
    symbols: ["DOGEUSDT"],
    portfolio: seeded.portfolio,
    recoveryLedgersByMarket,
    strategyPolicy: createRecoverySellTestStrategyPolicy({ lastBuyPrice: "100" }),
    brokerOverrides: {
      getSymbolFilters: async () => {
        runtimeFilterReads += 1
        return {
          ok: false,
          errors: [refreshError],
        }
      },
    },
  })

  const result = await harness.engine.processMarketPrice({
    symbol: market.symbol,
    priceEvent: {
      symbol: market.symbol,
      price: "101",
      timestamp: 1,
    },
  })

  assert.equal(result.ok, true, "Normal recovery planning must use the startup snapshot without depending on a runtime filter request.")
  assert.equal(runtimeFilterReads, 0, "An unavailable exchange-filter endpoint must remain unused until a definite broker filter rejection occurs.")
  assert.ok(harness.orders.some((order) => order.side === "SELL"), "A valid recovery SELL must still be submitted using the startup snapshot.")
  assert.deepEqual(harness.pauses, [], "An unused filter endpoint failure must not pause a market.")
})

test("refreshes only after a definite broker filter rejection and pauses if the refresh fails", async () => {
  const market = marketsBySymbol.get("DOGEUSDT")
  const seeded = createOperatorPauseRecoveryPosition({ market })
  const recoveryLedgersByMarket = new Map([[market.id, seeded.recoveryLedger]])
  const rejection = Object.assign(new Error("Filter failure: LOT_SIZE"), {
    code: "DEFINITE_EXCHANGE_FILTER_REJECTED",
  })
  const refreshError = new Error("exchangeInfo request unavailable")
  let submissions = 0
  let runtimeFilterReads = 0
  const harness = await createHarness({
    symbols: ["DOGEUSDT"],
    portfolio: seeded.portfolio,
    recoveryLedgersByMarket,
    strategyPolicy: createRecoverySellTestStrategyPolicy({ lastBuyPrice: "100" }),
    brokerOverrides: {
      placeOrder: async () => {
        submissions += 1
        return {
          ok: false,
          errors: [rejection],
          outcome: "REJECTED",
        }
      },
      getSymbolFilters: async ({ symbol }) => {
        runtimeFilterReads += 1
        assert.equal(symbol, market.symbol, "A broker filter rejection must refresh only the rejected market.")
        return {
          ok: false,
          errors: [refreshError],
        }
      },
    },
  })

  const result = await harness.engine.processMarketPrice({
    symbol: market.symbol,
    priceEvent: {
      symbol: market.symbol,
      price: "101",
      timestamp: 1,
    },
  })

  assert.equal(result.ok, false, "A definite broker filter rejection must remain visible to the strategy caller.")
  assert.equal(submissions, 1, "The rejected order must have one broker submission attempt and must not be blindly retried.")
  assert.equal(runtimeFilterReads, 1, "Only the definite broker filter rejection may trigger one current-filter request.")
  assert.equal(harness.engine.getOrders().length, 0, "A definitely rejected order must not remain as a phantom PENDING order.")
  assert.ok(harness.pauses.some(({ symbol, reason }) => symbol === market.symbol && reason === "EXCHANGE_FILTER_REFRESH_AFTER_REJECTION_FAILED"), "A failed rejection-triggered refresh must pause only the affected market.")
})

function createVolatilityCancellationOrder({ market, clientOrderId, brokerOrderId, side } = {}) {
  return new CanonicalOrder({
    clientOrderId,
    brokerOrderId,
    market,
    side,
    type: "LIMIT",
    limitPrice: new Money({
      amount: "100",
      asset: market.quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "1",
      asset: market.baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: market.baseAsset,
    }),
    status: "OPEN",
    createdAt: 1,
    acknowledgedAt: 1,
    updatedAt: 1,
  })
}

export function createLegacyPositionReducerSharedQuoteReservationRegistry() {
  const market = marketsBySymbol.get("DOGEUSDT")
  const order = createVolatilityCancellationOrder({
    market,
    clientOrderId: "rs-shared-quote-reservation",
    brokerOrderId: "broker-rs-shared-quote-reservation",
    side: "BUY",
  })
  return new OrderRegistry({
    orders: [order],
    ownerships: [{
      clientOrderId: order.clientOrderId,
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "rs-shared-quote-position",
      purpose: "RECOVERY_BUY",
    }],
  })
}

test("RS-008-018-A: RS-owned quote reservation blocks CG BUY across markets", async () => {
  const orderRegistry = createLegacyPositionReducerSharedQuoteReservationRegistry()
  const harness = await createHarness({
    quoteFreeBalance: "150",
    initialState: { orderRegistry },
  })
  const result = await harness.engine.processMarketPrice({
    symbol: "SOLUSDT",
    priceEvent: {
      symbol: "SOLUSDT",
      price: "100",
      timestamp: 2,
    },
  })

  assert.equal(result.ok, true,
    "The CG market evaluation must complete with a deterministic quote-reservation deferral.")
  assert.equal(result.data.waitingForAvailableQuoteBalance, true,
    "The RS-owned DOGE BUY must reserve account quote before CG evaluates SOL.")
  assert.equal(result.data.deferredActions[0].reason, "INSUFFICIENT_QUOTE_BALANCE",
    "CG must defer rather than spend quote already committed to RS.")
  assert.equal(harness.orders.length, 0,
    "No CG BUY may be submitted while the RS commitment leaves insufficient free quote.")
  assert.equal(
    orderRegistry.getOwnership({ clientOrderId: "rs-shared-quote-reservation" }).strategyId,
    StrategyId.LEGACY_POSITION_REDUCER,
    "The account-wide reservation must retain RS order ownership without transferring it to CG.",
  )
})

export function createLegacyPositionReducerSharedBaseReservationRegistry() {
  const market = marketsBySymbol.get("DOGEUSDT")
  const order = createVolatilityCancellationOrder({
    market,
    clientOrderId: "rs-shared-base-reservation",
    brokerOrderId: "broker-rs-shared-base-reservation",
    side: "SELL",
  })
  return new OrderRegistry({
    orders: [order],
    ownerships: [{
      clientOrderId: order.clientOrderId,
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "rs-shared-base-position",
      purpose: "RECOVERY_SELL",
    }],
  })
}

test("RS-008-018-F: runtime CG SELL is rejected when an RS SELL reserves all shared free base", async () => {
  const market = marketsBySymbol.get("DOGEUSDT")
  const { portfolio, recoveryLedger } = createOperatorPauseRecoveryPosition({ market })
  const orderRegistry = createLegacyPositionReducerSharedBaseReservationRegistry()
  const initialState = { orderRegistry }
  const harness = await createHarness({
    baseFreeBalance: "0",
    portfolio,
    strategyPolicy: createOperatorPauseStrategyPolicy(),
    recoveryLedgersByMarket: new Map([[market.id, recoveryLedger]]),
    initialState,
  })

  const result = await harness.engine.processMarketPrice({
    symbol: "DOGEUSDT",
    priceEvent: {
      symbol: "DOGEUSDT",
      price: "100",
      timestamp: 2,
    },
  })

  assert.equal(result.ok, false,
    "The actual Conservative runtime must reject a SELL when the RS-owned active SELL reservation exhausts shared free base.")
  assert.match(result.errors[0].message, /available free base balance after commitments/,
    "The rejection must identify the shared account base commitment boundary.")
  assert.equal(harness.orders.length, 0,
    "No additional CG SELL or BUY may be submitted after the account allocation fails closed.")
  assert.equal(harness.engine.getOrders().length, 1,
    "The existing RS SELL must remain the only registered order.")
  assert.equal(initialState.orderRegistry.getOrder({
    clientOrderId: "rs-shared-base-reservation",
  }).status, "OPEN",
  "The existing RS reservation must remain active and unchanged.")
  assert.equal(initialState.orderRegistry.getOwnership({
    clientOrderId: "rs-shared-base-reservation",
  }).strategyId, StrategyId.LEGACY_POSITION_REDUCER,
  "The reservation must retain RS ownership; CG must not adopt it.")
})

test("RS-008-018-E: concurrent CG BUY intents serialize against a shared RS quote reservation", async () => {
  const orderRegistry = createLegacyPositionReducerSharedQuoteReservationRegistry()
  const harness = await createHarness({
    quoteFreeBalance: "250",
    initialState: { orderRegistry },
  })

  const results = await Promise.all([
    harness.engine.processMarketPrice({
      symbol: "DOGEUSDT",
      priceEvent: {
      symbol: "DOGEUSDT",
      price: "100",
      timestamp: 2,
    },
    }),
    harness.engine.processMarketPrice({
      symbol: "SOLUSDT",
      priceEvent: {
      symbol: "SOLUSDT",
      price: "100",
      timestamp: 2,
    },
    }),
  ])

  assert.equal(results.every((result) => result.ok), true,
    "Both concurrent market evaluations must resolve without an allocation error.")
  assert.equal(harness.orders.length, 1,
    "The shared serialized transition queue must allow only one 100 USDT CG BUY after the 100 USDT RS reservation.")
  assert.equal(results.filter((result) =>
    result.data?.waitingForAvailableQuoteBalance !== true).length, 1,
  "Exactly one market evaluation must pass quote allocation; the other must defer.")
  assert.equal(results.filter((result) =>
    result.data?.waitingForAvailableQuoteBalance === true).length, 1,
  "The competing CG BUY must defer after the first submission consumes the remaining shared quote budget.")
  const registeredOrders = harness.engine.getOrders()
  assert.equal(registeredOrders.length, 2,
    "The account registry must retain the original RS commitment and the one newly submitted CG order.")
  assert.equal(registeredOrders.filter((order) =>
    order.clientOrderId === "rs-shared-quote-reservation").length, 1,
  "The original RS order identity must remain registered exactly once.")
  assert.equal(registeredOrders.filter((order) =>
    order.side === "BUY" && order.clientOrderId !== "rs-shared-quote-reservation").length, 1,
  "Only one additional CG BUY may be registered across both markets.")
})


function createVolatilityCancellationOrderRegistry() {
  const market = marketsBySymbol.get("DOGEUSDT")
  const orders = [
    createVolatilityCancellationOrder({
      market,
      clientOrderId: "owned-cg-buy",
      brokerOrderId: "broker-owned-cg-buy",
      side: "BUY",
    }),
    createVolatilityCancellationOrder({
      market,
      clientOrderId: "owned-rs-buy",
      brokerOrderId: "broker-owned-rs-buy",
      side: "BUY",
    }),
    createVolatilityCancellationOrder({
      market,
      clientOrderId: "owned-cg-sell",
      brokerOrderId: "broker-owned-cg-sell",
      side: "SELL",
    }),
  ]
  return new OrderRegistry({
    orders,
    ownerships: [
      {
        clientOrderId: "owned-cg-buy",
        strategyId: StrategyId.COIN_GRABBER,
        positionId: "cg-position",
        purpose: "INITIAL_BUY",
      },
      {
        clientOrderId: "owned-rs-buy",
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        positionId: "rs-position",
        purpose: "RECOVERY_BUY",
      },
      {
        clientOrderId: "owned-cg-sell",
        strategyId: StrategyId.COIN_GRABBER,
        positionId: "cg-position",
        purpose: "RECOVERY_SELL",
      },
    ],
  })
}

function createExternalManualVolatilityOrder() {
  return new Order({
    symbol: "DOGEUSDT",
    type: "LIMIT",
    side: "BUY",
    quantity: 1,
    price: 100,
    id: "broker-external-manual",
    clientOrderId: "manual-client",
  })
}

async function createVolatilityCancellationHarness({ orderRegistry, externalOrder } = {}) {
  const openOrders = [
    ...orderRegistry.getActiveOrders().map((ownedOrder) => makeOpenOrderSnapshot({ ownedOrder })),
    externalOrder,
  ]
  return createHarness({
    symbols: ["DOGEUSDT"],
    initialState: { orderRegistry },
    brokerOverrides: {
      getOpenOrders: async () => ({
        ok: true,
        data: openOrders,
      }),
    },
    eventPublisher: {
      publish: () => ({ ok: true }),
      flush: async () => ({
        ok: true,
        durable: true,
      }),
      flushWrites: async () => ({
        ok: true,
        durable: true,
      }),
    },
    onOperationalStateCancellationIntent: async () => ({
      ok: true,
      data: { durable: true },
    }),
    onOperationalStateCancellationOutcome: async () => ({
      ok: true,
      data: { durable: true },
    }),
  })
}

function createHighVolatilitySnapshot() {
  return {
    ok: true,
    data: {
      status: {
        isReady: true,
        isFresh: true,
        observedAt: 10_000,
        lastClosedCandleOpenTime: 9_000,
      },
      metrics: {
        openTime: 9_000,
        volatilityRatio: "2",
      },
    },
  }
}

function createVolatilityCancellationWorkflow({ engine, orderRegistry, snapshot } = {}) {
  const state = {
    registry: orderRegistry,
    volatilityProtection: new Map(),
    volatilitySnapshotSignatureBySymbol: new Map(),
    volatilityCancellationAttemptBySymbol: new Map(),
  }
  return makeVolatilityProtectionWorkflow({
    state,
    isStopping: () => false,
    isVolatilityProtectionEnabledForSymbol: () => true,
    getVolatilityData: () => snapshot,
    runTransition: ({ task }) => task(),
    cancelOwnedBuyOrders: (input) => engine.cancelOwnedBuyOrdersForShutdown(input),
    evaluateLatest: async () => ({
      ok: true,
      data: { actions: [] },
    }),
    logger: {
      system() {},
      warn() {},
    },
    transitionVolatilityProtection: ({ state: current }) => ({
      state: {
        ...current,
        mode: "PROTECTED",
        reason: "HIGH_VOLATILITY",
        volatilityRatio: "2",
        stableCandleCount: 0,
      },
      changed: true,
      recovered: false,
      warning: false,
    }),
  })
}

test("RS-008-017-E: volatility cancellation cancels CG/RS owned BUYs but never SELL or external orders", async () => {
  const orderRegistry = createVolatilityCancellationOrderRegistry()
  const externalOrder = createExternalManualVolatilityOrder()
  const harness = await createVolatilityCancellationHarness({
    orderRegistry,
    externalOrder,
  })
  const snapshot = createHighVolatilitySnapshot()
  const workflow = createVolatilityCancellationWorkflow({
    engine: harness.engine,
    orderRegistry,
    snapshot,
  })
  const result = await workflow.processVolatilitySnapshot({
    symbol: "DOGEUSDT",
    snapshot,
  })

  assert.equal(result.ok, true, "The market protection workflow must complete the owned-BUY cancellation.")
  assert.deepEqual(
    harness.cancelledOrderIds.sort(),
    ["broker-owned-cg-buy", "broker-owned-rs-buy"],
    "The shared cancellation workflow must cancel both strategy-owned BUYs and no other registered order.",
  )
  assert.equal(harness.cancelledOrderIds.includes("broker-owned-cg-sell"), false, "A registered SELL must never be canceled by volatility protection.")
  assert.equal(harness.cancelledOrderIds.includes(externalOrder.id), false, "An external/manual order in the broker snapshot but outside the OrderRegistry must never be canceled.")
  const sell = harness.engine.getOrders().find((order) => order.clientOrderId === "owned-cg-sell")
  assert.equal(sell.status, "OPEN", "The registered SELL must remain active after the protection transition.")
})

export async function executeSharedMarketVolatilityCancellationScenario() {
  const orderRegistry = createVolatilityCancellationOrderRegistry()
  const externalOrder = createExternalManualVolatilityOrder()
  const harness = await createVolatilityCancellationHarness({
    orderRegistry,
    externalOrder,
  })
  const snapshot = createHighVolatilitySnapshot()
  const workflow = createVolatilityCancellationWorkflow({
    engine: harness.engine,
    orderRegistry,
    snapshot,
  })
  const result = await workflow.processVolatilitySnapshot({
    symbol: "DOGEUSDT",
    snapshot,
  })
  const sell = harness.engine.getOrders().find((order) =>
    order.clientOrderId === "owned-cg-sell")
  return {
    ok: result.ok,
    cancelledOrderIds: [...harness.cancelledOrderIds].sort(),
    sellStillOpen: sell?.status === "OPEN",
    externalOrderNotCancelled: !harness.cancelledOrderIds.includes(externalOrder.id),
  }
}
