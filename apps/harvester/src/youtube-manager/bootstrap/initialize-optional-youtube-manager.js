import { createYoutubeManagerFeature } from "./create-youtube-manager-feature.js"
import { resolveOptionalComponentEnvironmentSwitch } from "../../shared/infrastructure/resolve-optional-component-environment-switch.js"
import { handleYoutubeManagerApiRequest } from "../infrastructure/http/handle-youtube-manager-api-request.js"
import { resolveSafeDashboardOrigins } from "../infrastructure/config/resolve-server-config.js"
import {
  YoutubeManagerInitializationError,
  toYoutubeManagerSafeDiagnostic,
  toYoutubeManagerSafeErrorSummary,
} from "../application/errors/youtube-manager-initialization-error.js"

function createRequestHandler({ feature, availability } = {}) {
  return ({ request, response, server } = {}) => handleYoutubeManagerApiRequest({
    request,
    response,
    requestHandler: feature?.requestHandler,
    availability,
    getServer: () => server,
  })
}

function createUnavailableResult({ availability, dashboardOrigins } = {}) {
  const unavailable = Object.freeze({
    ...availability,
    dashboardOrigins,
  })
  return Object.freeze({
    feature: null,
    enabled: true,
    availability: unavailable,
    requestHandler: createRequestHandler({
      feature: null,
      availability: unavailable,
    }),
  })
}

function createAvailableResult({ feature, dashboardOrigins } = {}) {
  const availability = Object.freeze({
    state: "available",
    error: null,
    dashboardOrigins,
  })
  return Object.freeze({
    feature,
    enabled: true,
    availability,
    requestHandler: createRequestHandler({
      feature,
      availability,
    }),
  })
}

function logInitializationFailure({ logger, error, diagnostic } = {}) {
  try {
    logger?.warn?.({
      message: diagnostic.message,
      component: "youtube-manager",
      operation: "initialize",
      stage: error?.stage ?? error?.context?.stage ?? "unknown",
      errorName: error?.name ?? "Error",
      errorCode: diagnostic.code,
      reason: diagnostic.reason,
      error: toYoutubeManagerSafeErrorSummary({ error }),
    })
  } catch {
    // Optional feature diagnostics must never interrupt Harvester startup.
  }
}

function createInitializationFailureResult({ cause, logger, dashboardOrigins } = {}) {
  const error = cause instanceof YoutubeManagerInitializationError
    || (typeof cause?.code === "string" && cause.code.startsWith("YOUTUBE_MANAGER_"))
    ? cause
    : new YoutubeManagerInitializationError({
      stage: "application",
      cause,
    })
  const diagnostic = toYoutubeManagerSafeDiagnostic({ error })
  logInitializationFailure({
    logger,
    error,
    diagnostic,
  })
  return createUnavailableResult({
    availability: {
      state: "unavailable",
      error: diagnostic,
    },
    dashboardOrigins,
  })
}

/**
 * Initialize YouTube independently of Harvester's trading-history persistence.
 *
 * @param {{ env?: object, logger?: object, createFeature?: Function }} input
 * @returns {Promise<{ feature: object | null, availability: object, requestHandler: Function }>}
 */
export async function initializeOptionalYoutubeManager({
  env = process.env,
  logger,
  createFeature = createYoutubeManagerFeature,
} = {}) {
  const enabled = resolveOptionalComponentEnvironmentSwitch({
    env,
    setting: "HARVESTER_YOUTUBE_MANAGER_ENABLED",
  }) !== false
  const dashboardOrigins = resolveSafeDashboardOrigins({ env })
  if (!enabled) {
    return Object.freeze({
      feature: null,
      enabled: false,
      availability: Object.freeze({
        state: "disabled",
        error: null,
        dashboardOrigins,
      }),
      requestHandler: null,
    })
  }
  try {
    const feature = await createFeature({
      env,
      logger,
    })
    return createAvailableResult({
      feature,
      dashboardOrigins,
    })
  } catch (cause) {
    return createInitializationFailureResult({
      cause,
      logger,
      dashboardOrigins,
    })
  }
}
