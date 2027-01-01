import { isDeepStrictEqual } from "node:util"
import { resolveHarvesterOptions } from "../../../../src/bootstrap/config/resolve-harvester-options.js"
import { createSubmissionGate } from "../../../../src/shared/application/create-submission-gate.js"
import { StrategyId } from "../../../../src/shared/domain/strategy-ids.js"
import { createLegacyPositionReducerSubmissionPolicy } from "../../../../src/strategies/legacy-position-reducer/index.js"
import { executeSharedMarketVolatilityCancellationScenario } from "../../../../src/strategies/coin-grabber/conservative/use-cases/trading-engine.multi-market.test.js"
import { runLegacyPositionReducerApplicationScenario } from "../runners/run-application-scenario.js"

const appConfig = {
  strategies: {
    CG_coinGrabber: {
      enabled: true,
      settings: {
        conservative: {
          enabled: true,
        },
        aggressive: {
          enabled: false,
        },
      },
      pairs: {
        BTCUSDT: {
          enabled: true,
          tradingEnvironment: "both",
          enableVolatilityProtection: true,
          investmentLimit: "100",
          orderQuantity: 0.01,
          keepQuantity: 0.001,
          minProfit: 0.01,
          priceStepPercent: 0.05,
          pricePrecision: 2,
          quantityPrecision: 3,
          fees: Object.freeze({
            makerRate: "0",
            takerRate: "0",
          }),
        },
        ETHUSDT: {
          enabled: false,
          tradingEnvironment: "both",
          enableVolatilityProtection: true,
          investmentLimit: "100",
          orderQuantity: 0.1,
          keepQuantity: 0.001,
          minProfit: 0.01,
          priceStepPercent: 0.05,
          pricePrecision: 2,
          quantityPrecision: 3,
          fees: Object.freeze({
            makerRate: "0",
            takerRate: "0",
          }),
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
  const cgPairs = appConfig.strategies.CG_coinGrabber.pairs
  return {
    ...appConfig,
    strategies: {
      ...appConfig.strategies,
      CG_coinGrabber: {
        ...appConfig.strategies.CG_coinGrabber,
        pairs: {
          ...cgPairs,
          [input.marketSymbol]: {
            ...cgPairs.BTCUSDT,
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
            investmentLimit: "10",
            orderQuantity: 1,
            minProfit: 0.01,
            priceStepPercent: 0.5,
            fees: Object.freeze({
              makerRate: "0.001",
              takerRate: "0.001",
            }),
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

function createRsOnlyVolatilityConfig({ marketSymbol = "ETHUSDT" } = {}) {
  return {
    ...appConfig,
    strategies: {
      ...appConfig.strategies,
      "legacy-position-reducer": {
        enabled: true,
        pairs: {
          [marketSymbol]: {
            enabled: true,
            tradingEnvironment: "testnet",
            enableVolatilityProtection: true,
            externalOrdersPolicy: "BLOCK",
            investmentLimit: "10",
            orderQuantity: 1,
            minProfit: 0.01,
            priceStepPercent: 0.5,
            fees: Object.freeze({
              makerRate: "0.001",
              takerRate: "0.001",
            }),
            pricePrecision: 4,
            quantityPrecision: 4,
            legacyPosition: {
              invested: 10,
              quantity: 1,
            },
            sellQuantity: 1,
          },
        },
      },
    },
  }
}

function createVolatilityProtectedSubmissionGate({
  marketSymbol = "BTCUSDT",
  marketPaused = false,
  protectionEnabled = true,
  volatilityCalls = [],
} = {}) {
  const state = {
    shutdownBuyGate: false,
    paused: new Set(marketPaused ? [marketSymbol] : []),
    operatorPausedMarkets: new Set(),
    volatilityProtection: new Map([[marketSymbol, {
      mode: "PROTECTED",
      reason: "HIGH_VOLATILITY",
    }]]),
    prices: new Map([[marketSymbol, {
      price: "100",
      timestamp: 1,
    }]]),
    books: new Map(),
  }
  return createSubmissionGate({
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    strategySubmissionPolicies: {
      [StrategyId.LEGACY_POSITION_REDUCER]: createLegacyPositionReducerSubmissionPolicy(),
    },
    state,
    isShutdownRecoverySubmissionAllowed: () => false,
    isStopping: () => false,
    hasBlockingOpenOrdersForSymbol: () => false,
    canTrade: () => true,
    isMarketPriceFresh: () => true,
    getVolatilityData: () => {
      volatilityCalls.push(marketSymbol)
      return {
        ok: true,
        data: {
          status: {
            isReady: true,
          },
          metrics: {
            volatilityRatio: "2",
          },
        },
      }
    },
    isVolatilityProtectionEnabledForSymbol: () => protectionEnabled,
    isMarketBookFresh: () => true,
    isPostOnlyOrderCrossing: () => false,
    getAccountSafetyBlocker: () => null,
  })
}

function createSubmissionGateOrder({ side = "SELL", marketSymbol = "BTCUSDT" } = {}) {
  return {
    market: {
      id: `binance:spot:${marketSymbol}`,
      symbol: marketSymbol,
    },
    side,
    type: "LIMIT",
    limitPrice: {
      amount: "100",
    },
  }
}

async function resolveConfigurationConflict({ definition }) {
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

async function evaluateRsOnlyVolatilityGate({ input }) {
  const resolved = await resolveHarvesterOptions({
    appConfig: createRsOnlyVolatilityConfig({
      marketSymbol: input.marketSymbol,
    }),
    env: binanceEnv,
    executionSymbols: [input.marketSymbol],
    executionRoutes: [{
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      symbol: input.marketSymbol,
    }],
  })
  const protectionEnabled = resolved.legacyPositionReducerPairs[input.marketSymbol]
    .enableVolatilityProtection
  const gate = createVolatilityProtectedSubmissionGate({
    marketSymbol: input.marketSymbol,
    protectionEnabled,
  })
  const decision = gate({
    order: createSubmissionGateOrder({
      side: "BUY",
      marketSymbol: input.marketSymbol,
    }),
    purpose: "RECOVERY_BUY",
  })
  return {
    configurationResolved: true,
    conservativePairCount: Object.keys(resolved.conservativePairs).length,
    lprPairCount: Object.keys(resolved.legacyPositionReducerPairs).length,
    lprProtectionEnabled: protectionEnabled,
    buyAllowed: decision.allowed,
    buyBlockReason: decision.reason,
  }
}

function evaluateDisabledVolatilityProtectionGate() {
  const volatilityCalls = []
  const gate = createVolatilityProtectedSubmissionGate({
    protectionEnabled: false,
    volatilityCalls,
  })
  const unpausedDecision = gate({
    order: createSubmissionGateOrder({
      side: "BUY",
    }),
    purpose: "RECOVERY_BUY",
  })
  const pausedGate = createVolatilityProtectedSubmissionGate({
    marketPaused: true,
    protectionEnabled: false,
    volatilityCalls,
  })
  const pausedDecision = pausedGate({
    order: createSubmissionGateOrder({
      side: "BUY",
    }),
    purpose: "RECOVERY_BUY",
  })
  return {
    unpausedDecision,
    volatilityReadCount: volatilityCalls.length,
    pausedDecision,
  }
}

function evaluateRecoverySellVolatilityException() {
  const blockedGate = createVolatilityProtectedSubmissionGate({
    marketPaused: true,
  })
  const pausedRecoverySell = blockedGate({
    order: createSubmissionGateOrder({
      side: "SELL",
    }),
    purpose: "RECOVERY_SELL",
  })
  const eligibleGate = createVolatilityProtectedSubmissionGate()
  const unpausedRecoverySell = eligibleGate({
    order: createSubmissionGateOrder({
      side: "SELL",
    }),
    purpose: "RECOVERY_SELL",
  })
  return {
    pausedRecoverySell,
    unpausedRecoverySell,
  }
}

async function resolveScenarioOutcome({ definition }) {
  const { input } = definition.given
  const stepType = definition.when[0].type
  if (stepType === "resolve-shared-market-volatility-config") {
    return resolveConfigurationConflict({ definition })
  }
  if (stepType === "evaluate-rs-only-volatility-gate") {
    return evaluateRsOnlyVolatilityGate({ input })
  }
  if (stepType === "evaluate-disabled-volatility-protection-gate") {
    return evaluateDisabledVolatilityProtectionGate()
  }
  if (stepType === "evaluate-recovery-sell-volatility-exception") {
    return evaluateRecoverySellVolatilityException()
  }
  if (stepType === "cancel-only-owned-buy-orders-under-volatility") {
    return executeSharedMarketVolatilityCancellationScenario()
  }
  throw new Error(`Unsupported shared-market volatility HSR step: ${stepType}`)
}

function createVolatilityAssertion({
    definition,
    actual,
    expected,
  }) {
  return Object.freeze({
    name: `production shared-market volatility scenario ${definition.id} matches its independent business oracle`,
    passed: isDeepStrictEqual(actual, expected),
    actual,
    expected,
  })
}

function resolveVolatilityTraceSource({ stepType }) {
  if (stepType === "cancel-only-owned-buy-orders-under-volatility") {
    return "makeVolatilityProtectionWorkflow.processVolatilitySnapshot"
  }
  if (stepType.includes("gate") || stepType.includes("exception")) {
    return "createSubmissionGate"
  }
  return "resolveHarvesterOptions"
}

function createVolatilityTrace({
    definition,
    actual,
  }) {
  const stepType = definition.when[0].type
  return Object.freeze([
    Object.freeze({
      id: "shared-market-volatility-behavior",
      kind: "production-application-workflow",
      label: `Execute ${stepType} against the LPR shared-market policy`,
      source: resolveVolatilityTraceSource({ stepType }),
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
    definition,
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
