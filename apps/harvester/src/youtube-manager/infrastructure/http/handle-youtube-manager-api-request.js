import { DEFAULT_DASHBOARD_ORIGINS } from "../config/resolve-server-config.js"
import { corsHeaders, sendJson, sendNoContent } from "./http-response.js"
import { isYoutubeManagerRequest } from "./http-security.js"

const DEFAULT_UNAVAILABLE_DIAGNOSTIC = Object.freeze({
  code: "HARVESTER_YOUTUBE_MANAGER_UNAVAILABLE",
  message: "The optional YouTube integration is unavailable.",
  reason: "The YouTube Manager feature did not complete initialization. Check the Harvester log entry for component=youtube-manager.",
})

/**
 * Route YouTube requests through the existing Harvester listener without
 * making Trading History own YouTube availability or error semantics.
 *
 * @param {{ request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse, requestHandler?: Function, availability?: object, getServer: Function }} input
 * @returns {Promise<boolean>}
 */
function handleUnavailablePreflight({ request, response, headers } = {}) {
  const requestedMethod = request.headers["access-control-request-method"]
  const requestedHeaders = (request.headers["access-control-request-headers"] ?? "")
    .split(",")
    .map((header) => header.trim().toLowerCase())
    .filter(Boolean)
  const validPreflight = Boolean(headers["access-control-allow-origin"])
    && ["GET", "POST", "PATCH", "DELETE"].includes(requestedMethod)
    && requestedHeaders.every((header) => ["content-type", "x-csrf-token"].includes(header))
  if (validPreflight) {
    sendNoContent({
      response,
      headers,
    })
    return
  }
  sendJson({
    request,
    response,
    statusCode: 403,
    headers,
    body: {
      ok: false,
      error: {
        code: "YOUTUBE_MANAGER_PREFLIGHT_REJECTED",
        message: "The browser request is not allowed.",
      },
    },
  })
}

function sendUnavailableDiagnostic({ request, response, headers, availability } = {}) {
  const diagnostic = availability?.error ?? DEFAULT_UNAVAILABLE_DIAGNOSTIC
  sendJson({
    request,
    response,
    statusCode: 503,
    headers,
    body: {
      ok: false,
      error: {
        code: diagnostic.code,
        message: diagnostic.message,
        reason: diagnostic.reason,
      },
    },
  })
}

/**
 * Route YouTube requests through the existing Harvester listener without
 * making Trading History own YouTube availability or error semantics.
 *
 * @param {{ request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse, requestHandler?: Function, availability?: object, getServer: Function }} input
 * @returns {Promise<boolean>}
 */
export async function handleYoutubeManagerApiRequest({
  request,
  response,
  requestHandler,
  availability,
  getServer,
} = {}) {
  if (!isYoutubeManagerRequest(request)) {
    return false
  }
  if (typeof requestHandler === "function") {
    await requestHandler({
      request,
      response,
      server: getServer(),
    })
    return true
  }
  const headers = corsHeaders({
    origin: request.headers.origin,
    allowedOrigins: Array.isArray(availability?.dashboardOrigins)
      ? availability.dashboardOrigins
      : DEFAULT_DASHBOARD_ORIGINS,
  })
  if (request.method === "OPTIONS") {
    handleUnavailablePreflight({
      request,
      response,
      headers,
    })
    return true
  }
  sendUnavailableDiagnostic({
    request,
    response,
    headers,
    availability,
  })
  return true
}
