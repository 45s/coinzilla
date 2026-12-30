import { AccountSnapshot } from "../../../../src/domain/account/account-snapshot.js"
import { StrategyId } from "../../../../src/shared/domain/strategy-ids.js"
import {
  addDecimal,
  subtractDecimal,
} from "@coinzilla/utils"
import { createHsrBrokerBoundary } from "../../../../src/infrastructure/scenario-runner/create-hsr-broker-boundary.js"
import {
  Asset,
  Balance,
  CanonicalOrder,
  Market,
  Money,
  Quantity,
  TradingRules,
  createBinanceCapabilities,
  createBrokerAccountPorts,
  createBrokerCandlePorts,
  createBrokerOrderPorts,
  createBrokerPriceStreamPorts,
  createBrokerTestState,
  createBrokerUserDataPorts,
  createOpenOrderSnapshot,
} from "../../../bootstrap/broker-test-support.js"

function createScenarioLogger() {
  const records = []
  const write = (level) => (record) => {
    records.push({
      level,
      record,
    })
  }
  return {
    logger: Object.freeze({
      debug: write("debug"),
      info: write("info"),
      warn: write("warn"),
      warning: write("warning"),
      error: write("error"),
      system: write("system"),
    }),
    records,
  }
}

function createScenarioEventPublisher() {
  const events = []
  const publish = (event) => {
    events.push(event)
    return {
      ok: true,
      data: { published: true },
    }
  }
  const flush = async () => ({
    ok: true,
    durable: true,
    data: {
      flushed: true,
    },
  })
  return Object.freeze({
    events,
    publish,
    flush,
    flushWrites: flush,
  })
}

function createScenarioOperationalStateRecord({
  fact,
  runtimeSessionId,
  sequence,
  previousDigest,
  now,
}) {
  const digest = `scenario-memory:${sequence}:${fact.factType}`
  return Object.freeze({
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
}

function createScenarioRecordWriter({ records, runtimeSessionId, now }) {
  let sequence = 0
  let previousDigest = null
  return (fact) => {
    if (!fact || typeof fact.factType !== "string" || !fact.data ||
        typeof fact.data !== "object" || Array.isArray(fact.data)) {
      return {
        ok: false,
        errors: [new TypeError("Scenario operational-state facts require factType and object data.")],
      }
    }
    const record = createScenarioOperationalStateRecord({
      fact,
      runtimeSessionId,
      sequence,
      previousDigest,
      now,
    })
    records.push(record)
    sequence += 1
    previousDigest = record.digest
    return {
      ok: true,
      data: {
        durable: true,
        record,
      },
    }
  }
}

function verifyScenarioOperationalStateRecords({ records, runtimeSessionId }) {
  let previousDigest = null
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]
    if (record.sequence !== String(index) ||
        record.runtimeSessionId !== runtimeSessionId ||
        record.previousDigest !== previousDigest ||
        typeof record.digest !== "string") {
      return false
    }
    previousDigest = record.digest
  }
  return true
}

export function createScenarioOperationalStateStore({ runtimeSessionId, now }) {
  const records = []
  const append = createScenarioRecordWriter({
    records,
    runtimeSessionId,
    now,
  })
  const verify = async () => ({
    ok: true,
    data: {
      valid: verifyScenarioOperationalStateRecords({
        records,
        runtimeSessionId,
      }),
      durableWriteSupported: true,
      recordCount: records.length,
    },
  })
  const readAll = async () => ({
    ok: true,
    data: {
      records: [...records],
      durableWriteSupported: true,
    },
  })
  const initializeIfEmpty = async () => {
    if (records.length > 0) {
      return {
        ok: true,
        data: {
          durable: true,
          record: records[0],
        },
      }
    }
    return append({
      factId: "durable-facts:genesis",
      factType: "LEDGER_INITIALIZED",
      data: {
        schemaVersion: 1,
      },
    })
  }
  return Object.freeze({
    runtimeSessionId,
    append,
    verify,
    readAll,
    initialize: initializeIfEmpty,
    initializeIfEmpty,
    getRecords: () => [...records],
  })
}

function resolveScenarioMarketConfiguration({ definition } = {}) {
  const configuration = definition?.given?.configuration
  if (!configuration) {
    return undefined
  }
  const pairEntries = Object.entries(configuration.pairs ?? {})
  if (configuration.strategy !== StrategyId.LEGACY_POSITION_REDUCER ||
      configuration.enabled !== true || pairEntries.length !== 1) {
    throw new TypeError("HSR requires one enabled, scenario-owned Legacy Position Reducer pair configuration.")
  }
  const [[symbol]] = pairEntries
  const marketEvent = definition.when?.find((event) => event.type === "MARKET_TICK")
  const quoteAssetCode = "USDT"
  if (!symbol.endsWith(quoteAssetCode) ||
      marketEvent?.symbol !== symbol ||
      marketEvent?.price === undefined) {
    throw new TypeError("HSR requires a MARKET_TICK for the scenario's configured USDT market.")
  }
  return {
    symbol,
    marketEvent,
    quoteAssetCode,
  }
}

function createScenarioRuntimeInput({ definition, input = {} }) {
  const marketConfiguration = resolveScenarioMarketConfiguration({ definition })
  if (!marketConfiguration) {
    return input
  }
  const { symbol, marketEvent, quoteAssetCode } = marketConfiguration
  const baseBalanceFree = String(input.baseBalanceFree ??
    definition.given?.accountBalances?.baseFree ??
    "0")
  const quoteBalanceFree = String(input.quoteBalanceFree ??
    definition.given?.accountBalances?.quoteFree ??
    "1000")
  return {
    ...input,
    symbol,
    baseAssetCode: symbol.slice(0, -quoteAssetCode.length),
    quoteAssetCode,
    venue: "binance",
    initialBuyPrice: String(marketEvent.price),
    marketPrice: String(marketEvent.price),
    priceIncrement: "0.0001",
    quantityIncrement: "0.1",
    minQuantity: "0.1",
    minNotional: "5",
    quoteBalanceFree,
    baseBalanceFree,
    rejectSide: "NONE",
    rejectStrategyId: "NONE",
    conservativeBuyEnabled: false,
  }
}

function createScenarioAsset({ code }) {
  return new Asset({
    id: `asset:${code}`,
    code,
  })
}

function createScenarioTradingRules({ market, baseAsset, quoteAsset, input }) {
  return new TradingRules({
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
}

function createScenarioMarket({ input }) {
  const baseAsset = createScenarioAsset({
    code: input.baseAssetCode,
  })
  const quoteAsset = createScenarioAsset({
    code: input.quoteAssetCode,
  })
  const market = new Market({
    venue: input.venue,
    symbol: input.symbol,
    baseAsset,
    quoteAsset,
  })
  const tradingRules = createScenarioTradingRules({
    market,
    baseAsset,
    quoteAsset,
    input,
  })
  const marketMetadata = Object.freeze({
    market,
    tradingRules,
    orderType: "LIMIT_MAKER",
    supportedOrderTypes: Object.freeze(["LIMIT_MAKER", "LIMIT"]),
    unvalidatedConstraints: Object.freeze(input.dynamicPriceBoundsEnabled === true
      ? [{
          type: "DYNAMIC_PRICE_BAND",
          scope: "SYMBOL",
        }]
      : []),
    orderPriceBounds: Object.freeze(input.dynamicPriceBoundsEnabled === true
      ? {
          status: "SUPPORTED",
          minPrice: input.dynamicPriceMin,
          maxPrice: input.dynamicPriceMax,
          observedAt: 1_800_000_000_000,
          source: "SIMULATED_REFERENCE_DATA",
        }
      : {
          status: "NOT_APPLICABLE",
        }),
    source: "hsr-simulation",
  })
  return Object.freeze({
    baseAsset,
    quoteAsset,
    market,
    marketMetadata,
  })
}


function createScenarioLegacyPositionReducerPairs({ configuration, input }) {
  if (!configuration) {
    return {
      [input.symbol]: {
        enabled: true,
        tradingEnvironment: "testnet",
        enableVolatilityProtection: input.enableVolatilityProtection,
        minProfit: input.minProfit,
        fees: Object.freeze({
          makerRate: input.makerRate,
          takerRate: input.takerRate,
        }),
        legacyPosition: {
          invested: input.legacyInvested,
          quantity: input.legacyQuantity,
        },
        sellQuantity: input.sellQuantity,
        investmentLimit: input.investmentLimit,
        orderQuantity: input.orderQuantity,
        priceStepPercent: input.priceStepPercent,
        keepQuantity: input.keepQuantity,
        externalOrdersPolicy: input.externalOrdersPolicy?.toLowerCase(),
        pricePrecision: input.pricePrecision,
        quantityPrecision: input.quantityPrecision,
      },
    }
  }
  const pairEntries = Object.entries(configuration.pairs ?? {})
  if (configuration.strategy !== StrategyId.LEGACY_POSITION_REDUCER ||
      configuration.enabled !== true || pairEntries.length !== 1) {
    throw new TypeError("HSR requires the complete Legacy Position Reducer configuration owned by the canonical scenario.")
  }
  const pairs = structuredClone(configuration.pairs)
  for (const pair of Object.values(pairs)) {
    pair.pricePrecision ??= 4
    pair.quantityPrecision ??= 1
  }
  return pairs
}

function createScenarioOperationalConfig({ definition, input }) {
  const pairs = createScenarioLegacyPositionReducerPairs({
    configuration: definition?.given?.configuration,
    input,
  })
  return {
    strategies: {
      [StrategyId.COIN_GRABBER]: {
        enabled: true,
        settings: {
          conservative: { enabled: true },
          aggressive: { enabled: false },
        },
        pairs: {},
      },
      [StrategyId.LEGACY_POSITION_REDUCER]: {
        enabled: true,
        pairs,
      },
    },
  }
}

function createScenarioBrokerPorts({ state, calls }) {
  return {
    ...createBrokerOrderPorts({
      state,
    }),
    ...createBrokerAccountPorts({
      calls,
      state,
    }),
    ...createBrokerCandlePorts(),
    ...createBrokerPriceStreamPorts({
      calls,
      state,
      subscribeResultBySymbol: {},
    }),
    ...createBrokerUserDataPorts({
      calls,
      state,
    }),
  }
}

function createScenarioAccountSnapshot({ account, baseAsset, quoteAsset, now }) {
  const sourceTime = now() + account.snapshotSequence
  account.snapshotSequence += 1
  return new AccountSnapshot({
    balances: [
      new Balance({
        free: new Quantity({
          amount: account.baseFree,
          asset: baseAsset,
        }),
        locked: new Quantity({
          amount: "0",
          asset: baseAsset,
        }),
      }),
      new Balance({
        free: new Quantity({
          amount: account.quoteFree,
          asset: quoteAsset,
        }),
        locked: new Quantity({
          amount: "0",
          asset: quoteAsset,
        }),
      }),
    ],
    sourceTime,
    quoteCashFlowBaseline: [],
    portfolioBaseQuantityBaseline: [],
    additionalTrackedBaseQuantityBaseline: account.baseFree === "0"
      ? []
      : [{
        assetId: baseAsset.id,
        amount: account.baseFree,
      }],
  })
}

function createScenarioAcknowledgedOrder({
  order,
  price,
  quantity,
  market,
  baseAsset,
  quoteAsset,
  providerIdentity,
  now,
}) {
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: `hsr-${order.clientOrderId}`,
    providerInstanceId: providerIdentity.providerInstanceId,
    providerType: providerIdentity.providerType,
    accountId: providerIdentity.accountId,
    market,
    side: order.side,
    type: order.type,
    limitPrice: new Money({
      amount: price,
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: quantity,
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "OPEN",
    createdAt: now(),
    acknowledgedAt: now(),
    updatedAt: now(),
  })
}

function createScenarioOrderDetails({ order }) {
  const price = String(order.price ?? order.limitPrice?.amount ?? "")
  const quantity = String(order.quantity ?? order.originalQuantity?.amount ?? "")
  if (!order.clientOrderId || !price || !quantity) {
    return undefined
  }
  return {
    price,
    quantity,
  }
}

function createScenarioOrderRejection({
  input,
  order,
  ownership,
  rejectedStrategyIds,
}) {
  if (input.rejectSide === "NONE" && input.rejectStrategyId === "NONE") {
    return false
  }
  if (input.rejectSide !== "NONE" && input.rejectSide !== order.side) {
    return false
  }
  if (input.rejectStrategyId !== "NONE" && input.rejectStrategyId !== ownership.strategyId) {
    return false
  }
  if (rejectedStrategyIds.has(ownership.strategyId)) {
    return false
  }
  rejectedStrategyIds.add(ownership.strategyId)
  return true
}

function rejectScenarioOrder({ order, ownership, price, quantity, submissions }) {
  submissions.push(Object.freeze({
    strategyId: ownership.strategyId,
    clientOrderId: order.clientOrderId,
    side: order.side,
    price,
    quantity,
    status: "REJECTED",
    rejectionReason: `Configured production simulation rejection for ${order.side}.`,
  }))
  return {
    ok: false,
    errors: [new Error(`Simulation broker rejected the ${order.side} order.`)],
  }
}

function acknowledgeScenarioOrder({
  order,
  ownership,
  price,
  quantity,
  state,
  submissions,
  market,
  baseAsset,
  quoteAsset,
  providerIdentity,
  now,
}) {
  const acknowledgedOrder = createScenarioAcknowledgedOrder({
    order,
    price,
    quantity,
    market,
    baseAsset,
    quoteAsset,
    providerIdentity,
    now,
  })
  state.canonicalOrdersByBrokerId.set(acknowledgedOrder.brokerOrderId, acknowledgedOrder)
  submissions.push(Object.freeze({
    strategyId: ownership.strategyId,
    clientOrderId: acknowledgedOrder.clientOrderId,
    side: acknowledgedOrder.side,
    price,
    quantity,
    acknowledgedOrder,
  }))
  return {
    ok: true,
    data: acknowledgedOrder,
  }
}

async function submitScenarioOrder({
  order,
  input,
  state,
  submissions,
  market,
  baseAsset,
  quoteAsset,
  providerIdentity,
  orderOwnershipReader,
  rejectedStrategyIds,
  now,
}) {
  const details = createScenarioOrderDetails({ order })
  if (!details) {
    return {
      ok: false,
      errors: [new TypeError("Simulation broker received an incomplete order request.")],
    }
  }
  const ownership = orderOwnershipReader.current?.({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  if (!ownership?.strategyId) {
    return {
      ok: false,
      errors: [new Error("Simulation broker requires registered Harvester order ownership.")],
    }
  }
  if (createScenarioOrderRejection({
    input,
    order,
    ownership,
    rejectedStrategyIds,
  })) {
    return rejectScenarioOrder({
      order,
      ownership,
      ...details,
      submissions,
    })
  }
  return acknowledgeScenarioOrder({
    order,
    ownership,
    ...details,
    state,
    submissions,
    market,
    baseAsset,
    quoteAsset,
    providerIdentity,
    now,
  })
}

function createScenarioPlaceOrder(dependencies) {
  return async ({ order }) => submitScenarioOrder({
    ...dependencies,
    order,
  })
}

function createScenarioBrokerLifecycle({ calls }) {
  return {
    connect: async () => {
      calls.push("connect")
      return { ok: true }
    },
    disconnect: async () => {
      calls.push("disconnect")
      return { ok: true }
    },
  }
}

function createScenarioBrokerReadMethods({
  account,
  baseAsset,
  quoteAsset,
  marketMetadata,
  priceState,
  now,
  calls,
}) {
  return {
    getAccountSnapshot: async () => ({
      ok: true,
      data: createScenarioAccountSnapshot({
        account,
        baseAsset,
        quoteAsset,
        now,
      }),
    }),
    getSymbolFilters: async () => ({
      ok: true,
      data: marketMetadata,
    }),
    getOrderPriceBounds: async ({ symbol, side }) => {
      calls.push("getOrderPriceBounds")
      if (symbol !== marketMetadata.market.symbol || side !== "SELL") {
        return {
          ok: false,
          errors: [new TypeError("Scenario price bounds require the exact market and SELL side.")],
        }
      }
      return {
        ok: true,
        data: marketMetadata.orderPriceBounds,
      }
    },
    getPrices: async ({ symbol }) => ({
      ok: true,
      data: {
        symbol,
        price: priceState.value,
      },
    }),
  }
}

function createScenarioCanonicalOrderLookup({ state }) {
  return async ({ symbol, orderId, clientOrderId } = {}) => {
    if ((orderId === undefined) === (clientOrderId === undefined)) {
      return {
        ok: false,
        errors: [new TypeError("Simulation canonical order lookup requires exactly one order identifier.")],
      }
    }
    const canonicalOrder = orderId !== undefined
      ? state.canonicalOrdersByBrokerId.get(String(orderId))
      : [...state.canonicalOrdersByBrokerId.values()].find((order) =>
        order.clientOrderId === clientOrderId)
    if (!canonicalOrder || canonicalOrder.market.symbol !== symbol) {
      return {
        ok: true,
        data: null,
      }
    }
    return {
      ok: true,
      data: canonicalOrder,
    }
  }
}

function createScenarioCancelOrder({ state, submissions, now }) {
  let lastTimestamp = 0
  return async ({ order } = {}) => {
    const timestamp = Math.max(now(), Number(order.updatedAt) + 1, lastTimestamp + 1)
    if (timestamp <= Number(order.updatedAt)) {
      throw new Error("Scenario broker cancellation timestamp must advance the canonical order version")
    }
    lastTimestamp = timestamp
    const canceledOrder = new CanonicalOrder({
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
      executedQuantity: order.executedQuantity,
      status: "CANCELED",
      createdAt: order.createdAt,
      acknowledgedAt: order.acknowledgedAt,
      updatedAt: timestamp,
      completedAt: timestamp,
    })
    state.canonicalOrdersByBrokerId.set(canceledOrder.brokerOrderId, canceledOrder)
    const submissionIndex = submissions.findIndex((submission) =>
      submission.acknowledgedOrder?.brokerOrderId === canceledOrder.brokerOrderId)
    if (submissionIndex === -1) {
      throw new Error(`Scenario cancellation for "${canceledOrder.brokerOrderId}" has no acknowledged submission record.`)
    }
    submissions[submissionIndex] = Object.freeze({
      ...submissions[submissionIndex],
      acknowledgedOrder: canceledOrder,
    })
    return {
      ok: true,
      data: canceledOrder,
    }
  }
}

function createScenarioBrokerIdentityPorts({ providerIdentity }) {
  return {
    capabilities: createBinanceCapabilities({
      tradingMode: "testnet",
    }),
    providerInstanceId: providerIdentity.providerInstanceId,
    providerType: providerIdentity.providerType,
    accountId: providerIdentity.accountId,
    environment: "testnet",
    simulationOnly: true,
  }
}

function createScenarioBrokerInstance({
  input,
  state,
  calls,
  submissions,
  rejectedStrategyIds,
  account,
  priceState,
  market,
  marketMetadata,
  baseAsset,
  quoteAsset,
  providerIdentity,
  orderOwnershipReader,
  now,
}) {
  const orderPorts = createScenarioBrokerPorts({
    state,
    calls,
  })
  const cancelSimulatedOrder = createScenarioCancelOrder({
    state,
    submissions,
    now,
  })
  return {
    ...orderPorts,
    cancelSimulatedOrder,
    getCanonicalOrder: createScenarioCanonicalOrderLookup({ state }),
    ...createScenarioBrokerLifecycle({
      calls,
    }),
    ...createScenarioBrokerReadMethods({
      account,
      baseAsset,
      quoteAsset,
      marketMetadata,
      priceState,
      now,
      calls,
    }),
    ...createScenarioBrokerIdentityPorts({ providerIdentity }),
    submitSimulatedOrder: createScenarioPlaceOrder({
      input,
      state,
      submissions,
      market,
      baseAsset,
      quoteAsset,
      providerIdentity,
      orderOwnershipReader,
      rejectedStrategyIds,
      now,
    }),
  }
}

function sumCommissionAmountForAsset({ fill, assetId }) {
  if (typeof assetId !== "string" || !assetId) {
    return "0"
  }
  let total = "0"
  for (const commission of fill.commissions ?? []) {
    if (commission.amount.asset.id === assetId) {
      total = addDecimal({
        left: total,
        right: commission.amount.amount,
      })
    }
  }
  return total
}

function createScenarioBalanceUpdater({ account }) {
  return (fill) => {
    const isBuy = fill.side === "BUY"
    const baseCommission = sumCommissionAmountForAsset({
      fill,
      assetId: fill.quantity?.asset?.id,
    })
    const quoteCommission = sumCommissionAmountForAsset({
      fill,
      assetId: fill.quoteQuantity?.asset?.id,
    })
    const baseQuantity = isBuy
      ? subtractDecimal({
        left: fill.quantity.amount,
        right: baseCommission,
      })
      : addDecimal({
        left: fill.quantity.amount,
        right: baseCommission,
      })
    const quoteQuantity = isBuy
      ? addDecimal({
        left: fill.quoteQuantity.amount,
        right: quoteCommission,
      })
      : subtractDecimal({
        left: fill.quoteQuantity.amount,
        right: quoteCommission,
      })
    const baseOperation = isBuy ? addDecimal : subtractDecimal
    const quoteOperation = isBuy ? subtractDecimal : addDecimal
    account.baseFree = baseOperation({
      left: account.baseFree,
      right: baseQuantity,
    })
    account.quoteFree = quoteOperation({
      left: account.quoteFree,
      right: quoteQuantity,
    })
  }
}

function createScenarioBrokerState({
  input,
  market,
  baseAsset,
  quoteAsset,
  providerIdentity,
  now,
}) {
  const { externalOpenOrderSymbol } = input
  const externalOpenOrders = externalOpenOrderSymbol
    ? [createOpenOrderSnapshot({
      order: new CanonicalOrder({
        clientOrderId: `external-client-${externalOpenOrderSymbol}`,
        brokerOrderId: `external-broker-${externalOpenOrderSymbol}`,
        providerInstanceId: providerIdentity.providerInstanceId,
        providerType: providerIdentity.providerType,
        accountId: providerIdentity.accountId,
        market,
        side: "BUY",
        type: "LIMIT",
        limitPrice: new Money({
          amount: input.marketPrice,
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
        status: "OPEN",
        createdAt: now(),
        acknowledgedAt: now(),
        updatedAt: now(),
      }),
    })]
    : []
  return {
    state: createBrokerTestState({ externalOpenOrders }),
    calls: [],
    submissions: [],
    orderOwnershipReader: { current: undefined },
    rejectedStrategyIds: new Set(),
    account: {
      baseFree: String(input.baseBalanceFree ?? "0"),
      quoteFree: String(input.quoteBalanceFree),
      snapshotSequence: 0,
    },
    priceState: {
      value: String(input.initialBuyPrice),
    },
  }
}

function createScenarioBrokerRuntime({ dependencies }) {
  return createScenarioBrokerInstance(dependencies)
}

function createScenarioBrokerResult({
  rawBroker,
  brokerBoundary,
  brokerBoundaryTrace,
  state,
  submissions,
  orderOwnershipReader,
  account,
  priceState,
  calls,
}) {
  return Object.freeze({
    broker: brokerBoundary.broker,
    state,
    submissions,
    orderOwnershipReader,
    brokerBoundaryTrace,
    getPriceBoundsCallCount: () => calls.filter((call) => call === "getOrderPriceBounds").length,
    getBlockedBrokerOperations: brokerBoundary.getBlockedOperations,
    emitPrice: (...arguments_) => rawBroker.emitPrice(...arguments_),
    emitBookTicker: (...arguments_) => rawBroker.emitBookTicker(...arguments_),
    emitUserDataEvent: (...arguments_) => rawBroker.emitUserDataEvent(...arguments_),
    setCurrentPrice: (price) => {
      priceState.value = String(price)
    },
    applyFillToBalances: createScenarioBalanceUpdater({ account }),
  })
}

function createScenarioBroker({
  input,
  market,
  marketMetadata,
  baseAsset,
  quoteAsset,
  providerIdentity,
  now,
}) {
  const brokerState = createScenarioBrokerState({
    input,
    market,
    baseAsset,
    quoteAsset,
    providerIdentity,
    now,
  })
  const dependencies = {
    input,
    market,
    marketMetadata,
    baseAsset,
    quoteAsset,
    providerIdentity,
    now,
    ...brokerState,
  }
  const rawBroker = createScenarioBrokerRuntime({ dependencies })
  const brokerBoundaryTrace = []
  const brokerBoundary = createHsrBrokerBoundary({
    broker: rawBroker,
    trace: brokerBoundaryTrace,
  })
  return createScenarioBrokerResult({
    rawBroker,
    brokerBoundary,
    brokerBoundaryTrace,
    ...brokerState,
  })
}

function createScenarioProviderIdentity({ definition }) {
  return Object.freeze({
    providerInstanceId: "scenario-runner-simulation",
    providerType: "binance",
    accountId: `scenario-${definition.id}`,
  })
}

function createScenarioRuntimeContext({
  brokerContext,
  store,
  marketContext,
  input,
  now,
  advanceClock,
  loggerRecords,
  orderOwnershipReader,
}) {
  let marketDataStarted = false
  function setOrderOwnershipReader({ readOwnership }) {
    if (typeof readOwnership !== "function") {
      throw new TypeError("Scenario order ownership reader must be a function.")
    }
    orderOwnershipReader.current = readOwnership
  }
  async function startMarketDataOnce({ startMarketData }) {
    if (marketDataStarted) {
      return
    }
    await startMarketData()
    marketDataStarted = true
  }
  return Object.freeze({
    brokerState: brokerContext.state,
    submissions: brokerContext.submissions,
    emitPrice: brokerContext.emitPrice,
    emitBookTicker: brokerContext.emitBookTicker,
    emitUserDataEvent: brokerContext.emitUserDataEvent,
    brokerBoundaryTrace: brokerContext.brokerBoundaryTrace,
    getPriceBoundsCallCount: brokerContext.getPriceBoundsCallCount,
    getBlockedBrokerOperations: brokerContext.getBlockedBrokerOperations,
    store,
    market: marketContext.market,
    baseAsset: marketContext.baseAsset,
    quoteAsset: marketContext.quoteAsset,
    input,
    now,
    advanceClock,
    setCurrentPrice: brokerContext.setCurrentPrice,
    startMarketDataOnce,
    applyFillToBalances: brokerContext.applyFillToBalances,
    setOrderOwnershipReader,
    loggerRecords,
  })
}

function createHarvesterStartupOptions({
  definition,
  input,
  providerIdentity,
  broker,
  store,
  now,
  logger,
  scenarioContext,
}) {
  const eventPublisher = createScenarioEventPublisher()
  return {
    appConfig: createScenarioOperationalConfig({
      definition,
      input,
    }),
    env: {
      NODE_ENV: "test",
      TRADING_MODE: "testnet",
      DEBUG_LPR_SELL_ORDER: "enabled",
    },
    providerIdentity,
    brokerAdapterFactory: async () => broker,
    operationalStateStore: store,
    eventPublisher,
    logger,
    now,
    deferMarketDataStart: true,
    executionRoutes: [
      ...(input.conservativeBuyEnabled === true ? [{
        strategyId: StrategyId.COIN_GRABBER,
        symbol: input.symbol,
      }] : []),
      {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        symbol: input.symbol,
      },
    ],
    scenarioContext,
  }
}

export async function createLegacyPositionReducerHarvesterRuntimeOptions({
  definition,
  runId,
  input,
}) {
  let currentTime = 1_800_000_000_000
  const now = () => currentTime
  const advanceClock = (milliseconds) => {
    currentTime += milliseconds
  }
  const runtimeSessionId = `hsr-${runId}`
  const providerIdentity = createScenarioProviderIdentity({ definition })
  const scenarioInput = createScenarioRuntimeInput({
    definition,
    input,
  })
  const marketContext = createScenarioMarket({ input: scenarioInput })
  const store = createScenarioOperationalStateStore({
    runtimeSessionId,
    now,
  })
  await store.initializeIfEmpty()
  const loggerContext = createScenarioLogger()
  const brokerContext = createScenarioBroker({
    input: scenarioInput,
    market: marketContext.market,
    marketMetadata: marketContext.marketMetadata,
    baseAsset: marketContext.baseAsset,
    quoteAsset: marketContext.quoteAsset,
    providerIdentity,
    now,
  })
  const scenarioContext = createScenarioRuntimeContext({
    brokerContext,
    store,
    marketContext,
    input: scenarioInput,
    now,
    advanceClock,
    loggerRecords: loggerContext.records,
    orderOwnershipReader: brokerContext.orderOwnershipReader,
  })
  return createHarvesterStartupOptions({
    definition,
    input: scenarioInput,
    providerIdentity,
    broker: brokerContext.broker,
    store,
    now,
    logger: loggerContext.logger,
    scenarioContext,
  })
}
