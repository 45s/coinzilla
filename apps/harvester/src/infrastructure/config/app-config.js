import { TRADING_ENVIRONMENTS } from "../../domain/trading-environment.js"
import { ConfigValidationError } from "../../domain/configuration/config-validation-error.js"
import { fail, isRecord, requireBoolean, requireNumber, requirePrecision, requireRecord } from "../../domain/configuration/config-validation.js"

export { ConfigValidationError }


function validateComponentConfig(config) {
  if (config.components === undefined) {
    return
  }
  const path = "components"
  requireRecord({
    value: config.components,
    path,
  })
  for (const [componentName, componentConfig] of Object.entries(config.components)) {
    if (!["tradingHistoryApi", "recoveryOperationStore", "localTradingHistory", "ledger"].includes(componentName)) {
      fail({
        path: `${path}.${componentName}`,
        expectation: "a supported component",
      })
    }
    const componentPath = `${path}.${componentName}`
    requireRecord({
      value: componentConfig,
      path: componentPath,
    })
    for (const key of Object.keys(componentConfig)) {
      if (key !== "enabled") {
        fail({
          path: `${componentPath}.${key}`,
          expectation: "only the enabled component-selection field",
        })
      }
    }
    requireBoolean({
      value: componentConfig.enabled,
      path: `${componentPath}.enabled`,
    })
  }
}

const PROVIDER_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const PROVIDER_TYPE_PATTERN = /^[a-z0-9-]+$/i
const CREDENTIAL_ENVIRONMENT_PATTERN = /^[A-Z][A-Z0-9_]*$/

function validateProviderIdentityFields({ provider,
  path }) {
  const supportedKeys = new Set([
    "providerInstanceId",
    "providerType",
    "accountId",
    "environment",
    "credentials",
    "required",
  ])
  for (const key of Object.keys(provider)) {
    if (!supportedKeys.has(key)) {
      fail({
        path: `${path}.${key}`,
        expectation: "a supported provider-instance configuration field",
      })
    }
  }
  for (const field of ["providerInstanceId", "accountId"]) {
    if (typeof provider[field] !== "string" || !PROVIDER_IDENTIFIER_PATTERN.test(provider[field])) {
      fail({
        path: `${path}.${field}`,
        expectation: "a stable non-secret identifier",
      })
    }
  }
  if (typeof provider.providerType !== "string" || !PROVIDER_TYPE_PATTERN.test(provider.providerType)) {
    fail({
      path: `${path}.providerType`,
      expectation: "a simple provider identifier such as binance",
    })
  }
  if (provider.environment !== TRADING_ENVIRONMENTS.TESTNET && provider.environment !== TRADING_ENVIRONMENTS.LIVE) {
    fail({
      path: `${path}.environment`,
      expectation: "testnet or live",
    })
  }
  if (provider.required !== undefined) {
    requireBoolean({
      value: provider.required,
      path: `${path}.required`,
    })
  }
}

function validateProviderIdentityUniqueness({ provider,
  instanceIds,
  accountScopes }) {
  if (instanceIds.has(provider.providerInstanceId)) {
    fail({
      path: "brokers.instances",
      expectation: "unique providerInstanceId values",
    })
  }
  instanceIds.add(provider.providerInstanceId)
  const accountScope = JSON.stringify([
    provider.providerType,
    provider.accountId,
    provider.environment,
  ])
  if (accountScopes.has(accountScope)) {
    fail({
      path: "brokers.instances",
      expectation: "unique providerType/accountId/environment identities",
    })
  }
  accountScopes.add(accountScope)
}

function validateProviderCredentials({
  credentials,
  path,
  credentialNames,
}) {
  const credentialsPath = `${path}.credentials`
  requireRecord({
    value: credentials,
    path: credentialsPath,
  })
  for (const key of Object.keys(credentials)) {
    if (key !== "apiKeyEnv" && key !== "apiSecretEnv") {
      fail({
        path: `${credentialsPath}.${key}`,
        expectation: "apiKeyEnv or apiSecretEnv; secret values must stay in the process environment",
      })
    }
  }
  for (const field of ["apiKeyEnv", "apiSecretEnv"]) {
    const value = credentials[field]
    if (typeof value !== "string" || !CREDENTIAL_ENVIRONMENT_PATTERN.test(value)) {
      fail({
        path: `${credentialsPath}.${field}`,
        expectation: "an uppercase environment-variable name",
      })
    }
  }
  if (credentials.apiKeyEnv === credentials.apiSecretEnv) {
    fail({
      path: credentialsPath,
      expectation: "different API key and API secret environment-variable names",
    })
  }
  for (const name of [credentials.apiKeyEnv, credentials.apiSecretEnv]) {
    if (credentialNames.has(name)) {
      fail({
        path: credentialsPath,
        expectation: "credential environment-variable names unique to each provider account",
      })
    }
    credentialNames.add(name)
  }
}

function validateProviderInstanceConfig({
  provider,
  index,
  instanceIds,
  accountScopes,
  credentialNames,
}) {
  const path = `brokers.instances[${index}]`
  requireRecord({
    value: provider,
    path,
  })
  validateProviderIdentityFields({
    provider,
    path,
  })
  validateProviderIdentityUniqueness({
    provider,
    instanceIds,
    accountScopes,
  })
  validateProviderCredentials({
    credentials: provider.credentials,
    path,
    credentialNames,
  })
}




function validateBrokerProviderInstances(config) {
  if (config.brokers === undefined) {
    return
  }
  requireRecord({
    value: config.brokers,
    path: "brokers",
  })
  for (const key of Object.keys(config.brokers)) {
    if (key !== "instances") {
      fail({
        path: `brokers.${key}`,
        expectation: "the supported instances configuration field",
      })
    }
  }
  if (!Array.isArray(config.brokers.instances) || config.brokers.instances.length === 0) {
    fail({
      path: "brokers.instances",
      expectation: "a non-empty array of provider instances",
    })
  }
  const instanceIds = new Set()
  const accountScopes = new Set()
  const credentialNames = new Set()
  for (const [index, provider] of config.brokers.instances.entries()) {
    validateProviderInstanceConfig({
      provider,
      index,
      instanceIds,
      accountScopes,
      credentialNames,
    })
  }
}

/** Keep GC-aggressive explicitly disabled until its independent runtime is accepted. */
/** Validate Harvester's application-wide configuration, including strategy and notification settings. */
function validateExecutionRouting(config) {
  if (config.executionRouting === undefined) {
    return
  }
  const path = "executionRouting"
  requireRecord({ value: config.executionRouting,
  path })
  for (const key of Object.keys(config.executionRouting)) {
    if (key !== "routes") {
      fail({ path: `${path}.${key}`,
  expectation: "a supported execution-routing configuration field" })
    }
  }
  const { routes } = config.executionRouting
  if (!Array.isArray(routes) || routes.length === 0) {
    fail({ path: `${path}.routes`,
  expectation: "a non-empty array of explicit strategy/market execution routes" })
  }
  const seen = new Set()
  for (const [index, route] of routes.entries()) {
    const routePath = `${path}.routes[${index}]`
    requireRecord({ value: route,
  path: routePath })
    for (const key of Object.keys(route)) {
      if (!["strategyId", "symbol", "providerInstanceId"].includes(key)) {
        fail({ path: `${routePath}.${key}`,
  expectation: "only strategyId, symbol, and providerInstanceId" })
      }
    }
    for (const field of ["strategyId", "symbol", "providerInstanceId"]) {
      if (typeof route[field] !== "string" || !route[field].trim() || route[field] !== route[field].trim()) {
        fail({ path: `${routePath}.${field}`,
  expectation: "a non-empty trimmed string" })
      }
    }
    const key = JSON.stringify([route.strategyId, route.symbol])
    if (seen.has(key)) {
      fail({ path: `${path}.routes`,
  expectation: "unique strategyId/symbol execution routes" })
    }
    seen.add(key)
  }
}

export function validateAppConfig(config, { strategyConfigValidators } = {}) {
  requireRecord({ value: config,
path: "root" })

  validateComponentConfig(config)
  validateBrokerProviderInstances(config)
  validateExecutionRouting(config)
  requireRecord({ value: config.strategies,
path: "strategies" })
  if (typeof strategyConfigValidators?.validate !== "function") {
    throw new TypeError("App config validation requires the composed strategy configuration validator registry")
  }
  strategyConfigValidators.validate({ config })
  if (config.runtime !== undefined) {fail({ path: "runtime",
expectation: "must not be present; exchange mode is selected by TRADING_MODE" })}
  return config
}

/**
 * Select pairs for the mandatory Binance trading mode and remove the config-only selector.
 *
 * @param {{pairs: object, tradingMode: "testnet"|"live"}} options - Source pair map and resolved exchange mode.
 * @returns {object} Matching runtime pair map without tradingEnvironment.
 * @throws {ConfigValidationError} If any pair has a missing or unsupported selector.
 */
/** Resolve the fixed Binance broker and mandatory exchange mode from the process environment. */
export function resolveRuntimeConfig({ tradingMode,
  environment } = {}) {
  if (tradingMode !== TRADING_ENVIRONMENTS.TESTNET && tradingMode !== TRADING_ENVIRONMENTS.LIVE) {throw new Error('TRADING_MODE must be set to "testnet" or "live"')}
  return Object.freeze({ environment: environment ?? "unspecified",
brokerName: "binance",
tradingMode,
tradingEnabled: true })
}
