import { createServer } from "node:http"

const HEALTH_PATHS = new Set(["/health/live", "/health/ready"])
const ALLOWED_METHODS = "GET, HEAD"

function applyResponseHeaders(response) {
  response.setHeader("content-type", "application/json; charset=utf-8")
  response.setHeader("cache-control", "no-store")
  response.setHeader("x-content-type-options", "nosniff")
  response.setHeader("referrer-policy", "no-referrer")
}

function sendJson({ request, response, statusCode, body, headers = {} }) {
  const { method } = request
  applyResponseHeaders(response)
  for (const [name, value] of Object.entries(headers)) {
    response.setHeader(name, value)
  }
  response.writeHead(statusCode)
  response.end(method === "HEAD" ? undefined : JSON.stringify(body))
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

function handleNotFound({
    request,
    response,
  }) {
  sendJson({
    request,
    response,
    statusCode: 404,
    body: {
      error: {
        code: "NOT_FOUND",
        message: "The requested resource was not found.",
      },
    },
  })
}

function handleMethodNotAllowed({ request, response }) {
  sendJson({
    request,
    response,
    statusCode: 405,
    headers: { allow: ALLOWED_METHODS },
    body: {
      error: {
        code: "METHOD_NOT_ALLOWED",
        message: "The requested method is not supported.",
      },
    },
  })
}

function handleRequest({ request, response, isReady }) {
  const { method } = request
  const methodAllowed = method === "GET" || method === "HEAD"
  if (!methodAllowed) {
    handleMethodNotAllowed({
      request,
      response,
    })
    return
  }
  const { url } = request
  let parsedRequestUrl
  try {
    parsedRequestUrl = new URL(url ?? "/", "http://localhost")
  } catch {
    sendJson({
      request,
      response,
      statusCode: 400,
      body: {
        error: {
          code: "BAD_REQUEST",
          message: "The request target is invalid.",
        },
      },
    })
    return
  }
  const { pathname } = parsedRequestUrl
  if (HEALTH_PATHS.has(pathname)) {
    handleHealthRequest({
      request,
      response,
      pathname,
      isReady,
    })
    return
  }
  handleNotFound({
    request,
    response,
  })
}

/**
 * Create the isolated YouTube Manager HTTP server.
 *
 * @param {{ isReady?: () => boolean }} [options]
 * @returns {{ server: import("node:http").Server }}
 */
export function createYoutubeManagerServer({ isReady = () => true } = {}) {
  if (typeof isReady !== "function") {
    throw new TypeError("isReady must be a function.")
  }
  return Object.freeze({
    server: createServer((...args) => {
      const [request, response] = args
      return handleRequest({
        request,
        response,
        isReady,
      })
    }),
  })
}
