const BOOLEAN_VALUES = Object.freeze({
  true: true,
  false: false,
})

const DEFAULT_PROFILES = Object.freeze({
  tradingHistory: Object.freeze({
    provider: "sqlite",
    enabled: false,
    required: false,
  }),
  ledger: Object.freeze({
    provider: "mongodb",
    enabled: true,
    required: false,
  }),
  operationalState: Object.freeze({
    provider: "jsonl",
    enabled: true,
    required: false,
  }),
})

/**
 * Describe invalid persistence provider configuration with a stable safe code.
 */
export class PersistenceConfigurationError extends TypeError {
  constructor(...args) {
    const [message, options = {}] = args
    const { code, profile } = options
    super(message)
    this.name = "PersistenceConfigurationError"
    this.code = code ?? "HARVESTER_PERSISTENCE_CONFIGURATION_INVALID"
    this.profile = profile ?? null
  }
}

function readBoolean({ env, name, fallback, profile }) {
  const value = env[name]
  if (value === undefined || value === "") {
    return fallback
  }
  if (Object.hasOwn(BOOLEAN_VALUES, value)) {
    return BOOLEAN_VALUES[value]
  }
  throw new PersistenceConfigurationError(
    `${name} must be exactly "true" or "false".`,
    { code: "HARVESTER_PERSISTENCE_BOOLEAN_INVALID",
profile },
  )
}

function resolveComponentEnabled({ components, componentName, profile } = {}) {
  if (components === null || typeof components !== "object" || Array.isArray(components)) {
    throw new PersistenceConfigurationError(
      "Persistence components must be an object.",
      {
        code: "HARVESTER_PERSISTENCE_COMPONENTS_INVALID",
        profile,
      },
    )
  }
  const component = components[componentName]
  if (component === undefined) {
    return undefined
  }
  if (component === null || typeof component !== "object" || Array.isArray(component)) {
    throw new PersistenceConfigurationError(
      `components.${componentName} must be an object.`,
      {
        code: "HARVESTER_PERSISTENCE_COMPONENT_INVALID",
        profile,
      },
    )
  }
  if (component.enabled === undefined) {
    return undefined
  }
  if (typeof component.enabled !== "boolean") {
    throw new PersistenceConfigurationError(
      `components.${componentName}.enabled must be a boolean.`,
      {
        code: "HARVESTER_PERSISTENCE_COMPONENT_BOOLEAN_INVALID",
        profile,
      },
    )
  }
  return component.enabled
}

function readProvider({ env, name, fallback, allowed, profile }) {
  const value = env[name] ?? fallback
  if (typeof value !== "string" || !allowed.includes(value)) {
    throw new PersistenceConfigurationError(
      `${name} must be one of: ${allowed.join(", ")}.`,
      { code: "HARVESTER_PERSISTENCE_PROVIDER_UNSUPPORTED",
profile },
    )
  }
  return value
}

function createProfile({ env, profile, providerName, providerFallback, providers, enabledName, enabledFallback, componentDisabled }) {
  const defaults = DEFAULT_PROFILES[profile]
  const environmentEnabled = readBoolean({
    env,
    name: enabledName,
    fallback: enabledFallback ?? defaults.enabled,
    profile,
  })
  const enabled = componentDisabled === true ? false : environmentEnabled
  const provider = readProvider({
    env,
    name: providerName,
    fallback: providerFallback,
    allowed: providers,
    profile,
  })
  if (!enabled && defaults.required) {
    throw new PersistenceConfigurationError(
      `Required persistence profile "${profile}" cannot be disabled.`,
      { code: "HARVESTER_REQUIRED_PERSISTENCE_DISABLED",
profile },
    )
  }
  return Object.freeze({
    provider,
    enabled,
    required: defaults.required,
  })
}

/**
 * Resolve persistence configuration once at the infrastructure boundary.
 * Provider settings never enter domain, strategy, or application configuration.
 *
 * @param {{env?: object, components?: object}} input
 * @returns {Readonly<{tradingHistory: object, ledger: object, operationalState: object}>}
 */
export function resolveHarvesterPersistenceConfig({ env = process.env, components = {} } = {}) {
  if (env === null || typeof env !== "object" || Array.isArray(env)) {
    throw new PersistenceConfigurationError("Persistence environment must be an object.")
  }
  const tradingHistoryComponentEnabled = resolveComponentEnabled({
    components,
    componentName: "tradingHistorySQLite",
    profile: "tradingHistory",
  })
  const ledgerComponentEnabled = resolveComponentEnabled({
    components,
    componentName: "ledgerMongoDB",
    profile: "ledger",
  })
  const tradingHistory = createProfile({
    env,
    profile: "tradingHistory",
    providerName: "HARVESTER_TRADING_HISTORY_PROVIDER",
    providerFallback: "sqlite",
    providers: ["sqlite"],
    enabledName: "HARVESTER_TRADING_HISTORY_PERSISTENCE_ENABLED",
    enabledFallback: tradingHistoryComponentEnabled,
    componentDisabled: tradingHistoryComponentEnabled === false,
  })
  const ledger = createProfile({
    env,
    profile: "ledger",
    providerName: "HARVESTER_LEDGER_PERSISTENCE_PROVIDER",
    providerFallback: "mongodb",
    providers: ["mongodb"],
    enabledName: "HARVESTER_LEDGER_PERSISTENCE_ENABLED",
    enabledFallback: ledgerComponentEnabled,
    componentDisabled: ledgerComponentEnabled === false,
  })
  const operationalState = Object.freeze({
    provider: readProvider({
      env,
      name: "HARVESTER_OPERATIONAL_STATE_PROVIDER",
      fallback: "jsonl",
      allowed: ["jsonl"],
      profile: "operationalState",
    }),
    enabled: true,
    required: false,
  })
  return Object.freeze({
    tradingHistory,
    ledger,
    operationalState,
  })
}
