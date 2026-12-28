import { readFile } from "node:fs/promises"
import { resolveProviderInstances } from "./providers/resolve-provider-instances.js"
import { mergeTokenSpecifications, validateTokenSpecifications } from "../infrastructure/config/token-specifications.js"
import { writeTokenSpecificationsAtomically } from "../infrastructure/config/write-token-specifications-atomically.js"

function resolveIncrement({ tradingRules, type, symbol }) {
  const constraint = tradingRules?.constraints?.find((item) => item.type === type)
  if (constraint?.status !== "SUPPORTED" || typeof constraint.value?.amount !== "string") {
    throw new Error(`Broker metadata for ${symbol} is missing supported ${type}`)
  }
  return constraint.value.amount
}

function resolveMetadata({ symbol, data }) {
  const market = data?.market
  if (market?.symbol !== symbol || typeof market?.baseAsset?.code !== "string" || typeof market?.quoteAsset?.code !== "string") {
    throw new Error(`Broker returned incomplete or mismatched market identity for ${symbol}`)
  }
  if (!Array.isArray(data.supportedOrderTypes) || data.supportedOrderTypes.length === 0 ||
      !Array.isArray(data.unvalidatedConstraints)) {
    throw new Error(`Broker metadata for ${symbol} is missing supported order types or constraint diagnostics`)
  }
  return {
    symbol,
    baseAsset: market.baseAsset.code,
    quoteAsset: market.quoteAsset.code,
    tickSize: resolveIncrement({ tradingRules: data.tradingRules, type: "PRICE_INCREMENT", symbol }),
    stepSize: resolveIncrement({ tradingRules: data.tradingRules, type: "QUANTITY_INCREMENT", symbol }),
  }
}

async function readSpecifications({ specificationPath }) {
  const source = await readFile(specificationPath, "utf8")
  return validateTokenSpecifications(JSON.parse(source))
}

async function disconnectAdapters({ adapters, logger }) {
  const failures = []
  for (const adapter of [...adapters].reverse()) {
    try {
      await adapter.disconnect()
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length) {
    logger?.error?.({ message: "Market metadata broker cleanup failed", errors: failures.map((error) => error.message) })
    throw new AggregateError(failures, "Unable to close broker adapters after market metadata synchronization")
  }
}

/**
 * Synchronize only missing configured markets through the configured broker adapters.
 * This is read-only exchange access; no order operation is exposed by this workflow.
 */
export async function synchronizeConfiguredMarketSpecifications({
  appConfig,
  env,
  adapterFactories,
  missingSymbols,
  specificationPath,
  logger,
} = {}) {
  if (!Array.isArray(missingSymbols) || missingSymbols.length === 0) return
  const providers = resolveProviderInstances({ appConfig, env, adapterFactories })
  if (providers.length === 0) throw new Error("Market metadata synchronization requires a configured broker")
  const adapters = []
  let operationError
  try {
    for (const provider of providers) {
      const adapter = provider.brokerAdapterFactory({ logger })
      if (typeof adapter.getSymbolFilters !== "function" || typeof adapter.connect !== "function" || typeof adapter.disconnect !== "function") {
        throw new Error(`Configured broker ${provider.providerInstanceId} does not support read-only market metadata synchronization`)
      }
      adapters.push(adapter)
      await adapter.connect()
    }
    for (const symbol of missingSymbols) {
      const metadataByProvider = []
      for (const adapter of adapters) {
        const result = await adapter.getSymbolFilters({ symbol })
        if (!result?.ok || !result.data) {
          const details = result?.errors?.map((error) => error?.message ?? String(error)).join("; ")
          throw new Error(`Unable to synchronize market metadata for ${symbol}${details ? `: ${details}` : ""}`)
        }
        metadataByProvider.push(resolveMetadata({ symbol, data: result.data }))
      }
      const canonical = metadataByProvider[0]
      if (metadataByProvider.some((metadata) => JSON.stringify(metadata) !== JSON.stringify(canonical))) {
        throw new Error(`Configured brokers returned conflicting market metadata for ${symbol}`)
      }
      const current = await readSpecifications({ specificationPath })
      if (!current[canonical.baseAsset]?.markets?.[symbol]) {
        const updated = mergeTokenSpecifications({ tokenSpecifications: current, metadata: canonical })
        await writeTokenSpecificationsAtomically({ specificationPath, tokenSpecifications: updated })
      }
    }
  } catch (error) {
    operationError = error
    throw error
  } finally {
    try {
      await disconnectAdapters({ adapters, logger })
    } catch (cleanupError) {
      if (operationError) {
        throw new AggregateError([operationError, cleanupError], "Market metadata synchronization failed and broker cleanup was incomplete", { cause: operationError })
      }
      throw cleanupError
    }
  }
}
