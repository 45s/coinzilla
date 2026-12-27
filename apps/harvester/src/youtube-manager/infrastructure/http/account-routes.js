import { corsHeaders, sendError, sendJson } from "./http-response.js"
import { requireMutationSession, resolveAuthenticatedSession } from "./http-security.js"
import { logYoutubeManagerRouteFailure, resolveYoutubeManagerSafeFailureReason } from "./log-youtube-manager-route-failure.js"

export async function handleAccountsList({ request, response, resolveSession, listAccounts, allowedOrigins }) {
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
  } catch (error) {
    logYoutubeManagerRouteFailure({
      request,
      error,
      operation: "list-accounts",
    })
    sendError({
      request,
      response,
      statusCode: 503,
      code: "ACCOUNTS_UNAVAILABLE",
      message: "Account data is temporarily unavailable.",
      reason: resolveYoutubeManagerSafeFailureReason(error),
      headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
    })
  }
}

export async function handleAccountDisconnect({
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
  } catch (error) {
    logYoutubeManagerRouteFailure({
      request,
      error,
      operation: "disconnect-account",
    })
    sendError({ request,
response,
statusCode: 503,
code: "ACCOUNT_DISCONNECT_FAILED",
message: "The account could not be disconnected.",
reason: resolveYoutubeManagerSafeFailureReason(error),
headers })
  }
}
