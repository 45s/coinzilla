import { defaultLogger } from "@coinzilla/utils"
import {
  toYoutubeManagerSafeDiagnostic,
  toYoutubeManagerSafeErrorSummary,
} from "../../application/errors/youtube-manager-initialization-error.js"

function resolveRoute(request) {
  try {
    return new URL(request?.url ?? "/", "http://127.0.0.1").pathname
  } catch {
    return "unknown"
  }
}

/**
 * Retain caught route failures in structured logs without returning raw
 * storage/provider exception messages to the browser.
 *
 * @param {{ request?: object, error: unknown, operation: string, logger?: object }} input
 */
function resolveSafeErrorCode(value) {
  return typeof value === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(value)
    ? value
    : undefined
}

export function logYoutubeManagerRouteFailure({
  request,
  error,
  operation,
  logger = defaultLogger,
} = {}) {
  const diagnostic = toYoutubeManagerSafeDiagnostic({
    error,
    fallbackCode: "YOUTUBE_MANAGER_REQUEST_FAILED",
    fallbackMessage: "The YouTube Manager request could not be completed.",
  })
  try {
    logger?.error?.({
      message: `YouTube Manager ${operation} failed. REASON: ${diagnostic.reason}`,
      component: "youtube-manager",
      operation,
      method: request?.method ?? "unknown",
      route: resolveRoute(request),
      errorName: error?.name ?? "Error",
      errorCode: resolveSafeErrorCode(error?.code) ?? "YOUTUBE_MANAGER_REQUEST_FAILED",
      causeCode: resolveSafeErrorCode(error?.cause?.code),
      reason: diagnostic.reason,
      error: toYoutubeManagerSafeErrorSummary({ error }),
    })
  } catch {
    // Logging must not change the already-failed route outcome.
  }
}

export function resolveYoutubeManagerSafeFailureReason(error) {
  if (typeof error?.code === "string" &&
      error.code.startsWith("YOUTUBE_MANAGER_") &&
      typeof error.reason === "string") {
    return toYoutubeManagerSafeDiagnostic({
      error,
      fallbackCode: "YOUTUBE_MANAGER_REQUEST_FAILED",
      fallbackMessage: "The YouTube Manager request could not be completed.",
    }).reason
  }
  return "The underlying operation failed. See the Harvester log entry for component=youtube-manager to inspect the cause."
}
