import { readFile } from "node:fs/promises"
import { resolveProviderInstances } from "./providers/resolve-provider-instances.js"
import {
  mergeTokenSpecifications,
  validateTokenSpecifications,
} from "../infrastructure/config/token-specifications.js"
import { writeTokenSpecificationsAtomically } from "../infrastructure/config/write-token-specifications-atomically.js"

const REQUIRED_TRADING_RULE_TYPES = Object.freeze([
  "PRICE_INCREMENT",
  "MIN_PRICE",
  "MAX_PRICE",
  "QUANTITY_INCREMENT",
  "MIN_QUANTITY",
  "MAX_QUANTITY",
  "MIN_NOTIONAL",
  "MAX_NOTIONAL",
])
const TRADING_RULE_STATUSES = new Set([
  "SUPPORTED",
  "UNSUPPORTED",
  "DYNAMIC",
  "UNKNOWN",
])

function validateTradingRules({ tradingRules, symbol }) {
  const constraints = tradingRules?.constraints
  if (!Array.isArray(constraints) || constraints.length !== REQUIRED_TRADING_RULE_TYPES.length) {
    throw new Error(`Broker metadata for ${symbol} must contain all eight canonical trading constraints`)
  }

  const byType = new Map()
  for (const constraint of constraints) {
    if (
      !constraint ||
      !REQUIRED_TRADING_RULE_TYPES.includes(constraint.type) ||
      byType.has(constraint.type) ||
      !TRADING_RULE_STATUSES.has(constraint.status)
    ) {
      throw new Error(`Broker metadata for ${symbol} contains an unknown or duplicate trading constraint`)
    }
    if (constraint.status === "SUPPORTED") {
      if (typeof constraint.value?.amount !== "string") {
        throw new Error(`Supported ${constraint.type} for ${symbol} must contain an exact decimal amount`)
      }
    } else if (constraint.value !== undefined) {
      throw new Error(`Unsupported ${constraint.type} for ${symbol} must not contain a value`)
    }
    byType.set(constraint.type, constraint)
  }

  if (REQUIRED_TRADING_RULE_TYPES.some((type) => !byType.has(type))) {
    throw new Error(`Broker metadata for ${symbol} is missing a canonical trading constraint`)
  }
  return tradingRules
}

function resolveIncrement({ tradingRules, type, symbol }) {
  const constraint = tradingRules.constraints.find((item) => item.type === type)
  if (constraint.status !== "SUPPORTED" || typeof constraint.value?.amount !== "string") {
    throw new Error(`Broker metadata for ${symbol} is missing supported ${type}`)
  }
  return constraint.value.amount
}

function normalizeTradingRules({ tradingRules }) {
  return tradingRules.constraints
    .map(({ type, status, value }) => ({
      type,
      status,
      ...(value === undefined ? {} : { value: value.amount }),
    }))
    .sort((left, right) => left.type.localeCompare(right.type))
}

function normalizeUnvalidatedConstraints({ constraints }) {
  return constraints
    .map(({ type, scope, sourceFilterType }) => ({
      type,
      scope,
      sourceFilterType,
    }))
    .sort((left, right) =>
      `${left.type}:${left.scope}:${left.sourceFilterType}`.localeCompare(
        `${right.type}:${right.scope}:${right.sourceFilterType}`,
      ),
    )
}

function resolveMetadata({ symbol, data }) {
  const tradingRules = validateTradingRules({
    tradingRules: data?.tradingRules,
    symbol,
  })
  const market = data?.market
  if (
    market?.symbol !== symbol ||
    typeof market?.baseAsset?.code !== "string" ||
    typeof market?.quoteAsset?.code !== "string"
  ) {
    throw new Error(`Broker returned incomplete or mismatched market identity for ${symbol}`)
  }
  if (
    !Array.isArray(data.supportedOrderTypes) ||
    data.supportedOrderTypes.length === 0 ||
    !Array.isArray(data.unvalidatedConstraints)
  ) {
    throw new Error(`Broker metadata for ${symbol} is missing supported order types or constraint diagnostics`)
  }

  return {
    symbol,
    baseAsset: market.baseAsset.code,
    quoteAsset: market.quoteAsset.code,
    tickSize: resolveIncrement({
      tradingRules,
      type: "PRICE_INCREMENT",
      symbol,
    }),
    stepSize: resolveIncrement({
      tradingRules,
      type: "QUANTITY_INCREMENT",
      symbol,
    }),
    tradingRules: normalizeTradingRules({ tradingRules }),
    supportedOrderTypes: [...data.supportedOrderTypes].sort(),
    unvalidatedConstraints: normalizeUnvalidatedConstraints({
      constraints: data.unvalidatedConstraints,
    }),
  }
}

async function readSpecifications({ specificationPath }) {
  const source = await readFile(specificationPath, "utf8")
  return validateTokenSpecifications(JSON.parse(source))
}

function createAdapters({
    providers,
    logger,
  }) {
  return providers.map((provider) => provider.brokerAdapterFactory({ logger }))
}

function assertAdapterContracts({
      adapters,
      providers,
    }) {
  adapters.forEach((adapter, index) => {
    if (
      typeof adapter?.getSymbolFilters !== "function" ||
      typeof adapter?.connect !== "function" ||
      typeof adapter?.disconnect !== "function"
    ) {
      throw new Error(
        `Configured broker ${providers[index].providerInstanceId} does not support read-only market metadata synchronization`,
      )
    }
  })
}

async function connectAdapters({ adapters }) {
  for (const adapter of adapters) {
    await adapter.connect()
  }
}

async function disconnectAdapters({
      adapters,
      logger,
    }) {
  const failures = []
  for (const adapter of [...adapters].reverse()) {
    try {
      await adapter.disconnect()
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length > 0) {
    try {
      logger?.error?.({
        message: "Market metadata broker cleanup failed",
        errors: failures.map((error) => error.message),
      })
    } catch {
      // Cleanup diagnostics must not hide the native cleanup failures.
    }
    throw new AggregateError(
      failures,
      "Unable to close broker adapters after market metadata synchronization",
    )
  }
}

async function fetchMarketMetadata({
      adapter,
      symbol,
    }) {
  const result = await adapter.getSymbolFilters({ symbol })
  if (!result?.ok || !result.data) {
    const details = result?.errors?.map((error) => error?.message ?? String(error)).join("; ")
    const detailSuffix = details ? `: ${details}` : ""
    throw new Error(`Unable to synchronize market metadata for ${symbol}${detailSuffix}`)
  }
  return resolveMetadata({
    symbol,
    data: result.data,
  })
}

async function fetchCanonicalMarketMetadata({
      adapters,
      symbol,
    }) {
  const metadataByProvider = []
  for (const adapter of adapters) {
    metadataByProvider.push(await fetchMarketMetadata({ adapter, symbol }))
  }
  const [canonical, ...otherMetadata] = metadataByProvider
  if (
    otherMetadata.some((metadata) =>
      JSON.stringify(metadata) !== JSON.stringify(canonical),
    )
  ) {
    throw new Error(`Configured brokers returned conflicting market metadata for ${symbol}`)
  }
  return canonical
}

async function fetchMissingMarketMetadata({ adapters, missingSymbols }) {
  const metadata = []
  for (const symbol of missingSymbols) {
    metadata.push(await fetchCanonicalMarketMetadata({ adapters, symbol }))
  }
  return metadata
}

function mergeMissingMarketMetadata({
      current,
      metadata,
    }) {
  let updated = current
  for (const marketMetadata of metadata) {
    const { baseAsset, symbol } = marketMetadata
    if (!updated[baseAsset]?.markets?.[symbol]) {
      updated = mergeTokenSpecifications({
        tokenSpecifications: updated,
        metadata: marketMetadata,
      })
    }
  }
  return updated
}

/**
 * Synchronize only missing configured markets through configured broker adapters.
 * This workflow performs read-only exchange access and never exposes order operations.
 */
export async function synchronizeConfiguredMarketSpecifications({
  appConfig,
  env,
  adapterFactories,
  missingSymbols,
  specificationPath,
  logger,
} = {}) {
  if (!Array.isArray(missingSymbols) || missingSymbols.length === 0) {
    return
  }

  const providers = resolveProviderInstances({
    appConfig,
    env,
    adapterFactories,
  })
  if (providers.length === 0) {
    throw new Error("Market metadata synchronization requires a configured broker")
  }

  const adapters = createAdapters({ providers, logger })
  let operationError
  try {
    assertAdapterContracts({ adapters, providers })
    await connectAdapters({ adapters })
    const current = await readSpecifications({ specificationPath })
    const metadata = await fetchMissingMarketMetadata({
      adapters,
      missingSymbols,
    })
    const updated = mergeMissingMarketMetadata({ current, metadata })
    if (updated !== current) {
      await writeTokenSpecificationsAtomically({
        specificationPath,
        tokenSpecifications: updated,
      })
    }
  } catch (error) {
    operationError = error
  }

  let cleanupError
  try {
    await disconnectAdapters({ adapters, logger })
  } catch (error) {
    cleanupError = error
  }

  if (operationError && cleanupError) {
    throw new AggregateError(
      [operationError, cleanupError],
      "Market metadata synchronization failed and broker cleanup was incomplete",
    )
  }
  if (operationError) {
    throw operationError
  }
  if (cleanupError) {
    throw cleanupError
  }
}
