import { readPairingBody, hasValidPairingBody } from "./http-request-body.js"
import { corsHeaders, sendError, sendJson, sendRedirect } from "./http-response.js"
import {
  CSRF_COOKIE,
  SESSION_COOKIE,
  hasValidCsrfToken,
  hasValidLocalHost,
  hasValidLocalRequestContext,
  resolveAuthenticatedSession,
} from "./http-security.js"
import { logYoutubeManagerRouteFailure, resolveYoutubeManagerSafeFailureReason } from "./log-youtube-manager-route-failure.js"

async function issuePairingSession({ request, pairSession, body }) {
  if (typeof pairSession !== "function") {return { status: "unavailable" }}
  try {
    const issuedSession = await pairSession({
      pairingCode: body.pairingCode,
      origin: request.headers.origin,
      host: request.headers.host,
      fetchSite: request.headers["sec-fetch-site"],
    })
    return issuedSession === null ? { status: "invalid" } : { status: "issued",
issuedSession }
  } catch (error) {
    logYoutubeManagerRouteFailure({
      request,
      error,
      operation: "pair-session",
    })
    return {
      status: "unavailable",
      reason: resolveYoutubeManagerSafeFailureReason(error),
    }
  }
}

function isValidIssuedSession({ session }) {
  return Boolean(session)
    && typeof session.sessionId === "string"
    && /^[A-Za-z0-9._~-]{32,256}$/.test(session.sessionId)
    && typeof session.csrfToken === "string"
    && /^[A-Za-z0-9._~-]{32,256}$/.test(session.csrfToken)
    && Number.isSafeInteger(session.maxAgeSeconds)
    && session.maxAgeSeconds >= 1
    && session.maxAgeSeconds <= 86_400
}

function sendPairingSuccess({ request, response, session, allowedOrigins }) {
  sendJson({
    request,
    response,
    statusCode: 200,
    headers: {
      ...corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
      "set-cookie": [
        `${SESSION_COOKIE}=${session.sessionId}; Path=/api/v1/youtube-manager; HttpOnly; Secure; SameSite=Strict; Max-Age=${session.maxAgeSeconds}`,
        `${CSRF_COOKIE}=${session.csrfToken}; Path=/; Secure; SameSite=Strict; Max-Age=${session.maxAgeSeconds}`,
      ],
    },
    body: { authenticated: true,
csrfToken: session.csrfToken },
  })
}

export async function handlePairingRequest({ request, response, server, pairSession, allowedOrigins }) {
  if (!hasValidLocalRequestContext({ request,
server,
allowedOrigins })) {
    sendError({ request,
response,
statusCode: 403,
code: "ORIGIN_REJECTED",
message: "The request origin is not allowed." })
    return
  }
  const body = await readPairingBody({ request,
response,
allowedOrigins })
  if (!body) {return}
  if (!hasValidPairingBody({ body })) {
    sendError({
      request,
response,
statusCode: 400,
code: "INVALID_PAIRING_CODE",
      message: "A valid pairing code is required.",
      headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
    })
    return
  }
  const result = await issuePairingSession({ request,
pairSession,
body })
  if (result.status === "invalid") {
    sendError({
      request,
response,
statusCode: 401,
code: "PAIRING_CODE_INVALID_OR_USED",
      message: "The pairing code is invalid or has already been used.",
      headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
    })
    return
  }
  if (result.status !== "issued" || !isValidIssuedSession({ session: result.issuedSession })) {
    sendError({
      request,
response,
statusCode: 503,
code: "PAIRING_UNAVAILABLE",
      message: "Pairing is temporarily unavailable.",
      reason: result.reason ?? "See the Harvester log entry for component=youtube-manager to inspect the underlying cause.",
      headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
    })
    return
  }
  sendPairingSuccess({ request,
response,
session: result.issuedSession,
allowedOrigins })
}

export async function handleSessionRequest({ request, response, resolveSession, allowedOrigins }) {
  const session = await resolveAuthenticatedSession({ request,
response,
resolveSession,
allowedOrigins })
  if (!session) {return}
  sendJson({
    request,
    response,
    statusCode: 200,
    headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
    body: { authenticated: true },
  })
}

function sendLogoutFailure({ request, response, error, allowedOrigins } = {}) {
  logYoutubeManagerRouteFailure({
    request,
    error,
    operation: "revoke-session",
  })
  sendError({
    request,
    response,
    statusCode: 503,
    code: "SESSION_UNAVAILABLE",
    message: "The session could not be revoked.",
    reason: resolveYoutubeManagerSafeFailureReason(error),
    headers: corsHeaders({
      origin: request.headers.origin,
      allowedOrigins,
    }),
  })
}

export async function handleLogoutRequest({ request, response, server, resolveSession, revokeSession, allowedOrigins }) {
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
    return
  }
  const session = await resolveAuthenticatedSession({ request,
response,
resolveSession,
allowedOrigins })
  if (!session) {return}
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
    return
  }
  try {
    await revokeSession(request)
  } catch (error) {
    sendLogoutFailure({
      request,
      response,
      error,
      allowedOrigins,
    })
    return
  }
  sendJson({
    request,
    response,
    statusCode: 200,
    headers: {
      ...corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
      "set-cookie": [
        `${SESSION_COOKIE}=; Path=/api/v1/youtube-manager; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
        `${CSRF_COOKIE}=; Path=/; Secure; SameSite=Strict; Max-Age=0`,
      ],
    },
    body: { authenticated: false },
  })
}

async function resolveOAuthStartSession({ request, response, server, resolveSession, allowedOrigins }) {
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

export async function handleOAuthStart({ request, response, server, resolveSession, beginOAuthAuthorization, allowedOrigins }) {
  const session = await resolveOAuthStartSession({ request,
response,
server,
resolveSession,
allowedOrigins })
  if (!session) {return}
  if (typeof beginOAuthAuthorization !== "function") {
    sendError({
      request,
      response,
      statusCode: 503,
      code: "OAUTH_UNAVAILABLE",
      message: "Google authorization is not configured.",
      headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
    })
    return
  }
  try {
    const result = await beginOAuthAuthorization({ ownerId: session.ownerId,
dashboardOrigin: request.headers.origin })
    sendJson({
      request,
      response,
      statusCode: 200,
      headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
      body: result,
    })
  } catch (error) {
    logYoutubeManagerRouteFailure({
      request,
      error,
      operation: "oauth-start",
    })
    sendError({
      request,
      response,
      statusCode: 503,
      code: "OAUTH_UNAVAILABLE",
      message: "Google authorization is temporarily unavailable.",
      reason: resolveYoutubeManagerSafeFailureReason(error),
      headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
    })
  }
}

export async function handleOAuthCallback({ request, response, server, completeOAuthAuthorization, allowedOrigins }) {
  if (!hasValidLocalHost({ request,
server })) {
    sendError({
      request,
      response,
      statusCode: 400,
      code: "INVALID_CALLBACK_HOST",
      message: "The authorization callback host is invalid.",
    })
    return
  }
  if (typeof completeOAuthAuthorization !== "function") {
    sendRedirect({ response,
location: `${allowedOrigins[0]}/?youtubeManager=unavailable` })
    return
  }
  const url = new URL(request.url ?? "/", "http://localhost")
  try {
    const result = await completeOAuthAuthorization({
      state: url.searchParams.get("state"),
      code: url.searchParams.get("code"),
      error: url.searchParams.get("error"),
    })
    const dashboardOrigin = allowedOrigins.includes(result?.dashboardOrigin)
      ? result.dashboardOrigin
      : allowedOrigins[0]
    sendRedirect({ response,
location: `${dashboardOrigin}/?youtubeManager=connected` })
  } catch (error) {
    logYoutubeManagerRouteFailure({
      request,
      error,
      operation: "oauth-callback",
    })
    const dashboardOrigin = allowedOrigins.includes(error?.dashboardOrigin)
      ? error.dashboardOrigin
      : allowedOrigins[0]
    const callbackErrorCode = typeof error?.code === "string"
      && /^[A-Z0-9_]{1,80}$/.test(error.code)
      ? error.code
      : "YOUTUBE_MANAGER_OAUTH_CALLBACK_FAILED"
    sendRedirect({ response,
location: `${dashboardOrigin}/?youtubeManager=authorization_failed&youtubeManagerErrorCode=${encodeURIComponent(callbackErrorCode)}` })
  }
}
