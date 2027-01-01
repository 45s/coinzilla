import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Asset, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { prepareHarvesterStartupState, startHarvester } from "../../src/bootstrap/start-harvester.js"
import { createBroker } from "./broker-test-support.js"
import { resolveHarvesterOptions } from "../../src/bootstrap/config/resolve-harvester-options.js"
import { createHarvesterStrategySubmissionOwnershipValidator } from "../../src/bootstrap/create-harvester-strategy-submission-ownership-validator.js"
import { createHarvesterStrategyFactValidators } from "../../src/bootstrap/create-harvester-strategy-fact-validators.js"
import { createLegacyPositionReducerStopWorkflow } from "../../src/strategies/legacy-position-reducer/use-cases/create-stop-workflow.js"
import { recordConfigurationBaseline } from "../../src/use-cases/record-configuration-baseline.js"
import { recordProcessStarted } from "../../src/use-cases/record-process-started.js"
import { recordProcessStopped } from "../../src/use-cases/record-process-stopped.js"
import {
  assertLegacyPositionReducerEvaluatorConfigured,
  assertLegacyPositionReducerRuntimeAcceptance,
} from "../../src/bootstrap/harvester-runtime-setup.js"

const validateStrategySubmissionOwnership = createHarvesterStrategySubmissionOwnershipValidator()
const strategyFactValidators = createHarvesterStrategyFactValidators()

export function createFileOperationalStateStore(options = {}) {
  let storePromise
  const getStore = () => {
    storePromise ??= import("../../src/operational-state/infrastructure/create-file-store.js")
      .then(({ createFileOperationalStateStore: createStore }) => createStore({
        validateStrategySubmissionOwnership,
        strategyFactValidators,
        ...options,
      }))
    return storePromise
  }
  const invoke = (method) => (...args) => getStore().then((store) => store[method](...args))
  return Object.freeze({
    runtimeSessionId: options.runtimeSessionId,
    initialize: invoke("initialize"),
    initializeIfEmpty: invoke("initializeIfEmpty"),
    append: invoke("append"),
    verify: invoke("verify"),
    readAll: invoke("readAll"),
  })
}

const createRecoverySellerStopWorkflow = createLegacyPositionReducerStopWorkflow
const assertRecoverySellerEvaluatorConfigured = assertLegacyPositionReducerEvaluatorConfigured
const assertRecoverySellerRuntimeAcceptance = assertLegacyPositionReducerRuntimeAcceptance

export { mkdtemp, rm, os, path, prepareHarvesterStartupState, startHarvester, resolveHarvesterOptions, createLegacyPositionReducerStopWorkflow, createRecoverySellerStopWorkflow, recordConfigurationBaseline, recordProcessStarted, recordProcessStopped, assertLegacyPositionReducerEvaluatorConfigured, assertRecoverySellerEvaluatorConfigured, assertLegacyPositionReducerRuntimeAcceptance, assertRecoverySellerRuntimeAcceptance }
export { Asset, Balance, CanonicalOrder, Fill, Market, Money, Order, Quantity, TradingRules, multiplyDecimal, createMarketTradingRules, createMarketMetadata, createOpenOrderSnapshot, createBinanceCapabilities, createBrokerTestState, createBrokerOrderPorts, createBrokerAccountPorts, createBrokerCandlePorts, createBrokerPriceStreamPorts, createBrokerUserDataPorts, createBroker, makeVolatilityReadyBroker } from "./broker-test-support.js"

export const testEventPublisher = Object.freeze({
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

export async function waitForTestSignal(...args) {
  const [promise, label, getDiagnostics, timeoutMs = 15_000] = args
  let timeout
  try {
    await Promise.race([
      promise,
      new Promise((...executorArgs) => {
        const [, reject] = executorArgs
        timeout = setTimeout(() => {
          reject(new Error(
            `${label  } was not observed within ${  timeoutMs  }ms; diagnostics: ${ 
            JSON.stringify(getDiagnostics())}`,
          ))
        }, timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timeout)
  }
}

export const appConfig = {
  strategies: {
    CG_coinGrabber: {
      enabled: true,
      settings: {
        conservative: { enabled: true },
        aggressive: { enabled: false }
      },
      pairs: {
        BTCUSDT: {
          enabled: true,
          tradingEnvironment: "both",
          enableVolatilityProtection: true,
          investmentLimit: "100",
          orderQuantity: "0.01",
          keepQuantity: 0.001,
          minProfit: 0.01,
          priceStepPercent: 0.05,
          pricePrecision: 2,
          quantityPrecision: 3,
          fees: {
            makerRate: "0",
            takerRate: "0",
          },
        },
        ETHUSDT: {
          enabled: false,
          tradingEnvironment: "both",
          enableVolatilityProtection: true,
          investmentLimit: "100",
          orderQuantity: "0.1",
          keepQuantity: 0.001,
          minProfit: 0.01,
          priceStepPercent: 0.05,
          pricePrecision: 2,
          quantityPrecision: 3,
          fees: {
            makerRate: "0",
            takerRate: "0",
          },
        },
      },
    },
  },
}

export const withExternalOrdersPolicy = (...args) => {
  const [symbol, externalOrdersPolicy] = args
  return {
  ...appConfig,
  strategies: {
    ...appConfig.strategies,
    CG_coinGrabber: {
      ...appConfig.strategies.CG_coinGrabber,
      pairs: {
        ...appConfig.strategies.CG_coinGrabber.pairs,
        [symbol]: {
          ...appConfig.strategies.CG_coinGrabber.pairs[symbol],
          externalOrdersPolicy,
        },
      },
    },
  },
  }
}

export const binanceEnv = {
  NODE_ENV: "test",
  TRADING_MODE: "testnet",
  BINANCE_API_KEY: "key",
  BINANCE_API_SECRET_KEY: "secret",
}

export const startHarvesterForTest = (input = {}) => {
  // Preserve the caller's publisher identity. Add test durability capabilities
  // in place so the runtime receives the exact injected application publisher.
  const eventPublisher = input.eventPublisher ?? testEventPublisher
  if (input.eventPublisher) {
    if (typeof eventPublisher.flush !== "function") {
      eventPublisher.flush = testEventPublisher.flush
    }
    if (typeof eventPublisher.flushWrites !== "function") {
      eventPublisher.flushWrites = testEventPublisher.flushWrites
    }
  }
  return startHarvester({
    ...input,
    env: {
      ...binanceEnv,
      ...input.env
    },
    brokerAdapterFactory: input.brokerAdapterFactory ?? (({ config: brokerConfig } = {}) =>
      createBroker([], { tradingMode: brokerConfig.tradingMode })),
    eventPublisher,
  })
}

export function createTwoMarketStartupConfig() {
  const strategy = appConfig.strategies.CG_coinGrabber
  return {
    ...appConfig,
    strategies: {
      ...appConfig.strategies,
      CG_coinGrabber: {
        ...strategy,
        pairs: {
          ...strategy.pairs,
          ETHUSDT: {
            ...strategy.pairs.ETHUSDT,
            enabled: true,
          },
        },
      },
    },
  }
}

export const createFill = ({
  tradeId = "trade-1",
  quantity = "0.01"
} = {}) => {
  const baseAsset = new Asset({
    id: "asset:BTC",
    code: "BTC"
  })
  const quoteAsset = new Asset({
    id: "asset:USDT",
    code: "USDT"
  })
  const market = new Market({
    venue: "binance",
    symbol: "BTCUSDT",
    baseAsset,
    quoteAsset
  })
  return new Fill({
    tradeId,
    brokerOrderId: `order-${  tradeId}`,
    market,
    side: "BUY",
    price: new Money({
      amount: "65000",
      asset: quoteAsset
    }),
    quantity: new Quantity({
      amount: quantity,
      asset: baseAsset
    }),
    quoteQuantity: new Money({
      amount: "650",
      asset: quoteAsset
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

export async function createPriorProcessHistory({ directory, runtimeSessionId, priorAppConfig, clean = false } = {}) {
  const store = createFileOperationalStateStore({
    directory,
    runtimeSessionId,
  })
  const initialization = await store.initialize()
  assert.equal(initialization.ok, true, "the prior process history fixture must start from a valid durable ledger")
  const baseline = await recordConfigurationBaseline({
    operationalStateStore: store,
    appConfig: priorAppConfig,
  })
  assert.equal(baseline.ok, true, baseline.errors?.[0]?.message)
  const started = await recordProcessStarted({
    operationalStateStore: store,
    configurationFingerprint: baseline.data.fingerprint,
    strategyName: baseline.data.strategyName,
    markets: baseline.data.markets,
    tradingEnabled: true,
  })
  assert.equal(started.ok, true, started.errors?.[0]?.message)
  if (clean) {
    const stopped = await recordProcessStopped({
      operationalStateStore: store,
      reason: "CLEAN_TEST_SHUTDOWN",
      clean: true,
    })
    assert.equal(stopped.ok, true, stopped.errors?.[0]?.message)
  }
}
