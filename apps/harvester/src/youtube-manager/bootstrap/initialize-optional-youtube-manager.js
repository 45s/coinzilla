import { createYoutubeManagerFeature } from "./create-youtube-manager-feature.js"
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
    availability,
    requestHandler: createRequestHandler({
      feature,
      availability,
    }),
  })
}

function resolvePairingAvailability({ env } = {}) {
  const pairingCode = env?.YOUTUBE_MANAGER_PAIRING_CODE
  if (pairingCode === undefined || pairingCode === null || pairingCode === "") {
    return {
      state: "unavailable",
      error: {
        code: "YOUTUBE_MANAGER_PAIRING_CODE_NOT_CONFIGURED",
        message: "YouTube Manager pairing is not configured.",
        reason: "Set YOUTUBE_MANAGER_PAIRING_CODE to a deployment-managed secret containing 32–512 characters.",
      },
    }
  }
  if (typeof pairingCode !== "string" || pairingCode.length < 32 || pairingCode.length > 512) {
    return {
      state: "unavailable",
      error: {
        code: "YOUTUBE_MANAGER_PAIRING_CODE_INVALID",
        message: "YouTube Manager pairing configuration is invalid.",
        reason: "YOUTUBE_MANAGER_PAIRING_CODE must contain 32–512 characters.",
      },
    }
  }
  return null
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
  const dashboardOrigins = resolveSafeDashboardOrigins({ env })
  const pairingAvailability = resolvePairingAvailability({ env })
  if (pairingAvailability) {
    return createUnavailableResult({
      availability: pairingAvailability,
      dashboardOrigins,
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
