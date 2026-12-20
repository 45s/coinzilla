import { createHash, timingSafeEqual } from "node:crypto"
import { createServer } from "node:http"

const HEALTH_PATHS = new Set(["/api/v1/youtube-manager/health/live", "/api/v1/youtube-manager/health/ready"])
const SESSION_PATH = "/api/v1/youtube-manager/session"
const PAIRING_PATH = "/api/v1/youtube-manager/pairing"
const ACCOUNTS_PATH = "/api/v1/youtube-manager/accounts"
const DRAFTS_PATH = "/api/v1/youtube-manager/drafts"
const SUBMISSIONS_PATH = "/api/v1/youtube-manager/submissions"
const OAUTH_START_PATH = "/api/v1/youtube-manager/oauth/authorize"
const OAUTH_CALLBACK_PATH = "/api/v1/youtube-manager/oauth/callback"
const SESSION_COOKIE = "youtube_manager_session"
const CSRF_COOKIE = "youtube_manager_csrf"
const HEALTH_ALLOWED_METHODS = "GET, HEAD"
const MAX_PAIRING_BODY_BYTES = 4_096
const MAX_API_BODY_BYTES = 64 * 1_024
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
  for (const [name, value] of Object.entries(headers)) {response.setHeader(name, value)}
  response.writeHead(statusCode)
  response.end(request.method === "HEAD" ? undefined : JSON.stringify(body))
}

function sendError({ request, response, statusCode, code, message, headers }) {
  sendJson({ request,
response,
statusCode,
headers,
body: { error: { code,
message } } })
}

function sendRedirect({ response, location }) {
  response.setHeader("cache-control", "no-store")
  response.setHeader("referrer-policy", "no-referrer")
  response.setHeader("location", location)
  response.writeHead(303)
  response.end()
}

function corsHeaders({ origin, allowedOrigins }) {
  if (!allowedOrigins.includes(origin)) {return {}}
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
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
  const ready = pathname !== "/api/v1/youtube-manager/health/ready" || isReadinessAvailable(isReady)
  sendJson({
    request,
    response,
    statusCode: ready ? 200 : 503,
    body: { status: ready ? "ok" : "unavailable" },
  })
}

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

async function resolveAuthenticatedSession({ request, response, resolveSession, allowedOrigins }) {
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
  } catch {
    sendError({
      request,
      response,
      statusCode: 503,
      code: "SESSION_UNAVAILABLE",
      message: "Authentication is temporarily unavailable.",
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

function hasValidLocalHost({ request, server }) {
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

function hasValidLocalRequestContext({ request, server, allowedOrigins }) {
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

function hasValidCsrfToken({ request, session }) {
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
    })
    return
  }
  applyResponseHeaders(response)
  response.writeHead(204, corsHeaders({ origin,
allowedOrigins }))
  response.end()
}

async function readJsonBody({ request, maxBytes = MAX_PAIRING_BODY_BYTES }) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > maxBytes) {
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
    if (!body || typeof body !== "object" || Array.isArray(body)) {throw new Error()}
    return body
  } catch {
    const error = new Error("A valid JSON object is required.")
    error.code = "INVALID_BODY"
    throw error
  }
}

async function readPairingBody({ request, response, allowedOrigins }) {
  const headers = corsHeaders({ origin: request.headers.origin,
allowedOrigins })
  if (request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    sendError({ request,
response,
statusCode: 415,
code: "UNSUPPORTED_MEDIA_TYPE",
message: "A JSON request body is required.",
headers })
    return null
  }
  try {
    return await readJsonBody({ request,
maxBytes: MAX_PAIRING_BODY_BYTES })
  } catch (error) {
    const tooLarge = error.code === "BODY_TOO_LARGE"
    sendError({
      request,
response,
statusCode: tooLarge ? 413 : 400,
      code: tooLarge ? "BODY_TOO_LARGE" : "INVALID_REQUEST",
      message: tooLarge ? "The request body is too large." : "The pairing request is invalid.",
      headers,
    })
    return null
  }
}

function hasValidPairingBody({ body }) {
  return Object.keys(body).length === 1
    && typeof body.pairingCode === "string"
    && body.pairingCode.length >= 32
    && body.pairingCode.length <= 512
}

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
  } catch {
    return { status: "unavailable" }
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

async function handlePairingRequest({ request, response, server, pairSession, allowedOrigins }) {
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

async function handleSessionRequest({ request, response, resolveSession, allowedOrigins }) {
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

async function handleLogoutRequest({ request, response, server, resolveSession, revokeSession, allowedOrigins }) {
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
  } catch {
    sendError({
      request,
      response,
      statusCode: 503,
      code: "SESSION_UNAVAILABLE",
      message: "The session could not be revoked.",
      headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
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

async function handleOAuthStart({ request, response, server, resolveSession, beginOAuthAuthorization, allowedOrigins }) {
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
  } catch {
    sendError({
      request,
      response,
      statusCode: 503,
      code: "OAUTH_UNAVAILABLE",
      message: "Google authorization is temporarily unavailable.",
      headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
    })
  }
}

async function handleOAuthCallback({ request, response, server, completeOAuthAuthorization, allowedOrigins }) {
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
  } catch {
    sendRedirect({ response,
location: `${allowedOrigins[0]}/?youtubeManager=authorization_failed` })
  }
}

async function handleAccountsList({ request, response, resolveSession, listAccounts, allowedOrigins }) {
  const session = await resolveAuthenticatedSession({ request,
response,
resolveSession,
allowedOrigins })
  if (!session) {return}
  if (typeof listAccounts !== "function") {
    sendError({
      request,
      response,
      statusCode: 503,
      code: "ACCOUNTS_UNAVAILABLE",
      message: "Account management is not configured.",
      headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
    })
    return
  }
  try {
    const accounts = await listAccounts({ ownerId: session.ownerId })
    sendJson({
      request,
      response,
      statusCode: 200,
      headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
      body: { accounts },
    })
  } catch {
    sendError({
      request,
      response,
      statusCode: 503,
      code: "ACCOUNTS_UNAVAILABLE",
      message: "Account data is temporarily unavailable.",
      headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
    })
  }
}

async function handleAccountDisconnect({
  request,
  response,
  server,
  resolveSession,
  disconnectAccount,
  accountId,
  allowedOrigins,
}) {
  const session = await requireMutationSession({ request,
response,
server,
resolveSession,
allowedOrigins })
  if (!session) {return}
  const headers = corsHeaders({ origin: request.headers.origin,
allowedOrigins })
  if (typeof disconnectAccount !== "function") {
    sendError({ request,
response,
statusCode: 503,
code: "ACCOUNTS_UNAVAILABLE",
message: "Account management is not configured.",
headers })
    return
  }
  try {
    const disconnected = await disconnectAccount({ ownerId: session.ownerId,
accountId })
    if (!disconnected) {
      sendError({ request,
response,
statusCode: 404,
code: "ACCOUNT_NOT_FOUND",
message: "The connected account was not found.",
headers })
      return
    }
    sendJson({ request,
response,
statusCode: 200,
headers,
body: { disconnected: true } })
  } catch {
    sendError({ request,
response,
statusCode: 503,
code: "ACCOUNT_DISCONNECT_FAILED",
message: "The account could not be disconnected.",
headers })
  }
}

async function requireMutationSession({ request, response, server, resolveSession, allowedOrigins }) {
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

async function readApiJsonBody({ request, response, allowedOrigins }) {
  if (request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    sendError({
      request,
      response,
      statusCode: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "A JSON request body is required.",
      headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
    })
    return null
  }
  try {
    return await readJsonBody({ request,
maxBytes: MAX_API_BODY_BYTES })
  } catch (error) {
    sendError({
      request,
      response,
      statusCode: error.code === "BODY_TOO_LARGE" ? 413 : 400,
      code: error.code === "BODY_TOO_LARGE" ? "BODY_TOO_LARGE" : "INVALID_REQUEST",
      message: error.code === "BODY_TOO_LARGE" ? "The request body is too large." : "The request body is invalid.",
      headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
    })
    return null
  }
}

const SAFE_USE_CASE_MESSAGES = Object.freeze({
  ACCOUNT_NOT_CONNECTED: "Select a connected YouTube account.",
  DRAFT_NOT_EDITABLE: "The draft was not found or can no longer be changed.",
  DRAFT_HAS_SUBMISSION: "This draft has a submission history and cannot be changed.",
  DRAFT_NOT_READY: "Prepare the draft before submitting it.",
  SUBMISSION_NOT_RETRYABLE: "This draft already has a pending, uncertain or successful submission.",
  IDEMPOTENCY_CONFLICT: "This confirmation key has already been used.",
  CONFIRMATION_REQUIRED: "Confirm this individual comment before submitting it.",
  INVALID_VIDEO_URL: "A supported HTTPS YouTube video URL is required.",
  INVALID_COMMENT: "A comment must contain 1–10,000 non-whitespace characters.",
})

function sendUseCaseError({ request, response, error, allowedOrigins }) {
  const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code)
    ? error.code
    : "REQUEST_FAILED"
  const conflictCodes = new Set([
    "ACCOUNT_NOT_CONNECTED",
    "DRAFT_NOT_EDITABLE",
    "DRAFT_HAS_SUBMISSION",
    "DRAFT_NOT_READY",
    "SUBMISSION_NOT_RETRYABLE",
    "IDEMPOTENCY_CONFLICT",
    "SUBMISSION_NOT_PENDING",
  ])
  let statusCode = 503
  if (code.startsWith("INVALID_") || code === "CONFIRMATION_REQUIRED") {
    statusCode = 400
  } else if (code.endsWith("_NOT_FOUND")) {
    statusCode = 404
  } else if (conflictCodes.has(code)) {
    statusCode = 409
  }
  sendError({
    request,
    response,
    statusCode,
    code,
    message: Object.hasOwn(SAFE_USE_CASE_MESSAGES, code)
      ? SAFE_USE_CASE_MESSAGES[code]
      : "The request could not be completed.",
    headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
  })
}

async function handleDraftsList({ request, response, resolveSession, listDrafts, allowedOrigins }) {
  const session = await resolveAuthenticatedSession({ request,
response,
resolveSession,
allowedOrigins })
  if (!session) {return}
  if (typeof listDrafts !== "function") {
    sendError({ request,
response,
statusCode: 503,
code: "DRAFTS_UNAVAILABLE",
message: "Draft management is not configured.",
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }) })
    return
  }
  try {
    const drafts = await listDrafts({ ownerId: session.ownerId })
    sendJson({ request,
response,
statusCode: 200,
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
body: { drafts } })
  } catch {
    sendError({ request,
response,
statusCode: 503,
code: "DRAFTS_UNAVAILABLE",
message: "Draft data is temporarily unavailable.",
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }) })
  }
}

async function handleDraftCreate({ request, response, server, resolveSession, createDraft, allowedOrigins }) {
  const session = await requireMutationSession({ request,
response,
server,
resolveSession,
allowedOrigins })
  if (!session) {return}
  if (typeof createDraft !== "function") {
    sendError({ request,
response,
statusCode: 503,
code: "DRAFTS_UNAVAILABLE",
message: "Draft management is not configured.",
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }) })
    return
  }
  const body = await readApiJsonBody({ request,
response,
allowedOrigins })
  if (!body) {return}
  if (Object.keys(body).sort().join(",") !== "accountId,body,videoUrl") {
    sendError({ request,
response,
statusCode: 400,
code: "INVALID_DRAFT",
message: "The draft fields are invalid.",
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }) })
    return
  }
  try {
    const draft = await createDraft({ ownerId: session.ownerId,
...body })
    sendJson({ request,
response,
statusCode: 201,
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
body: { draft } })
  } catch (error) {
    sendUseCaseError({ request,
response,
error,
allowedOrigins })
  }
}

async function handleDraftUpdate({ request, response, server, resolveSession, updateDraft, draftId, allowedOrigins }) {
  const session = await requireMutationSession({ request,
response,
server,
resolveSession,
allowedOrigins })
  if (!session) {return}
  if (typeof updateDraft !== "function") {
    sendError({ request,
response,
statusCode: 503,
code: "DRAFTS_UNAVAILABLE",
message: "Draft management is not configured.",
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }) })
    return
  }
  const body = await readApiJsonBody({ request,
response,
allowedOrigins })
  if (!body) {return}
  if (Object.keys(body).sort().join(",") !== "accountId,body,videoUrl") {
    sendError({ request,
response,
statusCode: 400,
code: "INVALID_DRAFT",
message: "The draft fields are invalid.",
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }) })
    return
  }
  try {
    const draft = await updateDraft({ ownerId: session.ownerId,
draftId,
...body })
    sendJson({ request,
response,
statusCode: 200,
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
body: { draft } })
  } catch (error) {
    sendUseCaseError({ request,
response,
error,
allowedOrigins })
  }
}

async function handleDraftAction({ request, response, server, resolveSession, action, draftId, allowedOrigins }) {
  const session = await requireMutationSession({ request,
response,
server,
resolveSession,
allowedOrigins })
  if (!session) {return}
  if (typeof action !== "function") {
    sendError({ request,
response,
statusCode: 503,
code: "DRAFTS_UNAVAILABLE",
message: "Draft management is not configured.",
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }) })
    return
  }
  try {
    const draft = await action({ ownerId: session.ownerId,
draftId })
    sendJson({ request,
response,
statusCode: 200,
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
body: { draft } })
  } catch (error) {
    sendUseCaseError({ request,
response,
error,
allowedOrigins })
  }
}

async function handleCommentSubmission({ request, response, server, resolveSession, submitComment, draftId, allowedOrigins }) {
  const session = await requireMutationSession({ request,
response,
server,
resolveSession,
allowedOrigins })
  if (!session) {return}
  if (typeof submitComment !== "function") {
    sendError({ request,
response,
statusCode: 503,
code: "SUBMISSIONS_UNAVAILABLE",
message: "Comment submission is not configured.",
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }) })
    return
  }
  const body = await readApiJsonBody({ request,
response,
allowedOrigins })
  if (!body) {return}
  if (Object.keys(body).sort().join(",") !== "confirmed,submissionKey" || body.confirmed !== true) {
    sendError({ request,
response,
statusCode: 400,
code: "CONFIRMATION_REQUIRED",
message: "Confirm this individual comment before submitting it.",
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }) })
    return
  }
  try {
    const submission = await submitComment({
      ownerId: session.ownerId,
      draftId,
      submissionKey: body.submissionKey,
      confirmed: body.confirmed,
    })
    sendJson({ request,
response,
statusCode: 200,
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
body: { submission } })
  } catch (error) {
    sendUseCaseError({ request,
response,
error,
allowedOrigins })
  }
}

async function handleSubmissionHistory({ request, response, resolveSession, listSubmissionHistory, allowedOrigins }) {
  const session = await resolveAuthenticatedSession({ request,
response,
resolveSession,
allowedOrigins })
  if (!session) {return}
  if (typeof listSubmissionHistory !== "function") {
    sendError({ request,
response,
statusCode: 503,
code: "SUBMISSIONS_UNAVAILABLE",
message: "Submission history is not configured.",
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }) })
    return
  }
  try {
    const draftId = new URL(request.url ?? "/", "http://localhost").searchParams.get("draftId") ?? undefined
    const submissions = await listSubmissionHistory({ ownerId: session.ownerId,
draftId })
    sendJson({ request,
response,
statusCode: 200,
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
body: { submissions } })
  } catch {
    sendError({ request,
response,
statusCode: 503,
code: "SUBMISSIONS_UNAVAILABLE",
message: "Submission history is temporarily unavailable.",
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }) })
  }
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

async function handlePairingRoute({ context, pathname }) {
  const { request, response, server, pairSession, allowedOrigins } = context
  if (pathname !== PAIRING_PATH) {return false}
  if (request.method !== "POST") {
    handleMethodNotAllowed({ request,
response,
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
allow: "GET, HEAD, DELETE, OPTIONS" })
  return true
}

async function handleOAuthRoute({ context, pathname }) {
  const { request, response, server, resolveSession, beginOAuthAuthorization, completeOAuthAuthorization, allowedOrigins } = context
  if (pathname === OAUTH_START_PATH) {
    if (request.method !== "POST") {
      handleMethodNotAllowed({ request,
response,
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

async function handleSubmissionRoute({ context, pathname }) {
  const { request, response, resolveSession, listSubmissionHistory, allowedOrigins } = context
  if (pathname !== SUBMISSIONS_PATH) {return false}
  if (request.method !== "GET" && request.method !== "HEAD") {
    handleMethodNotAllowed({ request,
response,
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
  const { request, response, isReady } = context
  if (!HEALTH_PATHS.has(pathname)) {return false}
  if (request.method !== "GET" && request.method !== "HEAD") {
    handleMethodNotAllowed({ request,
response,
allow: HEALTH_ALLOWED_METHODS })
    return true
  }
  handleHealthRequest({ request,
response,
pathname,
isReady })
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
  if (await handleSubmissionRoute(routeContext)) {return}
  handleNotFound({ request,
response })
}


function validateServerOptions({ isReady, resolveSession, allowedDashboardOrigins }) {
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

function handleRequestFailure({ request, response } = {}) {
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
    allowedDashboardOrigins = DEFAULT_DASHBOARD_ORIGINS,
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
    allowedOrigins,
  }
  return ({ request, response, server } = {}) => handleRequest({
    ...dependencies,
    request,
    response,
    server,
  }).catch(() => handleRequestFailure({
    request,
    response,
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
 *   allowedDashboardOrigins?: string[]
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
  allowedDashboardOrigins = DEFAULT_DASHBOARD_ORIGINS,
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
allowedOrigins,
  }
  const serverReference = { server: null }
  const server = createServer(createRequestHandler({
    dependencies,
    getServer: () => serverReference.server,
  }))
  serverReference.server = server
  return Object.freeze({ server })
}

