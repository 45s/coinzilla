import { createHash, timingSafeEqual } from "node:crypto"
import { createServer } from "node:http"

const HEALTH_PATHS = new Set(["/health/live", "/health/ready"])
const SESSION_PATH = "/api/v1/session"
const PAIRING_PATH = "/api/v1/pairing"
const SESSION_COOKIE = "youtube_manager_session"
const CSRF_COOKIE = "youtube_manager_csrf"
const HEALTH_ALLOWED_METHODS = "GET, HEAD"
const MAX_PAIRING_BODY_BYTES = 4_096
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"])
const DEFAULT_DASHBOARD_ORIGINS = Object.freeze([
  "http://127.0.0.1:4200",
  "http://localhost:4200",
])

function applyResponseHeaders(response) {
  response.setHeader("content-type", "application/json; charset=utf-8")
  response.setHeader("cache-control", "no-store")
  response.setHeader("x-content-type-options", "nosniff")
  response.setHeader("referrer-policy", "no-referrer")
}

function sendJson({ request, response, statusCode, body, headers = {} }) {
  applyResponseHeaders(response)
  for (const [name, value] of Object.entries(headers)) response.setHeader(name, value)
  response.writeHead(statusCode)
  response.end(request.method === "HEAD" ? undefined : JSON.stringify(body))
}

function sendError({ request, response, statusCode, code, message, headers }) {
  sendJson({ request, response, statusCode, headers, body: { error: { code, message } } })
}

function corsHeaders(origin, allowedOrigins) {
  if (!allowedOrigins.includes(origin)) return {}
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
    "access-control-allow-headers": "content-type, x-csrf-token",
    "access-control-max-age": "600",
    vary: "Origin",
  }
}

function isReadinessAvailable(isReady) {
  try {
    return isReady() === true
  } catch {
    return false
  }
}

function handleHealthRequest({ request, response, pathname, isReady }) {
  const ready = pathname !== "/health/ready" || isReadinessAvailable(isReady)
  sendJson({
    request,
    response,
    statusCode: ready ? 200 : 503,
    body: { status: ready ? "ok" : "unavailable" },
  })
}

function readCookie(request, name) {
  const cookieHeader = request.headers.cookie
  if (typeof cookieHeader !== "string") return null
  for (const entry of cookieHeader.split(";")) {
    const separator = entry.indexOf("=")
    if (separator < 0 || entry.slice(0, separator).trim() !== name) continue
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

function constantTimeHashMatches(value, expectedHash) {
  if (typeof value !== "string" || typeof expectedHash !== "string") return false
  const actual = hash(value)
  const expected = Buffer.from(expectedHash, "base64url")
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

function parseSessionCookie(request) {
  return readCookie(request, SESSION_COOKIE)
}

async function resolveAuthenticatedSession({ request, response, resolveSession, allowedOrigins }) {
  const origin = request.headers.origin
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
  } catch {
    sendError({
      request,
      response,
      statusCode: 503,
      code: "SESSION_UNAVAILABLE",
      message: "Authentication is temporarily unavailable.",
      headers: corsHeaders(origin, allowedOrigins),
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
      headers: corsHeaders(origin, allowedOrigins),
    })
    return null
  }
  return session
}

async function handleSessionRequest({ request, response, resolveSession, allowedOrigins }) {
  const session = await resolveAuthenticatedSession({ request, response, resolveSession, allowedOrigins })
  if (!session) return
  sendJson({
    request,
    response,
    statusCode: 200,
    headers: corsHeaders(request.headers.origin, allowedOrigins),
    body: { authenticated: true },
  })
}

function isAllowedOrigin(origin, allowedOrigins) {
  if (typeof origin !== "string" || !allowedOrigins.includes(origin)) return false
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

function hasValidLocalRequestContext({ request, server, allowedOrigins }) {
  const origin = request.headers.origin
  const host = request.headers.host
  const fetchSite = request.headers["sec-fetch-site"]
  if (!isAllowedOrigin(origin, allowedOrigins)) return false
  if (fetchSite !== "same-site" && fetchSite !== "same-origin") return false
  if (typeof host !== "string") return false
  try {
    const originUrl = new URL(origin)
    const hostUrl = new URL(`http://${host}`)
    const address = server.address()
    return address !== null
      && typeof address === "object"
      && LOOPBACK_HOSTS.has(hostUrl.hostname)
      && hostUrl.hostname === originUrl.hostname
      && Number(hostUrl.port) === address.port
      && hostUrl.username === ""
      && hostUrl.password === ""
      && hostUrl.pathname === "/"
  } catch {
    return false
  }
}

function sendPreflight({ request, response, server, allowedOrigins }) {
  const origin = request.headers.origin
  const requestedMethod = request.headers["access-control-request-method"]
  const requestedHeaders = (request.headers["access-control-request-headers"] ?? "")
    .split(",")
    .map((header) => header.trim().toLowerCase())
    .filter(Boolean)
  if (
    !hasValidLocalRequestContext({ request, server, allowedOrigins })
    || !["GET", "POST", "DELETE"].includes(requestedMethod)
    || requestedHeaders.some((header) => !["content-type", "x-csrf-token"].includes(header))
  ) {
    sendError({
      request,
      response,
      statusCode: 403,
      code: "PREFLIGHT_REJECTED",
      message: "The browser request is not allowed.",
    })
    return
  }
  applyResponseHeaders(response)
  response.writeHead(204, corsHeaders(origin, allowedOrigins))
  response.end()
}

async function readJsonBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_PAIRING_BODY_BYTES) {
      const error = new Error("Request body is too large.")
      error.code = "BODY_TOO_LARGE"
      throw error
    }
    chunks.push(chunk)
  }
  if (size === 0) {
    const error = new Error("A JSON request body is required.")
    error.code = "INVALID_BODY"
    throw error
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error()
    return body
  } catch {
    const error = new Error("A valid JSON object is required.")
    error.code = "INVALID_BODY"
    throw error
  }
}

async function handlePairingRequest({ request, response, server, pairSession, allowedOrigins }) {
  if (!hasValidLocalRequestContext({ request, server, allowedOrigins })) {
    sendError({
      request,
      response,
      statusCode: 403,
      code: "ORIGIN_REJECTED",
      message: "The request origin is not allowed.",
    })
    return
  }
  if (request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    sendError({
      request,
      response,
      statusCode: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "A JSON request body is required.",
    })
    return
  }
  let body
  try {
    body = await readJsonBody(request)
  } catch (error) {
    sendError({
      request,
      response,
      statusCode: error.code === "BODY_TOO_LARGE" ? 413 : 400,
      code: error.code === "BODY_TOO_LARGE" ? "BODY_TOO_LARGE" : "INVALID_REQUEST",
      message: error.code === "BODY_TOO_LARGE" ? "The request body is too large." : "The pairing request is invalid.",
    })
    return
  }
  if (
    Object.keys(body).length !== 1
    || typeof body.pairingCode !== "string"
    || body.pairingCode.length < 32
    || body.pairingCode.length > 512
  ) {
    sendError({
      request,
      response,
      statusCode: 400,
      code: "INVALID_PAIRING_CODE",
      message: "A valid pairing code is required.",
      headers: corsHeaders(request.headers.origin, allowedOrigins),
    })
    return
  }
  if (typeof pairSession !== "function") {
    sendError({
      request,
      response,
      statusCode: 503,
      code: "PAIRING_UNAVAILABLE",
      message: "Pairing is not configured.",
      headers: corsHeaders(request.headers.origin, allowedOrigins),
    })
    return
  }
  let issuedSession
  try {
    issuedSession = await pairSession({
      pairingCode: body.pairingCode,
      origin: request.headers.origin,
      host: request.headers.host,
      fetchSite: request.headers["sec-fetch-site"],
    })
  } catch {
    sendError({
      request,
      response,
      statusCode: 503,
      code: "PAIRING_UNAVAILABLE",
      message: "Pairing is temporarily unavailable.",
      headers: corsHeaders(request.headers.origin, allowedOrigins),
    })
    return
  }
  if (issuedSession === null) {
    sendError({
      request,
      response,
      statusCode: 401,
      code: "PAIRING_CODE_INVALID_OR_USED",
      message: "The pairing code is invalid or has already been used.",
      headers: corsHeaders(request.headers.origin, allowedOrigins),
    })
    return
  }
  if (
    !issuedSession
    || typeof issuedSession.sessionId !== "string"
    || !/^[A-Za-z0-9._~-]{32,256}$/.test(issuedSession.sessionId)
    || typeof issuedSession.csrfToken !== "string"
    || !/^[A-Za-z0-9._~-]{32,256}$/.test(issuedSession.csrfToken)
    || !Number.isSafeInteger(issuedSession.maxAgeSeconds)
    || issuedSession.maxAgeSeconds < 1
    || issuedSession.maxAgeSeconds > 86_400
  ) {
    sendError({
      request,
      response,
      statusCode: 503,
      code: "PAIRING_UNAVAILABLE",
      message: "Pairing is temporarily unavailable.",
      headers: corsHeaders(request.headers.origin, allowedOrigins),
    })
    return
  }
  sendJson({
    request,
    response,
    statusCode: 200,
    headers: {
      ...corsHeaders(request.headers.origin, allowedOrigins),
      "set-cookie": [
        `${SESSION_COOKIE}=${issuedSession.sessionId}; Path=/api/v1; HttpOnly; Secure; SameSite=Strict; Max-Age=${issuedSession.maxAgeSeconds}`,
        `${CSRF_COOKIE}=${issuedSession.csrfToken}; Path=/api/v1; Secure; SameSite=Strict; Max-Age=${issuedSession.maxAgeSeconds}`,
      ],
    },
    body: { authenticated: true, csrfToken: issuedSession.csrfToken },
  })
}

async function handleLogoutRequest({ request, response, resolveSession, revokeSession, allowedOrigins }) {
  const session = await resolveAuthenticatedSession({ request, response, resolveSession, allowedOrigins })
  if (!session) return
  const csrfCookie = readCookie(request, CSRF_COOKIE)
  const csrfHeader = request.headers["x-csrf-token"]
  if (
    request.headers.origin === undefined
    || !allowedOrigins.includes(request.headers.origin)
    || (request.headers["sec-fetch-site"] !== "same-site" && request.headers["sec-fetch-site"] !== "same-origin")
    || typeof csrfHeader !== "string"
    || csrfCookie !== csrfHeader
    || !constantTimeHashMatches(csrfHeader, session.csrfHash)
  ) {
    sendError({
      request,
      response,
      statusCode: 403,
      code: "CSRF_REJECTED",
      message: "The request could not be verified.",
      headers: corsHeaders(request.headers.origin, allowedOrigins),
    })
    return
  }
  try {
    await revokeSession(request)
  } catch {
    sendError({
      request,
      response,
      statusCode: 503,
      code: "SESSION_UNAVAILABLE",
      message: "The session could not be revoked.",
      headers: corsHeaders(request.headers.origin, allowedOrigins),
    })
    return
  }
  sendJson({
    request,
    response,
    statusCode: 200,
    headers: {
      ...corsHeaders(request.headers.origin, allowedOrigins),
      "set-cookie": [
        `${SESSION_COOKIE}=; Path=/api/v1; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
        `${CSRF_COOKIE}=; Path=/api/v1; Secure; SameSite=Strict; Max-Age=0`,
      ],
    },
    body: { authenticated: false },
  })
}

function handleNotFound({ request, response }) {
  sendError({
    request,
    response,
    statusCode: 404,
    code: "NOT_FOUND",
    message: "The requested resource was not found.",
  })
}

function handleMethodNotAllowed({ request, response, allow }) {
  sendError({
    request,
    response,
    statusCode: 405,
    code: "METHOD_NOT_ALLOWED",
    message: "The requested method is not supported.",
    headers: { allow },
  })
}

async function handleRequest({
  request,
  response,
  server,
  isReady,
  resolveSession,
  pairSession,
  revokeSession,
  allowedOrigins,
}) {
  let parsedRequestUrl
  try {
    parsedRequestUrl = new URL(request.url ?? "/", "http://localhost")
  } catch {
    sendError({
      request,
      response,
      statusCode: 400,
      code: "BAD_REQUEST",
      message: "The request target is invalid.",
    })
    return
  }
  const { pathname } = parsedRequestUrl
  if (request.method === "OPTIONS" && (pathname === PAIRING_PATH || pathname === SESSION_PATH)) {
    sendPreflight({ request, response, server, allowedOrigins })
    return
  }
  if (pathname === PAIRING_PATH) {
    if (request.method !== "POST") {
      handleMethodNotAllowed({ request, response, allow: "POST, OPTIONS" })
      return
    }
    await handlePairingRequest({ request, response, server, pairSession, allowedOrigins })
    return
  }
  if (pathname === SESSION_PATH) {
    if (request.method === "GET" || request.method === "HEAD") {
      await handleSessionRequest({ request, response, resolveSession, allowedOrigins })
      return
    }
    if (request.method === "DELETE") {
      await handleLogoutRequest({ request, response, resolveSession, revokeSession, allowedOrigins })
      return
    }
    handleMethodNotAllowed({ request, response, allow: "GET, HEAD, DELETE, OPTIONS" })
    return
  }
  if (HEALTH_PATHS.has(pathname)) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      handleMethodNotAllowed({ request, response, allow: HEALTH_ALLOWED_METHODS })
      return
    }
    handleHealthRequest({ request, response, pathname, isReady })
    return
  }
  handleNotFound({ request, response })
}

/**
 * Create the isolated YouTube Manager HTTP server.
 *
 * @param {{
 *   isReady?: () => boolean,
 *   resolveSession?: (request: import("node:http").IncomingMessage) => { ownerId: string, csrfHash?: string } | null | Promise<{ ownerId: string, csrfHash?: string } | null>,
 *   pairSession?: (input: { pairingCode: string, origin: string, host: string, fetchSite: string }) => Promise<{ sessionId: string, csrfToken: string, maxAgeSeconds: number } | null>,
 *   revokeSession?: (request: import("node:http").IncomingMessage) => Promise<boolean>,
 *   allowedDashboardOrigins?: string[]
 * }} [options]
 * @returns {{ server: import("node:http").Server }}
 */
export function createYoutubeManagerServer({
  isReady = () => true,
  resolveSession = () => null,
  pairSession,
  revokeSession,
  allowedDashboardOrigins = DEFAULT_DASHBOARD_ORIGINS,
} = {}) {
  if (typeof isReady !== "function") throw new TypeError("isReady must be a function.")
  if (typeof resolveSession !== "function") throw new TypeError("resolveSession must be a function.")
  if (!Array.isArray(allowedDashboardOrigins) || allowedDashboardOrigins.length === 0 || allowedDashboardOrigins.some((origin) => !isAllowedOrigin(origin, allowedDashboardOrigins))) {
    throw new TypeError("allowedDashboardOrigins must contain only exact HTTP loopback origins.")
  }
  const allowedOrigins = Object.freeze([...new Set(allowedDashboardOrigins)])
  const server = createServer((request, response) => {
    handleRequest({
      request,
      response,
      server,
      isReady,
      resolveSession,
      pairSession,
      revokeSession,
      allowedOrigins,
    }).catch(() => {
      if (!response.headersSent) {
        sendError({
          request,
          response,
          statusCode: 500,
          code: "INTERNAL_ERROR",
          message: "The request could not be completed.",
        })
        return
      }
      response.destroy()
    })
  })
  return Object.freeze({ server })
}
