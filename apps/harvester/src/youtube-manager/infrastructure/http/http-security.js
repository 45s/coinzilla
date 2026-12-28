import { createHash, timingSafeEqual } from "node:crypto"
import {
  toYoutubeManagerSafeDiagnostic,
  toYoutubeManagerSafeErrorSummary,
} from "../../application/errors/youtube-manager-initialization-error.js"
import { corsHeaders, sendError } from "./http-response.js"
import { logYoutubeManagerRouteFailure, resolveYoutubeManagerSafeFailureReason } from "./log-youtube-manager-route-failure.js"

export const SESSION_COOKIE = "youtube_manager_session"
export const CSRF_COOKIE = "youtube_manager_csrf"
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"])

function readCookie({ request, name }) {
  const cookieHeader = request.headers.cookie
  if (typeof cookieHeader !== "string") {return null}
  for (const entry of cookieHeader.split(";")) {
    const separator = entry.indexOf("=")
    if (separator < 0 || entry.slice(0, separator).trim() !== name) {continue}
    try {
      return decodeURIComponent(entry.slice(separator + 1).trim())
    } catch {
      return null
    }
  }
  return null
}

function hash(value) {
  return createHash("sha256").update(value, "utf8").digest()
}

function constantTimeStringsMatch({ left, right }) {
  if (typeof left !== "string" || typeof right !== "string") {return false}
  const leftBytes = Buffer.from(left, "utf8")
  const rightBytes = Buffer.from(right, "utf8")
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes)
}

function constantTimeHashMatches({ value, expectedHash }) {
  if (typeof value !== "string" || typeof expectedHash !== "string") {return false}
  const actual = hash(value)
  const expected = Buffer.from(expectedHash, "base64url")
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export async function resolveAuthenticatedSession({ request, response, resolveSession, allowedOrigins }) {
  const {origin} = request.headers
  if (origin !== undefined && !allowedOrigins.includes(origin)) {
    sendError({
      request,
      response,
      statusCode: 403,
      code: "ORIGIN_REJECTED",
      message: "The request origin is not allowed.",
    })
    return null
  }
  let session
  try {
    session = await resolveSession(request)
  } catch (error) {
    logYoutubeManagerRouteFailure({
      request,
      error,
      operation: "resolve-session",
    })
    sendError({
      request,
      response,
      statusCode: 503,
      code: "SESSION_UNAVAILABLE",
      message: "Authentication is temporarily unavailable.",
      reason: resolveYoutubeManagerSafeFailureReason(error),
      headers: corsHeaders({ origin,
allowedOrigins }),
    })
    return null
  }
  if (!session || typeof session.ownerId !== "string" || session.ownerId.trim() === "") {
    sendError({
      request,
      response,
      statusCode: 401,
      code: "UNAUTHENTICATED",
      message: "Authentication is required.",
      headers: corsHeaders({ origin,
allowedOrigins }),
    })
    return null
  }
  return session
}

function isAllowedOrigin({ origin, allowedOrigins }) {
  if (typeof origin !== "string" || !allowedOrigins.includes(origin)) {return false}
  try {
    const url = new URL(origin)
    return origin === url.origin
      && url.protocol === "http:"
      && LOOPBACK_HOSTS.has(url.hostname)
      && url.username === ""
      && url.password === ""
      && url.pathname === "/"
      && url.search === ""
      && url.hash === ""
  } catch {
    return false
  }
}

export function hasValidLocalHost({ request, server }) {
  const {host} = request.headers
  if (typeof host !== "string") {return false}
  try {
    const hostUrl = new URL(`http://${host}`)
    const address = server.address()
    return address !== null
      && typeof address === "object"
      && LOOPBACK_HOSTS.has(hostUrl.hostname)
      && Number(hostUrl.port) === address.port
      && hostUrl.username === ""
      && hostUrl.password === ""
      && hostUrl.pathname === "/"
  } catch {
    return false
  }
}

export function hasValidLocalRequestContext({ request, server, allowedOrigins }) {
  const {origin} = request.headers
  const fetchSite = request.headers["sec-fetch-site"]
  if (!isAllowedOrigin({ origin,
allowedOrigins })) {return false}
  if (fetchSite !== "same-site" && fetchSite !== "same-origin") {return false}
  if (!hasValidLocalHost({ request,
server })) {return false}
  try {
    return new URL(origin).hostname === new URL(`http://${request.headers.host}`).hostname
  } catch {
    return false
  }
}

export function hasValidCsrfToken({ request, session }) {
  const csrfCookie = readCookie({ request,
name: CSRF_COOKIE })
  const csrfHeader = request.headers["x-csrf-token"]
  return request.headers.origin !== undefined
    && typeof csrfHeader === "string"
    && constantTimeStringsMatch({ left: csrfCookie,
right: csrfHeader })
    && constantTimeHashMatches({ value: csrfHeader,
expectedHash: session.csrfHash })
}

export async function requireMutationSession({ request, response, server, resolveSession, allowedOrigins }) {
  if (!hasValidLocalRequestContext({ request,
server,
allowedOrigins })) {
    sendError({
      request,
      response,
      statusCode: 403,
      code: "ORIGIN_REJECTED",
      message: "The request origin is not allowed.",
    })
    return null
  }
  const session = await resolveAuthenticatedSession({ request,
response,
resolveSession,
allowedOrigins })
  if (!session) {return null}
  if (!hasValidCsrfToken({ request,
session })) {
    sendError({
      request,
      response,
      statusCode: 403,
      code: "CSRF_REJECTED",
      message: "The request could not be verified.",
      headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
    })
    return null
  }
  return session
}

export function validateServerOptions({ isReady, resolveSession, allowedDashboardOrigins }) {
  if (typeof isReady !== "function") {throw new TypeError("isReady must be a function.")}
  if (typeof resolveSession !== "function") {throw new TypeError("resolveSession must be a function.")}
  const validOrigins = Array.isArray(allowedDashboardOrigins)
    && allowedDashboardOrigins.length > 0
    && allowedDashboardOrigins.every((origin) => isAllowedOrigin({
      origin,
      allowedOrigins: allowedDashboardOrigins,
    }))
  if (!validOrigins) {
    throw new TypeError("allowedDashboardOrigins must contain only exact HTTP loopback origins.")
  }
  return Object.freeze([...new Set(allowedDashboardOrigins)])
}

export function isYoutubeManagerRequest(request) {
  try {
    const { pathname } = new URL(request.url ?? "/", "http://localhost")
    return pathname.startsWith("/api/v1/youtube-manager/")
  } catch {
    return false
  }
}

export function handleRequestFailure({ request, response, error, logger, allowedOrigins } = {}) {
  const diagnostic = toYoutubeManagerSafeDiagnostic({
    error,
    fallbackCode: "YOUTUBE_MANAGER_REQUEST_FAILED",
    fallbackMessage: "The YouTube Manager request could not be completed.",
  })
  try {
    logger?.error?.({
      message: diagnostic.message,
      component: "youtube-manager",
      operation: "http-request",
      errorCode: diagnostic.code,
      reason: diagnostic.reason,
      error: toYoutubeManagerSafeErrorSummary({ error }),
    })
  } catch {
    // Diagnostic logging must never mask the original request failure.
  }
  if (!response.headersSent) {
    sendError({
      request,
      response,
      statusCode: 500,
      code: diagnostic.code,
      message: diagnostic.message,
      reason: diagnostic.reason,
      headers: corsHeaders({
        origin: request?.headers?.origin,
        allowedOrigins: allowedOrigins ?? [],
      }),
    })
    return
  }
  response.destroy()
}
