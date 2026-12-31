import { StrategyId } from "../../../../src/shared/domain/strategy-ids.js"
import { Asset, Market, Money, Quantity, TradingRules } from "../../../bootstrap/broker-test-support.js"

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

export function createScenarioLogger() {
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

export function createScenarioEventPublisher() {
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

export function createScenarioOperationalStateRecord({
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

export function createScenarioRecordWriter({ records, runtimeSessionId, now }) {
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

export function verifyScenarioOperationalStateRecords({ records, runtimeSessionId }) {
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

export function resolveScenarioMarketConfiguration({ definition } = {}) {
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

export function createScenarioRuntimeInput({ definition, input = {} }) {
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

export function createScenarioAsset({ code }) {
  return new Asset({
    id: `asset:${code}`,
    code,
  })
}

export function createScenarioTradingRules({ market, baseAsset, quoteAsset, input }) {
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

export function createScenarioMarket({ input }) {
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


export function createScenarioLegacyPositionReducerPairs({ configuration, input }) {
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

export function createScenarioOperationalConfig({ definition, input }) {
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
