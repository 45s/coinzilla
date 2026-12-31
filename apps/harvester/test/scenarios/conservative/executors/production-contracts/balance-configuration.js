import { strategyConfigValidators, resolveRuntimeConfig, validateAppConfig, selectPairsForTradingMode, assertion, result, checkSignal, createPairInvestmentAllocation, createAccountReservationAllocation, createExternalOrderEvidence } from "./shared.js"

export async function executeConservativeBalanceScenario({ runId,
  signal } = {}) {
  checkSignal(signal)
  const pairAllocation = createPairInvestmentAllocation()
  const accountAllocation = createAccountReservationAllocation()
  const externalOrder = createExternalOrderEvidence()
  const actual = {
    pairExecutableCount: pairAllocation.data?.executableActions.length,
    pairDeferredReasons: pairAllocation.data?.deferredActions.map((item) => item.reason),
    remainingInvestment: pairAllocation.data?.remainingInvestment,
    accountReservedQuoteDeferredReason: accountAllocation.data?.deferredActions[0]?.reason,
    externalOrderUnowned: externalOrder.unknown,
  }
  const expected = {
    pairExecutableCount: 1,
    pairDeferredReasons: ["PAIR_INVESTMENT_LIMIT"],
    remainingInvestment: "4",
    accountReservedQuoteDeferredReason: "INSUFFICIENT_QUOTE_BALANCE",
    externalOrderUnowned: true,
  }
  return result({
    runId,
    output: { allocation: actual },
    assertions: [assertion({
      name: "account-wide reservations, pair investment limits and external-order ownership are enforced",
      actual,
      expected,
    })],
    trace: [
      { source: "allocateOrderCommitments",
        scope: "pair investment",
        result: pairAllocation.data },
      { source: "allocateOrderCommitments",
        scope: "account reservation",
        result: accountAllocation.data },
      { source: "OrderRegistry.applyUpdate",
        scope: "external order",
        unknown: externalOrder.unknown },
    ],
  })
}

export function createValidScenarioAppConfig() {
  return {
    strategies: {
      CG_coinGrabber: {
        enabled: true,
        settings: {
          conservative: { enabled: true },
          aggressive: { enabled: false },
        },
        pairs: {
          BASEQUOTE: {
            enabled: true,
            tradingEnvironment: "both",
            enableVolatilityProtection: true,
            investmentLimit: "100",
            orderQuantity: "5",
            keepQuantity: 0.01,
            minProfit: 0.01,
            priceStepPercent: 0.05,
            pricePrecision: 3,
            quantityPrecision: 1,
            fees: {
              makerRate: "0",
              takerRate: "0.001",
            },
          },
        },
      },
    },
  }
}

export function createConservativeConfigurationFacts() {
  const pairs = {
    BASEQUOTE: {
      enabled: true,
      tradingEnvironment: "testnet",
    },
    BASEUSDT: {
      enabled: true,
      tradingEnvironment: "live",
    },
    BASEFDUSD: {
      enabled: true,
      tradingEnvironment: "both",
    },
  }
  const testnet = selectPairsForTradingMode({
    pairs,
    tradingMode: "testnet",
  })
  const live = selectPairsForTradingMode({
    pairs,
    tradingMode: "live",
  })
  const runtime = resolveRuntimeConfig({
    tradingMode: "testnet",
    environment: "scenario",
  })
  const validConfig = createValidScenarioAppConfig()
  const validConfigAccepted = validateAppConfig({
    config: validConfig,
    strategyConfigValidators,
  }) === validConfig
  const invalidConfig = createValidScenarioAppConfig()
  invalidConfig.strategies.CG_coinGrabber.pairs.BASEQUOTE.minProfit = 0
  let invalidConfigRejected = false
  try {
    validateAppConfig({
      config: invalidConfig,
      strategyConfigValidators,
    })
  } catch {
    invalidConfigRejected = true
  }
  return {
    testnetSymbols: Object.keys(testnet).sort(),
    liveSymbols: Object.keys(live).sort(),
    runtimeMode: runtime.tradingMode,
    validConfigAccepted,
    invalidConfigRejected,
  }
}

export async function executeConservativeConfigurationScenario({ runId, signal } = {}) {
  checkSignal(signal)
  const actual = createConservativeConfigurationFacts()
  const expected = {
    testnetSymbols: ["BASEFDUSD", "BASEQUOTE"],
    liveSymbols: ["BASEFDUSD", "BASEUSDT"],
    runtimeMode: "testnet",
    validConfigAccepted: true,
    invalidConfigRejected: true,
  }
  return result({
    runId,
    output: { configuration: actual },
    assertions: [
      assertion({
        name: "production configuration validation rejects invalid pair economics and filters pairs by trading environment",
        actual,
        expected,
      }),
    ],
    trace: [
      {
        source: "validateAppConfig",
        validConfigAccepted: actual.validConfigAccepted,
        invalidConfigRejected: actual.invalidConfigRejected,
      },
      { source: "selectPairsForTradingMode" },
      { source: "resolveRuntimeConfig" },
    ],
  })
}
