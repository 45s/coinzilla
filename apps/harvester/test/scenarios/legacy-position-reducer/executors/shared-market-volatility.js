import { isDeepStrictEqual } from "node:util"
import { resolveHarvesterOptions } from "../../../../src/bootstrap/config/resolve-harvester-options.js"
import { runLegacyPositionReducerApplicationScenario } from "../runners/run-application-scenario.js"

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

function createConflictingSharedMarketConfig({ input }) {
  return {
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
      "legacy-position-reducer": {
        enabled: true,
        pairs: {
          [input.marketSymbol]: {
            enabled: true,
            tradingEnvironment: "testnet",
            enableVolatilityProtection: input.lprProtectionEnabled,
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
}

function resolveConflictingSharedMarketVolatilityConfig({ input }) {
  return resolveHarvesterOptions({
    appConfig: createConflictingSharedMarketConfig({ input }),
    env: binanceEnv,
    executionRoutes: [
      {
        strategyId: "CG_coinGrabber",
        symbol: input.marketSymbol,
      },
      {
        strategyId: "legacy-position-reducer",
        symbol: input.marketSymbol,
      },
    ],
  })
}

async function resolveScenarioOutcome({ definition }) {
  try {
    await runLegacyPositionReducerApplicationScenario({
      scenario: definition,
      handlers: {
        "resolve-shared-market-volatility-config":
          resolveConflictingSharedMarketVolatilityConfig,
      },
    })
    return {
      configurationRejected: false,
      error: null,
    }
  } catch (error) {
    return {
      configurationRejected: true,
      error: error.message,
    }
  }
}

function createVolatilityAssertion({ actual, expected }) {
  return Object.freeze({
    name: "production configuration resolver rejects conflicting shared-market volatility settings",
    passed: isDeepStrictEqual(actual, expected),
    actual,
    expected,
  })
}

function createVolatilityTrace({ definition, actual }) {
  return Object.freeze([
    Object.freeze({
      id: "shared-market-volatility-config",
      kind: "production-configuration",
      label: "Resolve CG/LPR shared-market volatility settings before startup",
      source: "resolveHarvesterOptions",
      inputs: definition.given.input,
      outputs: actual,
    }),
  ])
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
  const actual = await resolveScenarioOutcome({ definition })
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const assertion = createVolatilityAssertion({
    actual,
    expected: definition.then,
  })
  return Object.freeze({
    runId,
    strategyId: "legacy-position-reducer",
    scenarioId: definition.id,
    scenarioName: definition.name,
    input,
    output: actual,
    expected: definition.then,
    assertions: Object.freeze([assertion]),
    passed: assertion.passed,
    trace: createVolatilityTrace({
      definition,
      actual,
    }),
    diagnostics: Object.freeze([]),
    source: "production-application-configuration",
  })
}
