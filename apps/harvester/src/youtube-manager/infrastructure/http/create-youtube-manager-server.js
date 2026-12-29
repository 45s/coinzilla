import { createServer } from "node:http"
import { DEFAULT_DASHBOARD_ORIGINS } from "../config/resolve-server-config.js"
import {
  applyResponseHeaders,
  corsHeaders,
  sendError,
  sendJson,
} from "./http-response.js"
import {
  hasValidLocalRequestContext,
  handleRequestFailure,
  validateServerOptions,
} from "./http-security.js"
import {
  logYoutubeManagerRouteFailure,
  resolveYoutubeManagerSafeFailureReason,
} from "./log-youtube-manager-route-failure.js"
import {
  handlePairingRequest,
  handleSessionRequest,
  handleLogoutRequest,
  handleOAuthStart,
  handleOAuthCallback,
} from "./session-routes.js"
import { handleAccountsList, handleAccountDisconnect } from "./account-routes.js"
import {
  handleDraftsList,
  handleDraftCreate,
  handleDraftUpdate,
  handleDraftAction,
  handleCommentSubmission,
  handleSubmissionHistory,
  handlePublishedCommentUpdate,
} from "./draft-routes.js"
export { isYoutubeManagerRequest } from "./http-security.js"

const HEALTH_PATHS = new Set(["/api/v1/youtube-manager/health/live", "/api/v1/youtube-manager/health/ready"])
const SESSION_PATH = "/api/v1/youtube-manager/session"
const PAIRING_PATH = "/api/v1/youtube-manager/pairing"
const ACCOUNTS_PATH = "/api/v1/youtube-manager/accounts"
const DRAFTS_PATH = "/api/v1/youtube-manager/drafts"
const SUBMISSIONS_PATH = "/api/v1/youtube-manager/submissions"
const OAUTH_START_PATH = "/api/v1/youtube-manager/oauth/authorize"
const OAUTH_CALLBACK_PATH = "/api/v1/youtube-manager/oauth/callback"
const HEALTH_ALLOWED_METHODS = "GET, HEAD"
function resolveReadiness({ isReady, request, logger } = {}) {
  try {
    if (isReady() === true) {
      return {
        ready: true,
        error: null,
      }
    }
    return {
      ready: false,
      error: {
        code: "YOUTUBE_MANAGER_NOT_READY",
        message: "YouTube Manager is not ready.",
        reason: "The dedicated YouTube Manager SQLite database is not connected.",
      },
    }
  } catch (error) {
    logYoutubeManagerRouteFailure({
      request,
      error,
      operation: "readiness-check",
      logger,
    })
    return {
      ready: false,
      error: {
        code: "YOUTUBE_MANAGER_READINESS_CHECK_FAILED",
        message: "YouTube Manager readiness check failed.",
        reason: resolveYoutubeManagerSafeFailureReason(error),
      },
    }
  }
}

function handleHealthRequest({ request, response, pathname, isReady, logger, allowedOrigins }) {
  const readiness = pathname === "/api/v1/youtube-manager/health/ready"
    ? resolveReadiness({
      isReady,
      request,
      logger,
    })
    : {
      ready: true,
      error: null,
    }
  sendJson({
    request,
    response,
    statusCode: readiness.ready ? 200 : 503,
    body: {
      status: readiness.ready ? "ok" : "unavailable",
      ...(readiness.error ? { error: readiness.error } : {}),
    },
    headers: corsHeaders({
      origin: request.headers.origin,
      allowedOrigins,
    }),
  })
}

function sendPreflight({ request, response, server, allowedOrigins }) {
  const {origin} = request.headers
  const requestedMethod = request.headers["access-control-request-method"]
  const requestedHeaders = (request.headers["access-control-request-headers"] ?? "")
    .split(",")
    .map((header) => header.trim().toLowerCase())
    .filter(Boolean)
  if (
    !hasValidLocalRequestContext({ request,
server,
allowedOrigins })
    || !["GET", "POST", "PATCH", "DELETE"].includes(requestedMethod)
    || requestedHeaders.some((header) => !["content-type", "x-csrf-token"].includes(header))
  ) {
    sendError({
      request,
      response,
      statusCode: 403,
      code: "PREFLIGHT_REJECTED",
      message: "The browser request is not allowed.",
      headers: corsHeaders({
        origin,
        allowedOrigins,
      }),
    })
    return
  }
  applyResponseHeaders(response)
  response.writeHead(204, corsHeaders({ origin,
allowedOrigins }))
  response.end()
}

function handleNotFound({ request, response, allowedOrigins }) {
  sendError({
    request,
    response,
    statusCode: 404,
    code: "NOT_FOUND",
    message: "The requested resource was not found.",
    headers: corsHeaders({
      origin: request.headers.origin,
      allowedOrigins,
    }),
  })
}

function handleMethodNotAllowed({ request, response, allow, allowedOrigins }) {
  sendError({
    request,
    response,
    statusCode: 405,
    code: "METHOD_NOT_ALLOWED",
    message: "The requested method is not supported.",
    headers: {
      allow,
      ...corsHeaders({
        origin: request.headers.origin,
        allowedOrigins,
      }),
    },
  })
}

async function handlePairingRoute({ context, pathname }) {
  const { request, response, server, pairSession, allowedOrigins } = context
  if (pathname !== PAIRING_PATH) {return false}
  if (request.method !== "POST") {
    handleMethodNotAllowed({ request,
response,
allowedOrigins,
allow: "POST, OPTIONS" })
    return true
  }
  await handlePairingRequest({ request,
response,
server,
pairSession,
allowedOrigins })
  return true
}

async function handleSessionRoute({ context, pathname }) {
  const { request, response, resolveSession, revokeSession, server, allowedOrigins } = context
  if (pathname !== SESSION_PATH) {return false}
  if (request.method === "GET" || request.method === "HEAD") {
    await handleSessionRequest({ request,
response,
resolveSession,
allowedOrigins })
    return true
  }
  if (request.method === "DELETE") {
    await handleLogoutRequest({ request,
response,
server,
resolveSession,
revokeSession,
allowedOrigins })
    return true
  }
  handleMethodNotAllowed({ request,
response,
allowedOrigins,
allow: "GET, HEAD, DELETE, OPTIONS" })
  return true
}

async function handleOAuthRoute({ context, pathname }) {
  const { request, response, server, resolveSession, beginOAuthAuthorization, completeOAuthAuthorization, allowedOrigins } = context
  if (pathname === OAUTH_START_PATH) {
    if (request.method !== "POST") {
      handleMethodNotAllowed({ request,
response,
allowedOrigins,
allow: "POST, OPTIONS" })
      return true
    }
    await handleOAuthStart({ request,
response,
server,
resolveSession,
beginOAuthAuthorization,
allowedOrigins })
    return true
  }
  if (pathname === OAUTH_CALLBACK_PATH) {
    if (request.method !== "GET") {
      handleMethodNotAllowed({ request,
response,
allowedOrigins,
allow: "GET" })
      return true
    }
    await handleOAuthCallback({ request,
response,
server,
completeOAuthAuthorization,
allowedOrigins })
    return true
  }
  return false
}

async function handleAccountRoute({ context, pathname }) {
  const { request, response, resolveSession, listAccounts, disconnectAccount, server, allowedOrigins } = context
  if (pathname === ACCOUNTS_PATH) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      handleMethodNotAllowed({ request,
response,
allowedOrigins,
allow: "GET, HEAD, OPTIONS" })
      return true
    }
    await handleAccountsList({ request,
response,
resolveSession,
listAccounts,
allowedOrigins })
    return true
  }
  const accountMatch = pathname.match(/^\/api\/v1\/youtube-manager\/accounts\/([A-Za-z0-9-]{1,128})$/)
  if (!accountMatch) {return false}
  if (request.method !== "DELETE") {
    handleMethodNotAllowed({ request,
response,
allowedOrigins,
allow: "DELETE, OPTIONS" })
    return true
  }
  await handleAccountDisconnect({
    request,
response,
server,
resolveSession,
disconnectAccount,
    accountId: accountMatch[1],
allowedOrigins,
  })
  return true
}

async function handleDraftCollectionRoute({ context, pathname }) {
  const { request, response, server, resolveSession, createDraft, listDrafts, allowedOrigins } = context
  if (pathname !== DRAFTS_PATH) {return false}
  if (request.method === "GET" || request.method === "HEAD") {
    await handleDraftsList({ request,
response,
resolveSession,
listDrafts,
allowedOrigins })
    return true
  }
  if (request.method === "POST") {
    await handleDraftCreate({ request,
response,
server,
resolveSession,
createDraft,
allowedOrigins })
    return true
  }
  handleMethodNotAllowed({ request,
response,
allowedOrigins,
allow: "GET, HEAD, POST, OPTIONS" })
  return true
}

async function handleDraftActionRoute({ context, pathname }) {
  const { request, response, server, resolveSession, markDraftReady, cancelDraft, submitComment, allowedOrigins } = context
  const actionMatch = pathname.match(/^\/api\/v1\/youtube-manager\/drafts\/([A-Za-z0-9-]{1,128})\/(ready|cancel|submit)$/)
  if (!actionMatch) {return false}
  const [, draftId, actionName] = actionMatch
  if (request.method !== "POST") {
    handleMethodNotAllowed({ request,
response,
allowedOrigins,
allow: "POST, OPTIONS" })
    return true
  }
  if (actionName === "submit") {
    await handleCommentSubmission({ request,
response,
server,
resolveSession,
submitComment,
draftId,
allowedOrigins })
  } else {
    const action = actionName === "ready" ? markDraftReady : cancelDraft
    await handleDraftAction({ request,
response,
server,
resolveSession,
action,
draftId,
allowedOrigins })
  }
  return true
}

async function handleDraftItemRoute({ context, pathname }) {
  const { request, response, server, resolveSession, updateDraft, allowedOrigins } = context
  const draftMatch = pathname.match(/^\/api\/v1\/youtube-manager\/drafts\/([A-Za-z0-9-]{1,128})$/)
  if (!draftMatch) {return false}
  if (request.method !== "PATCH") {
    handleMethodNotAllowed({ request,
response,
allowedOrigins,
allow: "PATCH, OPTIONS" })
    return true
  }
  await handleDraftUpdate({
    request,
response,
server,
resolveSession,
updateDraft,
    draftId: draftMatch[1],
allowedOrigins,
  })
  return true
}

async function handleDraftRoute(input) {
  if (await handleDraftCollectionRoute(input)) {return true}
  if (await handleDraftActionRoute(input)) {return true}
  return handleDraftItemRoute(input)
}

async function handlePublishedCommentRoute({ context, pathname }) {
  const {
    request,
    response,
    server,
    resolveSession,
    updatePublishedComment,
    allowedOrigins,
  } = context
  const match = pathname.match(/^\/api\/v1\/youtube-manager\/comments\/([A-Za-z0-9-]{1,128})$/)
  if (!match) {return false}
  if (request.method !== "PATCH") {
    handleMethodNotAllowed({
      request,
      response,
      allowedOrigins,
      allow: "PATCH, OPTIONS",
    })
    return true
  }
  await handlePublishedCommentUpdate({
    request,
    response,
    server,
    resolveSession,
    updatePublishedComment,
    submissionId: match[1],
    allowedOrigins,
  })
  return true
}

async function handleSubmissionRoute({ context, pathname }) {
  const { request, response, resolveSession, listSubmissionHistory, allowedOrigins } = context
  if (pathname !== SUBMISSIONS_PATH) {return false}
  if (request.method !== "GET" && request.method !== "HEAD") {
    handleMethodNotAllowed({ request,
response,
allowedOrigins,
allow: "GET, HEAD, OPTIONS" })
    return true
  }
  await handleSubmissionHistory({ request,
response,
resolveSession,
listSubmissionHistory,
allowedOrigins })
  return true
}

function handleHealthRoute({ context, pathname }) {
  const { request, response, isReady, logger, allowedOrigins } = context
  if (!HEALTH_PATHS.has(pathname)) {return false}
  if (request.method !== "GET" && request.method !== "HEAD") {
    handleMethodNotAllowed({ request,
response,
allowedOrigins,
allow: HEALTH_ALLOWED_METHODS })
    return true
  }
  handleHealthRequest({ request,
response,
pathname,
isReady,
logger,
allowedOrigins })
  return true
}

async function handleRequest(context) {
  const { request, response, server, allowedOrigins } = context
  let pathname
  try {
    ({ pathname } = new URL(request.url ?? "/", "http://localhost"))
  } catch {
    sendError({
      request,
response,
statusCode: 400,
code: "BAD_REQUEST",
      message: "The request target is invalid.",
      headers: corsHeaders({
        origin: request.headers.origin,
        allowedOrigins,
      }),
    })
    return
  }
  if (request.method === "OPTIONS" && pathname.startsWith("/api/v1/")) {
    sendPreflight({ request,
response,
server,
allowedOrigins })
    return
  }
  const routeContext = { context,
pathname }
  if (handleHealthRoute(routeContext)) {return}
  if (await handlePairingRoute(routeContext)) {return}
  if (await handleSessionRoute(routeContext)) {return}
  if (await handleOAuthRoute(routeContext)) {return}
  if (await handleAccountRoute(routeContext)) {return}
  if (await handleDraftRoute(routeContext)) {return}
  if (await handlePublishedCommentRoute(routeContext)) {return}
  if (await handleSubmissionRoute(routeContext)) {return}
  handleNotFound({ request,
response,
allowedOrigins })
}


export function createYoutubeManagerRequestHandler(options = {}) {
  const {
    isReady = () => true,
    resolveSession = () => null,
    pairSession,
    revokeSession,
    beginOAuthAuthorization,
    completeOAuthAuthorization,
    listAccounts,
    disconnectAccount,
    createDraft,
    listDrafts,
    updateDraft,
    markDraftReady,
    cancelDraft,
    submitComment,
    listSubmissionHistory,
    updatePublishedComment,
    allowedDashboardOrigins = DEFAULT_DASHBOARD_ORIGINS,
    logger,
  } = options
  const allowedOrigins = validateServerOptions({
    isReady,
    resolveSession,
    allowedDashboardOrigins,
  })
  const dependencies = {
    isReady,
    resolveSession,
    pairSession,
    revokeSession,
    beginOAuthAuthorization,
    completeOAuthAuthorization,
    listAccounts,
    disconnectAccount,
    createDraft,
    listDrafts,
    updateDraft,
    markDraftReady,
    cancelDraft,
    submitComment,
    listSubmissionHistory,
    updatePublishedComment,
    allowedOrigins,
    logger,
  }
  return ({ request, response, server } = {}) => handleRequest({
    ...dependencies,
    request,
    response,
    server,
  }).catch((error) => handleRequestFailure({
    request,
    response,
    error,
    logger,
    allowedOrigins,
  }))
}

function createRequestHandler({ dependencies, getServer }) {
  const handler = createYoutubeManagerRequestHandler(dependencies)
  return (...requestArguments) => {
    const [request, response] = requestArguments
    return handler({
      request,
      response,
      server: getServer(),
    })
  }
}

/**
 * Create an isolated HTTP test harness for YouTube Manager route contracts.
 * Production mounts createYoutubeManagerRequestHandler on Harvester's existing listener.
 *
 * @param {{
 *   isReady?: () => boolean,
 *   resolveSession?: (request: import("node:http").IncomingMessage) => { ownerId: string, csrfHash?: string } | null | Promise<{ ownerId: string, csrfHash?: string } | null>,
 *   pairSession?: (input: { pairingCode: string, origin: string, host: string, fetchSite: string }) => Promise<{ sessionId: string, csrfToken: string, maxAgeSeconds: number } | null>,
 *   revokeSession?: (request: import("node:http").IncomingMessage) => Promise<boolean>,
 *   beginOAuthAuthorization?: (input: { ownerId: string, dashboardOrigin: string }) => Promise<{ authorizationUrl: string }>,
 *   completeOAuthAuthorization?: (input: { state: string | null, code: string | null, error: string | null }) => Promise<{ accountId: string, dashboardOrigin: string }>,
 *   listAccounts?: (input: { ownerId: string }) => Promise<unknown[]>,
 *   disconnectAccount?: (input: { ownerId: string, accountId: string }) => Promise<boolean>,
 *   createDraft?: (input: { ownerId: string, accountId: string, videoUrl: string, body: string }) => unknown,
 *   listDrafts?: (input: { ownerId: string }) => unknown[],
 *   updateDraft?: (input: { ownerId: string, draftId: string, accountId: string, videoUrl: string, body: string }) => unknown,
 *   markDraftReady?: (input: { ownerId: string, draftId: string }) => unknown,
 *   cancelDraft?: (input: { ownerId: string, draftId: string }) => unknown,
 *   submitComment?: (input: { ownerId: string, draftId: string, submissionKey: string, confirmed: true }) => unknown,
 *   listSubmissionHistory?: (input: { ownerId: string, draftId?: string }) => unknown[],
 *   updatePublishedComment?: (input: { ownerId: string, submissionId: string, body: string }) => unknown,
 *   allowedDashboardOrigins?: string[],
 *   logger?: object
 * }} [options]
 * @returns {{ server: import("node:http").Server }}
 */
export function createYoutubeManagerServer({
  isReady = () => true,
  resolveSession = () => null,
  pairSession,
  revokeSession,
  beginOAuthAuthorization,
  completeOAuthAuthorization,
  listAccounts,
  disconnectAccount,
  createDraft,
  listDrafts,
  updateDraft,
  markDraftReady,
  cancelDraft,
  submitComment,
  listSubmissionHistory,
  updatePublishedComment,
  allowedDashboardOrigins = DEFAULT_DASHBOARD_ORIGINS,
  logger,
} = {}) {
  const allowedOrigins = validateServerOptions({ isReady,
resolveSession,
allowedDashboardOrigins })
  const dependencies = {
    isReady,
resolveSession,
pairSession,
revokeSession,
beginOAuthAuthorization,
    completeOAuthAuthorization,
listAccounts,
disconnectAccount,
createDraft,
    listDrafts,
updateDraft,
markDraftReady,
cancelDraft,
submitComment,
    listSubmissionHistory,
updatePublishedComment,
allowedOrigins,
    logger,
  }
  const serverReference = { server: null }
  const server = createServer(createRequestHandler({
    dependencies,
    getServer: () => serverReference.server,
  }))
  serverReference.server = server
  return Object.freeze({ server })
}

