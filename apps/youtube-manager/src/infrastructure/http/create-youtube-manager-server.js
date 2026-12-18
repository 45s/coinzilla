import { createServer } from "node:http"

const HEALTH_PATHS = new Set(["/health/live", "/health/ready"])
const SESSION_PATH = "/api/v1/session"
const PAIRING_PATH = "/api/v1/pairing"
const HEALTH_ALLOWED_METHODS = "GET, HEAD"
const PAIRING_ALLOWED_METHODS = "POST"
const MAX_PAIRING_BODY_BYTES = 4_096
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"])

function applyResponseHeaders(response) {
  response.setHeader("content-type", "application/json; charset=utf-8")
  response.setHeader("cache-control", "no-store")
  response.setHeader("x-content-type-options", "nosniff")
  response.setHeader("referrer-policy", "no-referrer")
}

function sendJson({ request, response, statusCode, body, headers = {} }) {
  applyResponseHeaders(response)
  for (const [name, value] of Object.entries(headers)) {
    response.setHeader(name, value)
  }
  response.writeHead(statusCode)
  response.end(request.method === "HEAD" ? undefined : JSON.stringify(body))
}

function sendError({ request, response, statusCode, code, message, headers }) {
  sendJson({
    request,
    response,
    statusCode,
    headers,
    body: { error: { code, message } },
  })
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

async function handleSessionRequest({ request, response, resolveSession }) {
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
    })
    return
  }
  if (!session || typeof session.ownerId !== "string" || session.ownerId.trim() === "") {
    sendError({
      request,
      response,
      statusCode: 401,
      code: "UNAUTHENTICATED",
      message: "Authentication is required.",
    })
    return
  }
  sendJson({ request, response, statusCode: 200, body: { authenticated: true } })
}

function isLoopbackUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === "http:"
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

function hasValidLocalRequestContext({ request, server }) {
  const origin = request.headers.origin
  const host = request.headers.host
  const fetchSite = request.headers["sec-fetch-site"]
  if (typeof origin !== "string" || !isLoopbackUrl(origin)) return false
  if (fetchSite !== "same-site" && fetchSite !== "same-origin") return false
  if (typeof host !== "string") return false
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

async function handlePairingRequest({ request, response, server, pairSession }) {
  if (!hasValidLocalRequestContext({ request, server })) {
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
  if (typeof body.pairingCode !== "string" || body.pairingCode.length < 16 || body.pairingCode.length > 512) {
    sendError({
      request,
      response,
      statusCode: 400,
      code: "INVALID_PAIRING_CODE",
      message: "A valid pairing code is required.",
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
    })
    return
  }
  if (
    !issuedSession
    || typeof issuedSession.sessionId !== "string"
    || !/^[A-Za-z0-9._~-]{16,256}$/.test(issuedSession.sessionId)
    || typeof issuedSession.csrfToken !== "string"
    || !/^[A-Za-z0-9._~-]{16,256}$/.test(issuedSession.csrfToken)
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
    })
    return
  }
  sendJson({
    request,
    response,
    statusCode: 200,
    headers: {
      "set-cookie": `youtube_manager_session=${issuedSession.sessionId}; Path=/api/v1; HttpOnly; Secure; SameSite=Strict; Max-Age=${issuedSession.maxAgeSeconds}`,
    },
    body: {
      authenticated: true,
      csrfToken: issuedSession.csrfToken,
    },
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

async function handleRequest({ request, response, server, isReady, resolveSession, pairSession }) {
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
  if (pathname === PAIRING_PATH) {
    if (request.method !== "POST") {
      handleMethodNotAllowed({ request, response, allow: PAIRING_ALLOWED_METHODS })
      return
    }
    await handlePairingRequest({ request, response, server, pairSession })
    return
  }
  if (pathname === SESSION_PATH) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      handleMethodNotAllowed({ request, response, allow: HEALTH_ALLOWED_METHODS })
      return
    }
    await handleSessionRequest({ request, response, resolveSession })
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
 *   resolveSession?: (request: import("node:http").IncomingMessage) => { ownerId: string } | null | Promise<{ ownerId: string } | null>,
 *   pairSession?: (input: { pairingCode: string, origin: string, host: string, fetchSite: string }) => Promise<{ sessionId: string, csrfToken: string, maxAgeSeconds: number } | null>
 * }} [options]
 * @returns {{ server: import("node:http").Server }}
 */
export function createYoutubeManagerServer({
  isReady = () => true,
  resolveSession = () => null,
  pairSession,
} = {}) {
  if (typeof isReady !== "function") throw new TypeError("isReady must be a function.")
  if (typeof resolveSession !== "function") throw new TypeError("resolveSession must be a function.")
  const server = createServer((request, response) => {
    handleRequest({ request, response, server, isReady, resolveSession, pairSession }).catch(() => {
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
