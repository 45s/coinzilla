import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { validateAppConfig } from "./app-config.js"
import { resolvePairSpecifications, validateTokenSpecifications } from "./token-specifications.js"
import { validateTelegramApplicationConfig } from "./validate-telegram-config.js"

const identityConfigTransform = (config) => config
const DEFAULT_CONFIG_URL = new URL("../../../config/index.js", import.meta.url)
const DEFAULT_TOKEN_SPECIFICATIONS_PATH = fileURLToPath(new URL("../../../token-specification.json", import.meta.url))

function resolveConfigUrl(source) {
  if (source instanceof URL) {
    return new URL(source.href)
  }
  if (typeof source !== "string" || !source.trim()) {
    throw new TypeError("App config source must be a file URL or non-empty filesystem path")
  }
  return pathToFileURL(resolve(source))
}

function resolveConfigTransform(transformConfig) {
  if (transformConfig === undefined) {
    return identityConfigTransform
  }
  if (typeof transformConfig !== "function") {
    throw new TypeError("transformConfig must be a function when supplied")
  }
  return transformConfig
}

function resolveLoadOptions(sourceOrOptions) {
  const options = sourceOrOptions instanceof URL || typeof sourceOrOptions === "string"
    ? { source: sourceOrOptions }
    : sourceOrOptions
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("App config options must be a file URL, path, or options object")
  }
  const tokenSpecificationsPath = options.tokenSpecificationsPath ?? DEFAULT_TOKEN_SPECIFICATIONS_PATH
  if (typeof tokenSpecificationsPath !== "string" || !tokenSpecificationsPath.trim()) {
    throw new TypeError("tokenSpecificationsPath must be a non-empty file path")
  }
  if (typeof options.strategyConfigValidators?.validate !== "function") {
    throw new TypeError("strategyConfigValidators.validate must be supplied by the application composition root")
  }
  return {
    source: options.source ?? DEFAULT_CONFIG_URL,
    env: options.env ?? process.env,
    transformConfig: resolveConfigTransform(options.transformConfig),
    tokenSpecificationsPath,
    strategyConfigValidators: options.strategyConfigValidators,
    shouldResolveMarketSpecification: options.strategyConfigValidators.shouldResolveMarketSpecification ?? (() => true),
    synchronizeMarketSpecifications: options.synchronizeMarketSpecifications,
  }
}

async function importAppConfig({ sourceUrl }) {
  const sourcePath = fileURLToPath(sourceUrl)
  const importUrl = new URL(sourceUrl.href)
  importUrl.searchParams.set("app-config-load", randomUUID())
  try {
    const configModule = await import(importUrl.href)
    if (!Object.hasOwn(configModule, "appConfig")) {
      throw new TypeError(`App config module at "${sourcePath}" must export a named appConfig value`)
    }
    return configModule.appConfig
  } catch (cause) {
    const message = `Unable to load app config module from "${sourcePath}": ${cause.message}`
    if (cause instanceof SyntaxError) {
      throw new SyntaxError(message, { cause })
    }
    if (cause instanceof TypeError && cause.message.startsWith("App config module")) {
      throw cause
    }
    throw new Error(message, { cause })
  }
}

async function readTokenSpecifications(specificationPath) {
  let source
  try {
    source = await readFile(specificationPath, "utf8")
  } catch (cause) {
    throw new Error(`Unable to read Harvester token specifications at ${specificationPath}: ${cause.message}`, { cause })
  }

  try {
    return validateTokenSpecifications(JSON.parse(source))
  } catch (cause) {
    throw new Error(`Harvester token specifications at ${specificationPath} are malformed or not valid JSON`, { cause })
  }
}

function resolveConfiguredStrategies({ strategies, tokenSpecifications, tokenSpecificationsPath, shouldResolveMarketSpecification }) {
  if (!strategies || typeof strategies !== "object" || Array.isArray(strategies)) {
    return strategies
  }
  const resolvedStrategies = { ...strategies }
  for (const [strategyId, strategy] of Object.entries(strategies)) {
    const pairs = strategy?.pairs
    if (!pairs || typeof pairs !== "object" || Array.isArray(pairs) || Object.keys(pairs).length === 0) {
      continue
    }
    const knownSymbols = new Set(Object.values(tokenSpecifications)
      .flatMap((token) => Object.keys(token.markets)))
    const pairsToResolve = Object.fromEntries(Object.entries(pairs).filter(([symbol, pair]) =>
      shouldResolveMarketSpecification({
        strategyId,
        strategyEnabled: strategy.enabled,
        pair,
        symbol,
        knownSymbols,
      })))
    if (Object.keys(pairsToResolve).length === 0) {
      continue
    }
    try {
      resolvedStrategies[strategyId] = {
        ...strategy,
        pairs: {
          ...pairs,
          ...resolvePairSpecifications({
            pairs: pairsToResolve,
            tokenSpecifications,
          }),
        },
      }
    } catch (cause) {
      throw new Error(
        `Unable to resolve configured market precision for ${strategyId} using token specifications at ${resolve(tokenSpecificationsPath)}: ${cause.message}`,
        { cause },
      )
    }
  }
  return resolvedStrategies
}

function hasConfiguredPairMap(strategy) {
  return Boolean(strategy && typeof strategy === "object" && !Array.isArray(strategy) &&
    strategy.pairs && typeof strategy.pairs === "object" && !Array.isArray(strategy.pairs))
}

function findMissingConfiguredMarkets({ strategies, tokenSpecifications, shouldResolveMarketSpecification }) {
  const knownSymbols = new Set()
  for (const token of Object.values(tokenSpecifications)) {
    for (const symbol of Object.keys(token.markets)) {
      knownSymbols.add(symbol)
    }
  }
  const missingSymbols = new Set()
  for (const [strategyId, strategy] of Object.entries(strategies ?? {})) {
    if (!hasConfiguredPairMap(strategy)) {
      continue
    }
    for (const [symbol, pair] of Object.entries(strategy.pairs)) {
      if (!knownSymbols.has(symbol) && shouldResolveMarketSpecification({
        strategyId,
        strategyEnabled: strategy.enabled,
        pair,
        symbol,
        knownSymbols,
      })) {
        missingSymbols.add(symbol)
      }
    }
  }
  return [...missingSymbols].sort()
}

/**
 * Load and validate the named appConfig export, enriching configured strategy pairs
 * from the shared token registry.
 *
 * The default app config is apps/harvester/config/index.js and the default token
 * registry is apps/harvester/token-specification.json. Precision is resolved
 * by exact market symbol. Disabled, unknown future Grid presets may omit market
 * metadata until an operator enables them. Globally disabled strategies are
 * inactive: their retained pair presets do not trigger market metadata resolution.
 * Enabled strategies retain strict market-registry validation. Strategy-owned pair files
 * never duplicate exchange precision.
 *
 * @param {object|string|URL} [sourceOrOptions] - ESM source or loader options.
 * @returns {Promise<object>} Validated effective application configuration.
 * @throws {TypeError|SyntaxError|Error} If either source is missing, malformed, or inconsistent.
 */
export async function loadAppConfig(sourceOrOptions = {}) {
  const options = resolveLoadOptions(sourceOrOptions)
  const sourceUrl = resolveConfigUrl(options.source)
  const importedConfig = await importAppConfig({
    sourceUrl,
  })
  const rawConfig = options.transformConfig(importedConfig, {
    env: options.env,
  })
  let tokenSpecifications = await readTokenSpecifications(resolve(options.tokenSpecificationsPath))
  const missingSymbols = findMissingConfiguredMarkets({
    strategies: rawConfig?.strategies,
    tokenSpecifications,
    shouldResolveMarketSpecification: options.shouldResolveMarketSpecification,
  })
  if (missingSymbols.length > 0) {
    if (typeof options.synchronizeMarketSpecifications !== "function") {
      throw new Error(`Missing token specification metadata for configured markets: ${missingSymbols.join(", ")}`)
    }
    await options.synchronizeMarketSpecifications({
      appConfig: rawConfig,
      missingSymbols,
      specificationPath: resolve(options.tokenSpecificationsPath),
    })
    tokenSpecifications = await readTokenSpecifications(resolve(options.tokenSpecificationsPath))
  }
  const effectiveConfig = {
    ...rawConfig,
    strategies: resolveConfiguredStrategies({
      strategies: rawConfig?.strategies,
      tokenSpecifications,
      tokenSpecificationsPath: options.tokenSpecificationsPath,
      shouldResolveMarketSpecification: options.shouldResolveMarketSpecification,
    }),
  }
  validateTelegramApplicationConfig(effectiveConfig)
  return validateAppConfig({
    config: effectiveConfig,
    strategyConfigValidators: options.strategyConfigValidators,
  })
}
