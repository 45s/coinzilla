import { isDeepStrictEqual } from "node:util"
import { resolveHarvesterOptions } from "../../../src/bootstrap/config/resolve-harvester-options.js"
const appConfig = {
  strategies: {
    CG_coinGrabber: {
      enabled: true,
      settings: {
        conservative: { enabled: true },
        aggressive: { enabled: false },
      },
      pairs: {
        BTCUSDT: {
          enabled: true,
          tradingEnvironment: "both",
          enableVolatilityProtection: true,
          investment: 100,
          orderQuantity: 0.01,
          keepQuantity: 0.001,
          minProfit: 0.01,
          priceStepPercent: 0.05,
          pricePrecision: 2,
          quantityPrecision: 3,
          makerPercent: 0,
          takerPercent: 0,
        },
        ETHUSDT: {
          enabled: false,
          tradingEnvironment: "both",
          enableVolatilityProtection: true,
          investment: 100,
          orderQuantity: 0.1,
          keepQuantity: 0.001,
          minProfit: 0.01,
          priceStepPercent: 0.05,
          pricePrecision: 2,
          quantityPrecision: 3,
          makerPercent: 0,
          takerPercent: 0,
        },
      },
    },
  },
}

const binanceEnv = {
  NODE_ENV: "test",
  TRADING_MODE: "testnet",
  BINANCE_API_KEY: "key",
  BINANCE_API_SECRET_KEY: "secret",
}

import { runRecoverySellerApplicationScenario } from "../runners/run-application-scenario.js"

function resolveConflictingSharedMarketVolatilityConfig({ input }) {
  const conflictingConfig = {
    ...appConfig,
    strategies: {
      ...appConfig.strategies,
      CG_coinGrabber: {
        ...appConfig.strategies.CG_coinGrabber,
        pairs: {
          ...appConfig.strategies.CG_coinGrabber.pairs,
          [input.marketSymbol]: {
            ...appConfig.strategies.CG_coinGrabber.pairs.BTCUSDT,
            enableVolatilityProtection: input.cgProtectionEnabled,
          },
        },
      },
      RS_recoverySeller: {
        enabled: true,
        pairs: {
          [input.marketSymbol]: {
            enabled: true,
            tradingEnvironment: "testnet",
            enableVolatilityProtection: input.rsProtectionEnabled,
            legacyPosition: {
              invested: 10,
              quantity: 1,
            },
            sellQuantity: 1,
            investment: 10,
            orderQuantity: 1,
            minProfit: 0.01,
            priceStepPercent: 0.5,
            makerPercent: 0.1,
            takerPercent: 0.1,
          },
        },
      },
    },
  }
  return resolveHarvesterOptions({
    appConfig: conflictingConfig,
    env: binanceEnv,
    executionRoutes: [
      {
        strategyId: "CG_coinGrabber",
        symbol: input.marketSymbol,
      },
      {
        strategyId: "RS_recoverySeller",
        symbol: input.marketSymbol,
      },
    ],
  })
}

export async function executeSharedMarketVolatilityScenario({
  definition,
  runId,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  let actual
  try {
    await runRecoverySellerApplicationScenario({
      scenario: definition,
      handlers: {
        "resolve-shared-market-volatility-config":
          resolveConflictingSharedMarketVolatilityConfig,
      },
    })
    actual = {
      configurationRejected: false,
      error: null,
    }
  } catch (error) {
    actual = {
      configurationRejected: true,
      error: error.message,
    }
  }
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const passed = isDeepStrictEqual(actual, definition.then)
  const assertion = Object.freeze({
    name: "production configuration resolver rejects conflicting shared-market volatility settings",
    passed,
    actual,
    expected: definition.then,
  })
  return Object.freeze({
    runId,
    strategyId: "RS",
    scenarioId: definition.id,
    scenarioName: definition.name,
    input,
    output: actual,
    expected: definition.then,
    assertions: Object.freeze([assertion]),
    passed,
    trace: Object.freeze([
      Object.freeze({
        id: "shared-market-volatility-config",
        kind: "production-configuration",
        label: "Resolve CG/RS shared-market volatility settings before startup",
        source: "resolveHarvesterOptions",
        inputs: definition.given.input,
        outputs: actual,
      }),
    ]),
    diagnostics: Object.freeze([]),
    source: "production-application-configuration",
  })
}
