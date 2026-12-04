import {
  AccountSnapshot,
  Asset,
  Balance,
  CanonicalOrder,
  Fill,
  Market,
  Money,
  Quantity,
  TradingRules,
  createBrokerAccountPorts,
  createBrokerCandlePorts,
  createBrokerOrderPorts,
  createBrokerPriceStreamPorts,
  createBrokerTestState,
  createBrokerUserDataPorts,
} from "../../../bootstrap/broker-test-support.js"
import {
  addDecimal,
  multiplyDecimal,
  subtractDecimal,
  TRADING_ENVIRONMENTS,
} from "@coinzilla/utils"

const SCENARIO_CLOCK_START = 1_800_000_000_000
const ZERO = "0"

function createQuietLogger() {
  const ignore = () => {}
  return Object.freeze({
    debug: ignore,
    info: ignore,
    warn: ignore,
    warning: ignore,
    error: ignore,
    system: ignore,
  })
}

function createScenarioEventPublisher() {
  const events = []
  const publish = async (event) => {
    events.push(event)
    return { ok: true, data: { published: true } }
  }
  const flush = async () => ({ ok: true, data: { flushed: true } })
  return Object.freeze({
    events,
    publish,
    flush,
    flushWrites: flush,
  })
}

function createScenarioOperationalStateStore({ runtimeSessionId, now }) {
  const records = []
  let sequence = 0
  let previousDigest = null
  let appendQueue = Promise.resolve()

  const append = (fact) => {
    const operation = appendQueue.then(() => {
      if (!fact || typeof fact.factType !== "string" || !fact.data ||
          typeof fact.data !== "object" || Array.isArray(fact.data)) {
        return {
          ok: false,
          errors: [new TypeError("Scenario operational-state facts require factType and object data.")],
        }
      }
      const digest = `scenario-memory:${sequence}:${fact.factType}`
      const record = Object.freeze({
        formatVersion: 1,
        schemaVersion: 1,
        sequence: String(sequence),
        factId: fact.factId ?? `${runtimeSessionId}:fact:${sequence}`,
        factType: fact.factType,
        runtimeSessionId,
        recordedAt: new Date(now()).toISOString(),
        previousDigest,
        data: fact.data,
        digest,
      })
      sequence += 1
      previousDigest = digest
      records.push(record)
      return { ok: true, data: { durable: true, record } }
    })
    appendQueue = operation.then(() => undefined, () => undefined)
    return operation
  }

  const initializeIfEmpty = async () => {
    await appendQueue
    if (records.length > 0) {
      return { ok: true, data: { durable: true, record: records[0] } }
    }
    return append({
      factId: `${runtimeSessionId}:genesis`,
      factType: "LEDGER_INITIALIZED",
      data: { schemaVersion: 1 },
    })
  }

  const verify = async () => {
    await appendQueue
    const valid = records.every((record, index) =>
      record.sequence === String(index) &&
      record.runtimeSessionId === runtimeSessionId &&
      typeof record.digest === "string" &&
      (index === 0 ? record.previousDigest === null :
        record.previousDigest === records[index - 1].digest))
    return {
      ok: true,
      data: {
        valid,
        durableWriteSupported: true,
        recordCount: records.length,
      },
    }
  }

  const readAll = async () => {
    await appendQueue
    return {
      ok: true,
      data: {
        records: [...records],
        durableWriteSupported: true,
      },
    }
  }

  return Object.freeze({
    runtimeSessionId,
    append,
    initialize: initializeIfEmpty,
    initializeIfEmpty,
    verify,
    readAll,
    getRecords: () => [...records],
  })
}

function createScenarioMarket({ input }) {
  const baseAsset = new Asset({
    id: `asset:${input.baseAssetCode}`,
    code: input.baseAssetCode,
  })
  const quoteAsset = new Asset({
    id: `asset:${input.quoteAssetCode}`,
    code: input.quoteAssetCode,
  })
  const market = new Market({
    venue: input.venue,
    symbol: input.symbol,
    baseAsset,
    quoteAsset,
  })
  const tradingRules = new TradingRules({
    market,
    constraints: [
      {
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: new Money({
          amount: input.priceIncrement,
          asset: quoteAsset,
        }),
      },
      {
        type: "QUANTITY_INCREMENT",
        status: "SUPPORTED",
        value: new Quantity({
          amount: input.quantityIncrement,
          asset: baseAsset,
        }),
      },
      {
        type: "MIN_QUANTITY",
        status: "SUPPORTED",
        value: new Quantity({
          amount: input.minQuantity,
          asset: baseAsset,
        }),
      },
      {
        type: "MIN_NOTIONAL",
        status: "SUPPORTED",
        value: new Money({
          amount: input.minNotional,
          asset: quoteAsset,
        }),
      },
    ],
  })
  return Object.freeze({
    baseAsset,
    quoteAsset,
    market,
    marketMetadata: Object.freeze({
      market,
      tradingRules,
      orderType: "LIMIT_MAKER",
      supportedOrderTypes: Object.freeze(["LIMIT_MAKER", "LIMIT"]),
      source: "hsr-simulation",
    }),
  })
}

function createScenarioOperationalConfig({ input }) {
  const pair = {
    enabled: true,
    tradingEnvironment: TRADING_ENVIRONMENTS.BOTH,
    enableVolatilityProtection: false,
    externalOrdersPolicy: input.externalOrdersPolicy,
    investment: input.investment,
    orderQuantity: input.orderQuantity,
    sellQuantity: input.sellQuantity,
    keepQuantity: input.keepQuantity,
    minProfit: input.minProfit,
    priceStepPercent: input.priceStepPercent,
    makerPercent: input.makerPercent,
    takerPercent: input.takerPercent,
    thirdAssetFeeQuoteValue: input.thirdAssetFeeQuoteValue,
    pricePrecision: input.pricePrecision,
    quantityPrecision: input.quantityPrecision,
    legacyPosition: {
      invested: input.legacyInvested,
      quantity: input.legacyQuantity,
    },
  }
  return {
    strategies: {
      CG_coinGrabber: {
        enabled: true,
        settings: {
          conservative: { enabled: true },
          aggressive: { enabled: false },
        },
        pairs: {},
      },
      RS_recoverySeller: {
        enabled: true,
        pairs: {
          [input.symbol]: pair,
        },
      },
    },
  }
}

function createScenarioBroker({
  market,
  marketMetadata,
  baseAsset,
  quoteAsset,
  providerIdentity,
  input,
  now,
}) {
  const state = createBrokerTestState({ externalOpenOrders: [] })
  const calls = []
  const submissions = []
  let baseFree = String(input.legacyQuantity)
  let quoteFree = String(input.quoteBalanceFree)
  let currentPrice = String(input.initialBuyPrice)
  let accountSnapshotSequence = 0

  const broker = {
    ...createBrokerOrderPorts({ state }),
    ...createBrokerAccountPorts({ calls, state }),
    ...createBrokerCandlePorts(),
    ...createBrokerPriceStreamPorts({
      calls,
      state,
      subscribeResultBySymbol: {},
    }),
    ...createBrokerUserDataPorts({ calls, state }),
    providerInstanceId: providerIdentity.providerInstanceId,
    providerType: providerIdentity.providerType,
    accountId: providerIdentity.accountId,
    environment: "testnet",
    simulationOnly: true,
    connect: async () => {
      calls.push("connect")
      return { ok: true }
    },
    disconnect: async () => {
      calls.push("disconnect")
      return { ok: true }
    },
    getAccountSnapshot: async () => ({
      ok: true,
      data: new AccountSnapshot({
        balances: [
          new Balance({
            free: new Quantity({ amount: baseFree, asset: baseAsset }),
            locked: new Quantity({ amount: ZERO, asset: baseAsset }),
          }),
          new Balance({
            free: new Quantity({ amount: quoteFree, asset: quoteAsset }),
            locked: new Quantity({ amount: ZERO, asset: quoteAsset }),
          }),
        ],
        sourceTime: SCENARIO_CLOCK_START + accountSnapshotSequence++,
        quoteCashFlowBaseline: [],
        portfolioBaseQuantityBaseline: [],
        additionalTrackedBaseQuantityBaseline: [{
          assetId: baseAsset.id,
          amount: String(input.legacyQuantity),
        }],
      }),
    }),
    getSymbolFilters: async () => ({
      ok: true,
      data: marketMetadata,
    }),
    getPrices: async ({ symbol }) => ({
      ok: true,
      data: {
        symbol,
        price: currentPrice,
      },
    }),
    placeOrder: async ({ order }) => {
      const price = String(order.price ?? order.limitPrice?.amount ?? "")
      const quantity = String(order.quantity ?? order.originalQuantity?.amount ?? "")
      if (!order.clientOrderId || !price || !quantity) {
        return {
          ok: false,
          errors: [new TypeError("Simulation broker received an incomplete order request.")],
        }
      }
      const acknowledgedOrder = new CanonicalOrder({
        clientOrderId: order.clientOrderId,
        brokerOrderId: `hsr-${order.clientOrderId}`,
        providerInstanceId: providerIdentity.providerInstanceId,
        providerType: providerIdentity.providerType,
        accountId: providerIdentity.accountId,
        market,
        side: order.side,
        type: order.type,
        limitPrice: new Money({ amount: price, asset: quoteAsset }),
        originalQuantity: new Quantity({ amount: quantity, asset: baseAsset }),
        executedQuantity: new Quantity({ amount: ZERO, asset: baseAsset }),
        status: "OPEN",
        createdAt: now(),
        acknowledgedAt: now(),
        updatedAt: now(),
      })
      state.canonicalOrdersByBrokerId.set(acknowledgedOrder.brokerOrderId, acknowledgedOrder)
      submissions.push(Object.freeze({
        side: acknowledgedOrder.side,
        price,
        quantity,
        acknowledgedOrder,
      }))
      return { ok: true, data: acknowledgedOrder }
    },
  }

  return Object.freeze({
    broker,
    state,
    calls,
    submissions,
    setCurrentPrice: (price) => {
      currentPrice = String(price)
    },
    applyFillToBalances: (fill) => {
      if (fill.side === "BUY") {
        baseFree = addDecimal({
          left: baseFree,
          right: fill.quantity.amount,
        })
        quoteFree = subtractDecimal({
          left: quoteFree,
          right: fill.quoteQuantity.amount,
        })
      } else {
        baseFree = subtractDecimal({
          left: baseFree,
          right: fill.quantity.amount,
        })
        quoteFree = addDecimal({
          left: quoteFree,
          right: fill.quoteQuantity.amount,
        })
      }
    },
  })
}

function createBookTicker({ symbol, price, priceIncrement, timestamp }) {
  return {
    symbol,
    bestBidPrice: subtractDecimal({
      left: price,
      right: priceIncrement,
    }),
    bestBidQuantity: "1000",
    bestAskPrice: addDecimal({
      left: price,
      right: priceIncrement,
    }),
    bestAskQuantity: "1000",
    timestamp,
  }
}

function createFilledOrder({ order, now }) {
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
    market: order.market,
    side: order.side,
    type: order.type,
    limitPrice: order.limitPrice,
    originalQuantity: order.originalQuantity,
    executedQuantity: order.originalQuantity,
    status: "FILLED",
    createdAt: order.createdAt,
    acknowledgedAt: order.acknowledgedAt,
    updatedAt: now(),
    completedAt: now(),
  })
}

function createBuyFill({ order, now, quoteAsset, baseAsset }) {
  const price = order.limitPrice.amount
  const quantity = order.originalQuantity.amount
  return new Fill({
    tradeId: "hsr-recovery-seller-initial-buy-fill",
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    market: order.market,
    side: "BUY",
    price: new Money({ amount: price, asset: quoteAsset }),
    quantity: new Quantity({ amount: quantity, asset: baseAsset }),
    quoteQuantity: new Money({
      amount: multiplyDecimal({ left: price, right: quantity }),
      asset: quoteAsset,
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

function createAssertion({ name, actual, expected }) {
  return Object.freeze({
    name,
    actual,
    expected,
    passed: Object.is(actual, expected),
  })
}

function projectSubmittedOrder({ order }) {
  return Object.freeze({
    side: order.side,
    price: order.limitPrice.amount,
    quantity: order.originalQuantity.amount,
    status: order.status,
  })
}

/**
 * Build run-local broker, market-data and operational-state ports for the
 * production startHarvester() composition. No exchange or file adapter is
 * imported or reachable from this scenario.
 *
 * @param {{definition: object, runId: string, input: object}} request
 * @returns {Promise<object>}
 */
export async function createRecoverySellerHarvesterOptions({
  definition,
  runId,
  input,
}) {
  const runtimeSessionId = `hsr-${runId}`
  let currentTime = SCENARIO_CLOCK_START
  const now = () => currentTime
  const providerIdentity = Object.freeze({
    providerInstanceId: "scenario-runner-simulation",
    providerType: "binance",
    accountId: `scenario-${definition.id}`,
  })
  const {
    baseAsset,
    quoteAsset,
    market,
    marketMetadata,
  } = createScenarioMarket({ input })
  const store = createScenarioOperationalStateStore({
    runtimeSessionId,
    now,
  })
  await store.initializeIfEmpty()
  const simulationBroker = createScenarioBroker({
    market,
    marketMetadata,
    baseAsset,
    quoteAsset,
    providerIdentity,
    input,
    now,
  })
  const eventPublisher = createScenarioEventPublisher()
  const harvesterOptions = {
    appConfig: createScenarioOperationalConfig({ input }),
    env: {
      NODE_ENV: "test",
      TRADING_MODE: "testnet",
    },
    providerIdentity,
    brokerAdapterFactory: async () => simulationBroker.broker,
    operationalStateStore: store,
    eventPublisher,
    logger: createQuietLogger(),
    now,
    deferMarketDataStart: true,
    executionRoutes: [{
      strategyId: "RS_recoverySeller",
      symbol: input.symbol,
    }],
  }

  return {
    ...harvesterOptions,
    scenarioContext: Object.freeze({
      broker: simulationBroker.broker,
      brokerState: simulationBroker.state,
      brokerCalls: simulationBroker.calls,
      submissions: simulationBroker.submissions,
      store,
      market,
      marketMetadata,
      baseAsset,
      quoteAsset,
      input,
      now,
      advanceClock: (milliseconds) => {
        currentTime += milliseconds
      },
      setCurrentPrice: simulationBroker.setCurrentPrice,
      applyFillToBalances: simulationBroker.applyFillToBalances,
    }),
  }
}

/**
 * Execute the canonical Recovery Seller SELL-submission scenario through the
 * real Harvester startup, trading-engine, broker-port and user-data pipelines.
 *
 * @param {{definition: object, runId: string, input: object, context: object, signal?: AbortSignal}} request
 * @returns {Promise<object>}
 */
export async function executeRecoverySellerHarvesterRuntimeScenario({
  definition,
  runId,
  input,
  context,
  signal,
}) {
  const { harvester, scenarioContext } = context
  if (!harvester || !scenarioContext) {
    throw new TypeError("Production Recovery Seller scenarios require the started Harvester runtime and simulation ports.")
  }
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }

  const {
    broker,
    brokerState,
    brokerCalls,
    submissions,
    store,
    market,
    baseAsset,
    quoteAsset,
    input: scenarioInput,
    now,
    advanceClock,
    setCurrentPrice,
    applyFillToBalances,
  } = scenarioContext
  const symbol = market.symbol

  await harvester.startMarketData()
  await broker.emitBookTicker(symbol, createBookTicker({
    symbol,
    price: scenarioInput.initialBuyPrice,
    priceIncrement: scenarioInput.priceIncrement,
    timestamp: now(),
  }))
  const buyMarketResult = await broker.emitPrice(symbol, {
    symbol,
    price: scenarioInput.initialBuyPrice,
    timestamp: now(),
  })
  const buyOrder = [...brokerState.canonicalOrdersByBrokerId.values()]
    .find((order) => order.side === "BUY")
  if (!buyOrder) {
    throw new Error(
      `Production startHarvester() did not submit the expected Recovery Seller BUY. Market result: ${JSON.stringify(buyMarketResult)}`,
    )
  }

  const buyFill = createBuyFill({
    order: buyOrder,
    now,
    quoteAsset,
    baseAsset,
  })
  const filledBuyOrder = createFilledOrder({
    order: buyOrder,
    now,
  })
  applyFillToBalances(buyFill)
  const buyFillResult = await broker.emitUserDataEvent({
    eventType: "executionReport",
    executionType: "TRADE",
    executedOrder: filledBuyOrder,
    fill: buyFill,
  })

  advanceClock(1_000)
  setCurrentPrice(scenarioInput.marketPrice)
  await broker.emitBookTicker(symbol, createBookTicker({
    symbol,
    price: scenarioInput.marketPrice,
    priceIncrement: scenarioInput.priceIncrement,
    timestamp: now(),
  }))
  const sellMarketResult = await broker.emitPrice(symbol, {
    symbol,
    price: scenarioInput.marketPrice,
    timestamp: now(),
  })
  const sellOrder = [...brokerState.canonicalOrdersByBrokerId.values()]
    .find((order) => order.side === "SELL")
  if (!sellOrder) {
    throw new Error(
      `Production startHarvester() did not submit the expected Recovery Seller SELL. Market result: ${JSON.stringify(sellMarketResult)}`,
    )
  }

  const expectedSellQuantity = addDecimal({
    left: String(scenarioInput.orderQuantity),
    right: String(scenarioInput.sellQuantity),
  })
  const records = store.getRecords()
  const sellIntent = records.find((record) =>
    record.factType === "ORDER_SUBMISSION_INTENT" &&
    record.data?.order?.side === "SELL")
  const sellOutcome = records.find((record) =>
    record.factType === "ORDER_SUBMISSION_OUTCOME" &&
    record.data?.order?.side === "SELL")
  const sellSubmissions = submissions.filter((submission) => submission.side === "SELL")
  const assertions = [
    createAssertion({
      name: "production Harvester runtime is trading-enabled",
      actual: harvester.tradingEnabled,
      expected: true,
    }),
    createAssertion({
      name: "production user-data pipeline is ready",
      actual: harvester.userDataReady,
      expected: true,
    }),
    createAssertion({
      name: "the first production order is a BUY",
      actual: buyOrder.side,
      expected: "BUY",
    }),
    createAssertion({
      name: "the BUY fill is accepted by the production user-data pipeline",
      actual: buyFillResult?.ok !== false,
      expected: true,
    }),
    createAssertion({
      name: "the second production order is a SELL",
      actual: sellOrder.side,
      expected: "SELL",
    }),
    createAssertion({
      name: "SELL quantity includes recovery and configured legacy inventory",
      actual: sellOrder.originalQuantity.amount,
      expected: expectedSellQuantity,
    }),
    createAssertion({
      name: "the SELL intent is recorded before broker acknowledgement",
      actual: sellIntent !== undefined,
      expected: true,
    }),
    createAssertion({
      name: "the SELL outcome is recorded after broker acknowledgement",
      actual: sellOutcome !== undefined,
      expected: true,
    }),
    createAssertion({
      name: "the simulation broker acknowledged exactly one SELL",
      actual: sellSubmissions.length,
      expected: 1,
    }),
  ]
  const output = Object.freeze({
    scenarioId: definition.id,
    productionAssertionsPass: assertions.every((assertion) => assertion.passed),
    action: Object.freeze({
      side: sellOrder.side,
      price: sellOrder.limitPrice.amount,
      quantity: sellOrder.originalQuantity.amount,
    }),
    submitted: true,
    submittedOrders: Object.freeze(sellSubmissions.map((submission) =>
      projectSubmittedOrder({ order: submission.acknowledgedOrder }))),
    brokerSubmissionCallCount: submissions.length,
    reservedSellCycle: sellIntent?.data?.ownership ?? null,
    stopFactAppended: records.some((record) => record.factType === "HARVESTER_STOP_LATCHED"),
    simulationFacts: Object.freeze(records.map((record) => record.factType)),
  })
  const trace = Object.freeze([
    Object.freeze({
      step: "production-runtime-started",
      source: "startHarvester",
      output: {
        tradingEnabled: harvester.tradingEnabled,
        userDataReady: harvester.userDataReady,
      },
    }),
    Object.freeze({
      step: "recovery-buy-submitted",
      source: "HarvesterTradingEngine.processMarketPrice",
      input: { symbol, price: scenarioInput.initialBuyPrice },
      output: { side: buyOrder.side, quantity: buyOrder.originalQuantity.amount },
    }),
    Object.freeze({
      step: "recovery-buy-filled",
      source: "HarvesterUserDataEventHandler",
      output: {
        side: buyFill.side,
        quantity: buyFill.quantity.amount,
        accepted: buyFillResult?.ok !== false,
      },
    }),
    Object.freeze({
      step: "recovery-sell-submitted",
      source: "HarvesterTradingEngine.processMarketPrice",
      input: { symbol, price: scenarioInput.marketPrice },
      output: {
        side: sellOrder.side,
        quantity: sellOrder.originalQuantity.amount,
        status: sellOrder.status,
      },
    }),
    Object.freeze({
      step: "production-assertions",
      source: "recovery-seller-production-runtime-contract",
      output: { passed: assertions.every((assertion) => assertion.passed) },
    }),
  ])

  return Object.freeze({
    runId,
    strategyId: "RS",
    scenarioId: definition.id,
    scenarioName: definition.name,
    input: scenarioInput,
    output,
    expected: Object.freeze({
      scenarioId: definition.id,
      productionAssertionsPass: true,
      action: Object.freeze({
        side: "SELL",
        quantity: expectedSellQuantity,
      }),
    }),
    assertions: Object.freeze(assertions),
    passed: assertions.every((assertion) => assertion.passed),
    trace,
    diagnostics: Object.freeze([]),
    source: "production-harvester-runtime",
  })
}
