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
      errorCode: typeof error?.code === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(error.code)
        ? error.code
        : "YOUTUBE_MANAGER_REQUEST_FAILED",
      causeCode: typeof error?.cause?.code === "string"
        && /^[A-Za-z0-9_.-]{1,80}$/.test(error.cause.code)
        ? error.cause.code
        : undefined,
      reason: diagnostic.reason,
      error: toYoutubeManagerSafeErrorSummary({ error }),
    })
  } catch {
    // Logging must not change the already-failed route outcome.
  }
}

export function resolveYoutubeManagerSafeFailureReason(error) {
  return toYoutubeManagerSafeDiagnostic({
    error,
    fallbackCode: "YOUTUBE_MANAGER_REQUEST_FAILED",
    fallbackMessage: "The YouTube Manager request could not be completed.",
  }).reason
}
