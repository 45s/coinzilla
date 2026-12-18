import { createServer } from "node:http"

const HEALTH_PATHS = new Set(["/health/live", "/health/ready"])
const SESSION_PATH = "/api/v1/session"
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
    body: {
      status: ready ? "ok" : "unavailable",
    },
  })
}

async function handleSessionRequest({ request, response, resolveSession }) {
  let session
  try {
    session = await resolveSession(request)
  } catch {
    sendJson({
      request,
      response,
      statusCode: 503,
      body: {
        error: {
          code: "SESSION_UNAVAILABLE",
          message: "Authentication is temporarily unavailable.",
        },
      },
    })
    return
  }
  if (!session || typeof session.ownerId !== "string" || session.ownerId.trim() === "") {
    sendJson({
      request,
      response,
      statusCode: 401,
      body: {
        error: {
          code: "UNAUTHENTICATED",
          message: "Authentication is required.",
        },
      },
    })
    return
  }
  sendJson({
    request,
    response,
    statusCode: 200,
    body: {
      authenticated: true,
    },
  })
}

function handleNotFound({ request, response }) {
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
    headers: {
      allow: ALLOWED_METHODS,
    },
    body: {
      error: {
        code: "METHOD_NOT_ALLOWED",
        message: "The requested method is not supported.",
      },
    },
  })
}

async function handleRequest({ request, response, isReady, resolveSession }) {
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
  if (pathname === SESSION_PATH) {
    await handleSessionRequest({
      request,
      response,
      resolveSession,
    })
    return
  }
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
 * @param {{ isReady?: () => boolean, resolveSession?: (request: import("node:http").IncomingMessage) => { ownerId: string } | null | Promise<{ ownerId: string } | null> }} [options]
 * @returns {{ server: import("node:http").Server }}
 */
export function createYoutubeManagerServer({ isReady = () => true, resolveSession = () => null } = {}) {
  if (typeof isReady !== "function") {
    throw new TypeError("isReady must be a function.")
  }
  if (typeof resolveSession !== "function") {
    throw new TypeError("resolveSession must be a function.")
  }
  return Object.freeze({
    server: createServer((...requestArguments) => {
      const [request, response] = requestArguments
      handleRequest({
        request,
        response,
        isReady,
        resolveSession,
      }).catch(() => {
        if (!response.headersSent) {
          sendJson({
            request,
            response,
            statusCode: 500,
            body: {
              error: {
                code: "INTERNAL_ERROR",
                message: "The request could not be completed.",
              },
            },
          })
          return
        }
        response.destroy()
      })
    }),
  })
}
