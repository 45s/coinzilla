import { readApiJsonBody } from "./http-request-body.js"
import { corsHeaders, sendError, sendJson } from "./http-response.js"
import { requireMutationSession, resolveAuthenticatedSession } from "./http-security.js"
import { logYoutubeManagerRouteFailure, resolveYoutubeManagerSafeFailureReason } from "./log-youtube-manager-route-failure.js"

const SAFE_USE_CASE_MESSAGES = Object.freeze({
  ACCOUNT_NOT_CONNECTED: "Select a connected YouTube account.",
  DRAFT_NOT_EDITABLE: "The draft was not found or can no longer be changed.",
  DRAFT_HAS_SUBMISSION: "This draft has a submission history and cannot be changed.",
  PUBLISHED_COMMENT_NOT_EDITABLE: "This YouTube comment is not available for editing.",
  DRAFT_NOT_READY: "Prepare the draft before submitting it.",
  SUBMISSION_NOT_RETRYABLE: "This draft already has a pending, uncertain or successful submission.",
  IDEMPOTENCY_CONFLICT: "This confirmation key has already been used.",
  CONFIRMATION_REQUIRED: "Confirm this individual comment before submitting it.",
  INVALID_VIDEO_URL: "A supported HTTPS YouTube video URL is required.",
  INVALID_COMMENT: "A comment must contain 1–10,000 non-whitespace characters.",
})

function sendUseCaseError({ request, response, error, allowedOrigins }) {
  logYoutubeManagerRouteFailure({
    request,
    error,
    operation: "draft-use-case",
  })
  const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code)
    ? error.code
    : "REQUEST_FAILED"
  const conflictCodes = new Set([
    "ACCOUNT_NOT_CONNECTED",
    "DRAFT_NOT_EDITABLE",
    "DRAFT_HAS_SUBMISSION",
    "PUBLISHED_COMMENT_NOT_EDITABLE",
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
    reason: conflictCodes.has(code)
      ? undefined
      : resolveYoutubeManagerSafeFailureReason(error),
    headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
  })
}

export async function handleDraftsList({ request, response, resolveSession, listDrafts, allowedOrigins }) {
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
  } catch (error) {
    logYoutubeManagerRouteFailure({
      request,
      error,
      operation: "list-drafts",
    })
    sendError({ request,
response,
statusCode: 503,
code: "DRAFTS_UNAVAILABLE",
message: "Draft data is temporarily unavailable.",
reason: resolveYoutubeManagerSafeFailureReason(error),
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }) })
  }
}

export async function handleDraftCreate({ request, response, server, resolveSession, createDraft, allowedOrigins }) {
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

export async function handleDraftUpdate({ request, response, server, resolveSession, updateDraft, draftId, allowedOrigins }) {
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

export async function handleDraftAction({ request, response, server, resolveSession, action, draftId, allowedOrigins }) {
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

export async function handleCommentSubmission({ request, response, server, resolveSession, submitComment, draftId, allowedOrigins }) {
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

function sendCommentEditingUnavailable({ request, response, allowedOrigins }) {
  sendError({
    request,
    response,
    statusCode: 503,
    code: "COMMENT_EDITING_UNAVAILABLE",
    message: "Published comment editing is not configured.",
    headers: corsHeaders({
      origin: request.headers.origin,
      allowedOrigins,
    }),
  })
}

async function readPublishedCommentBody({ request, response, allowedOrigins }) {
  const body = await readApiJsonBody({
    request,
    response,
    allowedOrigins,
  })
  if (!body) {return null}
  if (Object.keys(body).join(",") !== "body" || typeof body.body !== "string") {
    sendError({
      request,
      response,
      statusCode: 400,
      code: "INVALID_COMMENT",
      message: "A valid comment body is required.",
      headers: corsHeaders({
        origin: request.headers.origin,
        allowedOrigins,
      }),
    })
    return null
  }
  return body.body
}

export async function handlePublishedCommentUpdate({
  request,
  response,
  server,
  resolveSession,
  updatePublishedComment,
  submissionId,
  allowedOrigins,
}) {
  const session = await requireMutationSession({
    request,
    response,
    server,
    resolveSession,
    allowedOrigins,
  })
  if (!session) {return}
  if (typeof updatePublishedComment !== "function") {
    sendCommentEditingUnavailable({
      request,
      response,
      allowedOrigins,
    })
    return
  }
  const body = await readPublishedCommentBody({
    request,
    response,
    allowedOrigins,
  })
  if (body === null) {return}
  try {
    const comment = await updatePublishedComment({
      ownerId: session.ownerId,
      submissionId,
      body,
    })
    sendJson({
      request,
      response,
      statusCode: 200,
      headers: corsHeaders({
        origin: request.headers.origin,
        allowedOrigins,
      }),
      body: { comment },
    })
  } catch (error) {
    sendUseCaseError({
      request,
      response,
      error,
      allowedOrigins,
    })
  }
}

export async function handleSubmissionHistory({ request, response, resolveSession, listSubmissionHistory, allowedOrigins }) {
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
  } catch (error) {
    logYoutubeManagerRouteFailure({
      request,
      error,
      operation: "submission-history",
    })
    sendError({ request,
response,
statusCode: 503,
code: "SUBMISSIONS_UNAVAILABLE",
message: "Submission history is temporarily unavailable.",
reason: resolveYoutubeManagerSafeFailureReason(error),
headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }) })
  }
}
