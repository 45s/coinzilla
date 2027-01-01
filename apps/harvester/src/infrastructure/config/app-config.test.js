import test from "node:test"
import assert from "node:assert/strict"
import { SystemCustomError } from "@coinzilla/utils"
import {
  HarvesterFinancialConfigurationError,
  FINANCIAL_CONFIGURATION_ERROR_CODES,
} from "../../shared/domain/financial-configuration-error.js"
import {
  ConfigValidationError,
  resolveRuntimeConfig,
  validateAppConfig,
} from "./app-config.js"
import { EXTERNAL_ORDERS_POLICIES } from "../../domain/external-orders-policy.js"
import { TRADING_ENVIRONMENTS } from "../../domain/trading-environment.js"
import { StrategyId } from "../../shared/domain/strategy-ids.js"
import { BROKER_IDS } from "../../shared/domain/broker-identifiers.js"
import { OPERATOR_CONTROL_CONFIG } from "../../../config/operator-control.js"
import { appConfig } from "../../../config/index.js"
import { loadAppConfig } from "./load-app-config.js"
import { createHarvesterStrategyConfigValidators } from "../../bootstrap/create-harvester-strategy-config-validators.js"

const strategyConfigValidators = createHarvesterStrategyConfigValidators()
const validateConfig = (config) => validateAppConfig({
  config,
  strategyConfigValidators,
})
const loadConfig = (options = {}) => loadAppConfig({
  ...options,
  strategyConfigValidators,
})

const createAppConfig = () => ({
  strategies: {
    CG_coinGrabber: {
      enabled: true,
      settings: {
        conservative: { enabled: true },
        aggressive: { enabled: false },
      },
      pairs: {
        ZROFDUSD: {
          enabled: true,
          tradingEnvironment: TRADING_ENVIRONMENTS.BOTH,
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
            takerRate: "0.001"
          },
        },
      },
    },
    [StrategyId.GRID]: { enabled: false,
    pairs: {} },
  },
})

test("exposes stable named trading-environment values", () => {
  assert.deepEqual(TRADING_ENVIRONMENTS,
  { BOTH: "both",
TESTNET: "testnet",
LIVE: "live" })
  assert.equal(Object.isFrozen(TRADING_ENVIRONMENTS),
  true,
  "The shared environment constants must not be mutable.")
})

test("requires an explicit supported tradingEnvironment on every pair", () => {
  for (const tradingEnvironment of Object.values(TRADING_ENVIRONMENTS)) {
    const config = createAppConfig()
    config.strategies.CG_coinGrabber.pairs.ZROFDUSD.tradingEnvironment = tradingEnvironment
    assert.equal(validateConfig(config),
    config,
    `Each documented pair environment must be accepted explicitly: ${  tradingEnvironment}`)
  }
  const missingEnvironment = createAppConfig()
  delete missingEnvironment.strategies.CG_coinGrabber.pairs.ZROFDUSD.tradingEnvironment
  assert.throws(
    () => validateConfig(missingEnvironment),
    (error) => error instanceof ConfigValidationError && error.path === "strategies.CG_coinGrabber.pairs.ZROFDUSD.tradingEnvironment",
    "A pair without tradingEnvironment must fail instead of receiving an implicit default.",
  )
  for (const invalidValue of ["production",
  "TESTNET",
  "",
  null]) {
    const config = createAppConfig()
    config.strategies.CG_coinGrabber.pairs.ZROFDUSD.tradingEnvironment = invalidValue
    assert.throws(
      () => validateConfig(config),
      (error) => error instanceof ConfigValidationError && error.path === "strategies.CG_coinGrabber.pairs.ZROFDUSD.tradingEnvironment",
      `Unsupported pair environments must fail validation: ${  JSON.stringify(invalidValue)}`,
    )
  }
})

test("validates strategy-owned pairs without requiring exchange-mode configuration in JSON", () => {
  const config = createAppConfig()
  assert.equal(validateConfig(config),
  config,
  "Strategy and pair settings must remain valid without a runtime profile block.")
  assert.equal(Object.hasOwn(config,
  "runtime"),
  false,
  "Exchange selection must not be stored in config/index.js.")
  assert.equal(config.strategies.CG_coinGrabber.pairs.ZROFDUSD.investmentLimit,
  "100",
  "The pair investment setting must remain part of strategy configuration.")
})

test("registers GC-aggressive as disabled and rejects early runtime enablement", async () => {
  assert.equal(
    appConfig.strategies[StrategyId.COIN_GRABBER_AGGRESSIVE].enabled,
    false,
    "GC-aggressive must remain disabled until its independent runtime lifecycle is accepted",
  )
  assert.deepEqual(
    appConfig.strategies[StrategyId.COIN_GRABBER_AGGRESSIVE].pairs,
    {},
    "GC-aggressive must not receive markets before its independent runtime is available",
  )
  const effectiveConfig = await loadConfig()
  assert.equal(
    validateConfig(effectiveConfig),
    effectiveConfig,
    "the disabled strategy identity may be registered after exchange-derived pair precision is resolved",
  )

  const enabledConfig = {
    ...effectiveConfig,
    strategies: {
      ...effectiveConfig.strategies,
      [StrategyId.COIN_GRABBER_AGGRESSIVE]: {
        enabled: true,
        pairs: {},
      },
    },
  }
  assert.throws(
    () => validateConfig(enabledConfig),
    (error) => error instanceof ConfigValidationError &&
      error.path === `strategies.${StrategyId.COIN_GRABBER_AGGRESSIVE}.enabled`,
    "GC-aggressive must fail closed until its independent order lifecycle and recovery runtime are accepted",
  )
})

test("accepts disabled process-restart recovery and rejects enabling the unfinished feature", () => {
  const config = createAppConfig()
  config.strategies.CG_coinGrabber.settings.processRecovery = { enabled: false }
  assert.equal(validateConfig(config),
  config)

  config.strategies.CG_coinGrabber.settings.processRecovery.enabled = true
  assert.throws(
    () => validateConfig(config),
    (error) => error instanceof ConfigValidationError &&
      error.path === "strategies.CG_coinGrabber.settings.processRecovery.enabled",
    "Process-restart recovery must remain disabled until its complete readiness and crash/restart gates are accepted.",
  )

  const legacyConfig = createAppConfig()
  legacyConfig.strategies.CG_coinGrabber.settings.recovery = { enabled: false }
  assert.throws(
    () => validateConfig(legacyConfig),
    (error) => error instanceof ConfigValidationError &&
      error.path === "strategies.CG_coinGrabber.settings.recovery",
    "The ambiguous legacy strategy recovery setting must not be silently ignored.",
  )
})

test("composes raw CG strategy settings and resolves precision from the shared token registry", async () => {
  assert.equal(appConfig.strategies.CG_coinGrabber.settings.processRecovery.enabled,
  false)
  for (const pair of Object.values(appConfig.strategies.CG_coinGrabber.pairs)) {
    assert.equal(Object.hasOwn(pair,
    "pricePrecision"),
    false,
    "Operator strategy config must not duplicate exchange-derived price precision.")
    assert.equal(Object.hasOwn(pair,
    "quantityPrecision"),
    false,
    "Operator strategy config must not duplicate exchange-derived quantity precision.")
  }
  const effectiveConfig = await loadConfig()
  assert.equal(validateConfig(effectiveConfig),
  effectiveConfig,
  "The runtime configuration must validate after authoritative market precision is resolved.")
})

test("accepts only ignore or block for each pair's external-order policy", () => {
  const config = createAppConfig()
  const pair = config.strategies.CG_coinGrabber.pairs.ZROFDUSD

  assert.equal(validateConfig(config),
  config,
  "Omitted policy must retain the default ignore behavior.")
  pair.externalOrdersPolicy = EXTERNAL_ORDERS_POLICIES.IGNORE
  assert.equal(validateConfig(config),
  config)
  pair.externalOrdersPolicy = EXTERNAL_ORDERS_POLICIES.BLOCK
  assert.equal(validateConfig(config),
  config)
  pair.externalOrdersPolicy = "adopt"
  assert.throws(
    () => validateConfig(config),
    (error) => error instanceof ConfigValidationError &&
      error.path === "strategies.CG_coinGrabber.pairs.ZROFDUSD.externalOrdersPolicy" &&
      error.expected === "ignore or block",
  )
})


test("requires an explicit per-pair volatility protection boolean", () => {
  const config = createAppConfig()
  const pair = config.strategies.CG_coinGrabber.pairs.ZROFDUSD
  delete pair.enableVolatilityProtection
  assert.throws(() => validateConfig(config),
  (error) =>
    error instanceof ConfigValidationError &&
    error.path === "strategies.CG_coinGrabber.pairs.ZROFDUSD.enableVolatilityProtection" &&
    error.expected === "a boolean",
  "Every pair must explicitly declare whether volatility protection is enabled.")
  pair.enableVolatilityProtection = false
  assert.equal(validateConfig(config),
  config,
  "An explicit false value must be accepted for an opted-out pair.")
  pair.enableVolatilityProtection = true
  assert.equal(validateConfig(config),
  config,
  "An explicit true value must retain protection.")
})

test("rejects non-boolean per-pair volatility protection values", () => {
  for (const invalidValue of [null,
  0,
  1,
  "false",
  "true"]) {
    const config = createAppConfig()
    config.strategies.CG_coinGrabber.pairs.ZROFDUSD.enableVolatilityProtection = invalidValue
    assert.throws(() => validateConfig(config),
    (error) =>
      error instanceof ConfigValidationError &&
      error.path === "strategies.CG_coinGrabber.pairs.ZROFDUSD.enableVolatilityProtection" &&
      error.expected === "a boolean",
    `The required volatility setting must reject non-boolean values: ${  JSON.stringify(invalidValue)}`)
  }
})

test("requires a minimum-profit threshold on every pair", () => {
  const config = createAppConfig()
  delete config.strategies.CG_coinGrabber.pairs.ZROFDUSD.minProfit
  assert.throws(() => validateConfig(config),
  /pairs.*ZROFDUSD.*minProfit/)
})

test("accepts independent minimum-profit thresholds for each market", () => {
  const config = createAppConfig()
  const strategyConfig = config.strategies.CG_coinGrabber
  delete strategyConfig.settings.minProfit
  strategyConfig.pairs.ZROFDUSD.minProfit = 0.01
  strategyConfig.pairs.LINKUSDT = {
    ...strategyConfig.pairs.ZROFDUSD,
    investmentLimit: "200",
    orderQuantity: "2",
    keepQuantity: 0,
    minProfit: 0.1,
  }

  assert.equal(validateConfig(config),
  config)
  assert.equal(strategyConfig.pairs.ZROFDUSD.minProfit,
  0.01)
  assert.equal(strategyConfig.pairs.LINKUSDT.minProfit,
  0.1)
})

test("selects Binance TESTNET from TRADING_MODE even when NODE_ENV says production", () => {
  const runtime = resolveRuntimeConfig({ config: createAppConfig(),
tradingMode: TRADING_ENVIRONMENTS.TESTNET,
environment: "production" })
  assert.equal(runtime.brokerName,
  "binance",
  "Binance must remain the fixed broker for TESTNET.")
  assert.equal(runtime.tradingMode,
  TRADING_ENVIRONMENTS.TESTNET,
  "TRADING_MODE must select TESTNET independently of NODE_ENV.")
  assert.equal(runtime.tradingEnabled,
  true,
  "Trading must be enabled when TESTNET is explicitly selected.")
})

test("selects Binance LIVE from TRADING_MODE even when NODE_ENV says development", () => {
  const runtime = resolveRuntimeConfig({ config: createAppConfig(),
tradingMode: TRADING_ENVIRONMENTS.LIVE,
environment: "development" })
  assert.equal(runtime.brokerName,
  "binance",
  "Binance must remain the fixed broker for LIVE.")
  assert.equal(runtime.tradingMode,
  TRADING_ENVIRONMENTS.LIVE,
  "TRADING_MODE must select LIVE independently of NODE_ENV.")
  assert.equal(runtime.tradingEnabled,
  true,
  "Selecting LIVE must enable real order execution.")
})

test("fails startup when TRADING_MODE is missing", () => {
  assert.throws(
    () => resolveRuntimeConfig({ config: createAppConfig() }),
    (error) => error instanceof ConfigValidationError &&
      error.code === "HARVESTER_APP_CONFIG_VALIDATION_FAILED" &&
      error.path === "TRADING_MODE",
    "Startup must fail rather than silently choose an exchange mode when TRADING_MODE is absent.",
  )
})

test("rejects every TRADING_MODE value except exact testnet and live", () => {
  for (const tradingMode of ["",
  "TESTNET",
  "production",
  " live",
  "live "]) {
    assert.throws(
      () => resolveRuntimeConfig({ config: createAppConfig(),
tradingMode }),
      (error) => error instanceof ConfigValidationError &&
      error.code === "HARVESTER_APP_CONFIG_VALIDATION_FAILED" &&
      error.path === "TRADING_MODE",
      `An invalid exchange mode must fail startup instead of falling back to another environment: ${JSON.stringify(tradingMode)}`,
    )
  }
})

test("rejects legacy runtime profiles in strategy configuration", () => {
  const config = { ...createAppConfig(),
runtime: { profiles: {} } }
  assert.throws(
    () => validateConfig(config),
    /runtime.*must not be present/,
    "The trading JSON must not retain a second exchange-mode selector.",
  )
})


test("exposes structured Harvester app configuration validation diagnostics", () => {
  assert.throws(
    () => validateConfig(null),
    (error) => error instanceof ConfigValidationError &&
      error instanceof SystemCustomError &&
      !(error instanceof TypeError) &&
      error.name === "HarvesterAppConfigValidationError" &&
      error.code === "HARVESTER_APP_CONFIG_VALIDATION_FAILED" &&
      error.context.configPath === "appConfig" &&
      error.message.startsWith("Invalid app config"),
    "Invalid application configuration must expose a Harvester-owned error name, stable code, safe path context, and must not masquerade as a generic TypeError.",
  )
})


test("preserves the typed financial configuration cause when adding the strategy pair path", () => {
  const config = createAppConfig()
  config.strategies.CG_coinGrabber.pairs.ZROFDUSD.fees.makerRate = "not-a-decimal"
  assert.throws(
    () => validateConfig(config),
    (error) => error instanceof ConfigValidationError &&
      error.path === "strategies.CG_coinGrabber.pairs.ZROFDUSD" &&
      error.cause instanceof HarvesterFinancialConfigurationError &&
      error.cause.code === FINANCIAL_CONFIGURATION_ERROR_CODES.INVALID_FEE_RATE &&
      error.cause.context.field === "fees.makerRate",
    "The application-config boundary must retain the typed financial validation cause and its exact field context.",
  )
})

test("uses one named immutable source for supported external-order policy values", () => {
  assert.deepEqual(
    EXTERNAL_ORDERS_POLICIES,
    { IGNORE: "ignore",
BLOCK: "block" },
    "The supported manual/external order policies must have stable serialized values.",
  )
  assert.equal(
    Object.isFrozen(EXTERNAL_ORDERS_POLICIES),
    true,
    "Consumers must not be able to mutate the shared external-order policy identifiers.",
  )
})

test("composes enabled Telegram operator control independently from outbound notifications", () => {
  assert.equal(
    appConfig.operatorControl,
    OPERATOR_CONTROL_CONFIG,
    "The application config must import the focused operator-control module rather than duplicate its settings.",
  )
  assert.equal(
    OPERATOR_CONTROL_CONFIG.telegram.enabled,
    true,
    "Inbound Telegram operator control must be enabled by default so the Telegram Command Center is available.",
  )
  assert.equal(
    appConfig.notifications.telegram.enabled,
    true,
    "Enabling inbound operator control by default must not change independently configured outbound notifications.",
  )
  assert.deepEqual(
    OPERATOR_CONTROL_CONFIG.telegram.allowedUserIds,
    [],
    "The imported config module must expose only its static allowlist; TELEGRAM_USER_ID is resolved at bootstrap.",
  )
})


test("validates explicit multi-account provider instance configuration", () => {
  const config = createAppConfig()
  config.brokers = {
    instances: [
      {
        providerInstanceId: "binanceTestnetPrimary",
        providerType: "binance",
        accountId: "binance-primary",
        environment: "testnet",
        credentials: {
          apiKeyEnv: "BINANCE_API_KEY",
          apiSecretEnv: "BINANCE_API_SECRET_KEY",
        },
      },
      {
        providerInstanceId: "binanceLiveSecondary",
        providerType: "binance",
        accountId: "binance-secondary",
        environment: "live",
        credentials: {
          apiKeyEnv: "BINANCE_SECONDARY_API_KEY",
          apiSecretEnv: "BINANCE_SECONDARY_API_SECRET",
        },
      },
    ],
  }
  assert.equal(validateConfig(config),
  config)
})

test("rejects duplicate provider instance IDs and account scopes", () => {
  const config = createAppConfig()
  const provider = {
    providerInstanceId: "binanceTestnetPrimary",
    providerType: "binance",
    accountId: "binance-primary",
    environment: "testnet",
    credentials: {
      apiKeyEnv: "BINANCE_API_KEY",
      apiSecretEnv: "BINANCE_API_SECRET_KEY",
    },
  }
  config.brokers = {
    instances: [
      provider,
      {
        ...provider,
        accountId: "another-account",
      },
    ],
  }
  assert.throws(() => validateConfig(config),
  (error) =>
    error instanceof ConfigValidationError && error.path === "brokers.instances")

  config.brokers.instances[1] = {
    ...provider,
    providerInstanceId: "binanceTestnetAlias",
  }
  assert.throws(() => validateConfig(config),
  (error) =>
    error instanceof ConfigValidationError && error.path === "brokers.instances")
})

test("rejects provider credentials stored directly in application configuration", () => {
  const config = createAppConfig()
  config.brokers = {
    instances: [{
      providerInstanceId: "binanceTestnetPrimary",
      providerType: "binance",
      accountId: "binance-primary",
      environment: "testnet",
      apiKey: "must-not-be-configured",
      credentials: {
        apiKeyEnv: "BINANCE_API_KEY",
        apiSecretEnv: "BINANCE_API_SECRET_KEY",
      },
    }],
  }
  assert.throws(() => validateConfig(config),
  (error) =>
    error instanceof ConfigValidationError && error.path === "brokers.instances[0].apiKey")
})


test("rejects credential environment variable reuse across provider accounts", () => {
  const config = createAppConfig()
  const primary = {
    providerInstanceId: "binanceTestnetPrimary",
    providerType: "binance",
    accountId: "binance-primary",
    environment: "testnet",
    credentials: {
      apiKeyEnv: "BINANCE_API_KEY",
      apiSecretEnv: "BINANCE_API_SECRET_KEY",
    },
  }
  config.brokers = {
    instances: [
      primary,
      {
        ...primary,
        providerInstanceId: "binanceTestnetSecondary",
        accountId: "binance-secondary",
        credentials: {
          apiKeyEnv: "BINANCE_API_KEY",
          apiSecretEnv: "BINANCE_SECONDARY_API_SECRET",
        },
      },
    ],
  }
  assert.throws(() => validateConfig(config),
  (error) =>
    error instanceof ConfigValidationError && error.path === "brokers.instances[1].credentials")
})


test("validates explicit execution-routing schema and rejects duplicate strategy/market keys", () => {
  const config = createAppConfig()
  config.executionRouting = {
    routes: [{
      strategyId: "CG_coinGrabber",
      symbol: "ZROFDUSD",
      providerInstanceId: "binance-testnet-primary",
    }],
  }
  assert.equal(validateConfig(config),
  config)

  config.executionRouting.routes.push({ ...config.executionRouting.routes[0] })
  assert.throws(
    () => validateConfig(config),
    (error) => error instanceof ConfigValidationError &&
      error.path === "executionRouting.routes" &&
      /unique strategyId\/symbol/.test(error.expected),
  )
})

test("rejects malformed execution routes and non-boolean provider required flags", () => {
  const invalidRoutes = [
    null,
    {},
    { strategyId: "CG_coinGrabber",
  symbol: "ZROFDUSD" },
    { strategyId: "CG_coinGrabber",
  symbol: "ZROFDUSD",
  providerInstanceId: " " },
    { strategyId: "CG_coinGrabber",
  symbol: "ZROFDUSD",
  providerInstanceId: "primary",
  fallbackProviderInstanceId: "secondary" },
  ]
  for (const route of invalidRoutes) {
    const config = createAppConfig()
    config.executionRouting = { routes: [route] }
    assert.throws(() => validateConfig(config),
    ConfigValidationError)
  }

  const config = createAppConfig()
  config.brokers = {
    instances: [{
      providerInstanceId: "binance-testnet-primary",
      providerType: "binance",
      accountId: "account-primary",
      environment: "testnet",
      required: "false",
      credentials: {
        apiKeyEnv: "BINANCE_API_KEY",
        apiSecretEnv: "BINANCE_API_SECRET_KEY",
      },
    }],
  }
  assert.throws(
    () => validateConfig(config),
    (error) => error instanceof ConfigValidationError &&
      error.path === "brokers.instances[0].required" &&
      error.expected === "a boolean",
  )
})

test("validates the pre-launch trading-history API component selection", () => {


  assert.equal(
    appConfig.components.tradingHistoryApi.enabled,
    true,
    "The optional local API must preserve its existing enabled-by-default behavior.",
  )
  const config = createAppConfig()
  config.components = { tradingHistoryApi: { enabled: true } }
  assert.equal(validateConfig(config),
  config,
  "An explicitly enabled local API component must be accepted.")
  config.components.tradingHistoryApi.enabled = false
  assert.equal(validateConfig(config),
  config,
  "An explicitly disabled local API component must be accepted.")
  for (const invalidValue of [null,
  0,
  1,
  "false",
  "true"]) {
    config.components.tradingHistoryApi.enabled = invalidValue
    assert.throws(
      () => validateConfig(config),
      (error) => error instanceof ConfigValidationError &&
        error.path === "components.tradingHistoryApi.enabled" &&
        error.expected === "a boolean",
      `The local API component switch must reject non-boolean values: ${JSON.stringify(invalidValue)}`,
    )
  }
  config.components.tradingHistoryApi.enabled = true
  config.components.extra = { enabled: true }
  assert.throws(
    () => validateConfig(config),
    (error) => error instanceof ConfigValidationError &&
      error.path === "components.extra" &&
      error.expected === "a supported component",
    "Unknown component selections must fail with a path-specific validation error.",
  )
})

test("validates the explicit recovery Operation Store component selection", () => {
  const config = createAppConfig()
  config.components = { recoveryOperationStore: { enabled: false } }
  assert.equal(validateConfig(config),
  config,
  "The process-recovery workflows must accept an explicit disabled setting.")

  config.components.recoveryOperationStore.enabled = "false"
  assert.throws(
    () => validateConfig(config),
    (error) => error instanceof ConfigValidationError &&
      error.path === "components.recoveryOperationStore.enabled" &&
      error.expected === "a boolean",
    "The recovery Operation Store component must reject string booleans.",
  )
})


test("registers and validates the canonical Legacy Position Reducer configuration", async () => {
  const effectiveConfig = await loadConfig()
  const lprConfig = effectiveConfig.strategies[StrategyId.LEGACY_POSITION_REDUCER]

  assert.equal(lprConfig.enabled,
  true,
  "The configured LPR strategy must remain explicitly enabled.")
  assert.deepEqual(
    Object.keys(lprConfig.pairs).sort(),
    ["ADAUSDT",
    "ARBUSDT",
    "LINEAUSDT"],
    "The rename must preserve the existing operator-authorized markets.",
  )
  assert.equal(
    Object.hasOwn(effectiveConfig.strategies,
    "RS_recoverySeller"),
    false,
    "The default configuration must not publish the former strategy identity.",
  )
  assert.equal(
    validateConfig(effectiveConfig),
    effectiveConfig,
    "Canonical LPR configuration must pass the same strict application validation.",
  )
})


test("validates explicit persistence component names independently", () => {
  assert.equal(appConfig.components.recoveryOperationStore.enabled,
  false,
  "The Operational State Store component must remain independently disabled by default.")
  assert.equal(appConfig.components.localTradingHistory.enabled,
  false,
  "SQLite trading history must be paused by default.")
  assert.equal(appConfig.components.ledger.enabled,
  true,
  "MongoDB Ledger must remain independently enabled by default.")

  const config = createAppConfig()
  config.components = {
    recoveryOperationStore: { enabled: false },
    localTradingHistory: { enabled: false },
    ledger: { enabled: true },
  }
  assert.equal(validateConfig(config),
  config,
  "The recovery Operation Store, local trading history, and Ledger components must validate independently.")

  config.components.localTradingHistory.enabled = "false"
  assert.throws(
    () => validateConfig(config),
    (error) => error instanceof ConfigValidationError &&
      error.path === "components.localTradingHistory.enabled" &&
      error.expected === "a boolean",
    "SQLite persistence component selection must reject string booleans.",
  )

  config.components = { recovery: { enabled: false } }
  assert.throws(
    () => validateConfig(config),
    (error) => error instanceof ConfigValidationError &&
      error.path === "components.recovery" &&
      error.expected === "a supported component",
    "The ambiguous legacy recovery component name must not remain accepted.",
  )
})


test("registers Grid disabled by default and validates complete market settings", () => {
  const config = createAppConfig()
  assert.equal(config.strategies[StrategyId.GRID].enabled, false)
  assert.deepEqual(config.strategies[StrategyId.GRID].pairs, {})
  assert.equal(validateConfig(config), config)

  const enabledWithoutMarkets = createAppConfig()
  enabledWithoutMarkets.strategies[StrategyId.GRID].enabled = true
  assert.throws(
    () => validateConfig(enabledWithoutMarkets),
    (error) => error instanceof ConfigValidationError &&
      error.path === `strategies.${StrategyId.GRID}.pairs`,
    "Grid must have at least one explicitly enabled market before activation",
  )

  const configuredMarket = createAppConfig()
  configuredMarket.strategies[StrategyId.GRID] = {
    enabled: true,
    pairs: {
      TESTUSDT: {
        enabled: true,
        broker: BROKER_IDS.BINANCE,
        tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
        minRangePrice: "0.05",
        maxRangePrice: "0.1",
        levels: 10,
        gridQuoteSizingAmount: "100",
        fees: {
          makerRate: "0.001",
          takerRate: "0.001",
        },
        pricePrecision: 2,
        quantityPrecision: 5,
      },
    },
  }
  assert.equal(validateConfig(configuredMarket), configuredMarket)

  configuredMarket.strategies[StrategyId.GRID].pairs.TESTUSDT.sizePrecision = 0.5
  assert.throws(
    () => validateConfig(configuredMarket),
    (error) => error instanceof ConfigValidationError &&
      error.path === `strategies.${StrategyId.GRID}.pairs.TESTUSDT.sizePrecision`,
    "Grid must reject operator-supplied sizePrecision; quantity precision belongs to token specifications.",
  )
})
