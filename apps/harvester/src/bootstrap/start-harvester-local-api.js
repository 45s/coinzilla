import { initializeOptionalYoutubeManager } from "../youtube-manager/bootstrap/initialize-optional-youtube-manager.js"
import { startTradingHistoryApi } from "./trading-history/start-trading-history-api.js"
import { startTradingHistoryApiServer } from "../infrastructure/http/trading-history-api.js"

async function closeFeatureResources({ api, feature } = {}) {
  const errors = []
  for (const resource of [api, feature]) {
    if (typeof resource?.close !== "function") {
      continue
    }
    try {
      await resource.close()
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, "Harvester local API feature shutdown failed")
  }
}

/**
 * Compose optional local API features outside the Trading History bounded context.
 * Trading History owns its API resources; each optional feature owns its own lifecycle.
 */
export async function startHarvesterLocalApi({
  startApi = startTradingHistoryApi,
  startServer = startTradingHistoryApiServer,
  initializeYoutubeManager = initializeOptionalYoutubeManager,
  ...options
} = {}) {
  const youtubeManager = await initializeYoutubeManager({
    env: options.env,
    logger: options.logger,
  })
  let api
  try {
    api = await startApi({
      ...options,
      startServer: (serverOptions) => startServer({
        ...serverOptions,
        youtubeManagerRequestHandler: youtubeManager.feature?.requestHandler,
        youtubeManagerAvailability: youtubeManager.availability,
      }),
    })
  } catch (startupError) {
    try {
      await closeFeatureResources({ feature: youtubeManager.feature })
    } catch (cleanupError) {
      const cleanupErrors = cleanupError instanceof AggregateError
        ? cleanupError.errors
        : [cleanupError]
      throw new AggregateError(
        [startupError, ...cleanupErrors],
        "Harvester local API startup and optional feature cleanup both failed",
        {
          cause: cleanupErrors.length === 1
            ? cleanupErrors[0]
            : cleanupError,
        },
      )
    }
    throw startupError
  }
  return Object.freeze({
    address: api.address,
    close: () => closeFeatureResources({
      api,
      feature: youtubeManager.feature,
    }),
  })
}
