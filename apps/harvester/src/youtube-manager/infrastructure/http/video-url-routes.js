import { readApiJsonBody } from "./http-request-body.js"
import { corsHeaders, sendError, sendJson } from "./http-response.js"
import { requireMutationSession, resolveAuthenticatedSession } from "./http-security.js"
import {
  logYoutubeManagerRouteFailure,
  resolveYoutubeManagerSafeFailureReason,
} from "./log-youtube-manager-route-failure.js"

const VIDEO_URL_PATH = "/api/v1/youtube-manager/video-url"

function sendUnavailable({ request, response, allowedOrigins, error, operation }) {
  logYoutubeManagerRouteFailure({
    request,
    error,
    operation,
  })
  sendError({
    request,
    response,
    statusCode: 503,
    code: "SHARED_VIDEO_URL_UNAVAILABLE",
    message: "The shared video URL could not be accessed.",
    reason: resolveYoutubeManagerSafeFailureReason(error),
    headers: corsHeaders({
      origin: request.headers.origin,
      allowedOrigins,
    }),
  })
}

export async function handleSharedVideoUrlGet({
  request,
  response,
  resolveSession,
  getSharedVideoUrl,
  allowedOrigins,
}) {
  const session = await resolveAuthenticatedSession({
    request,
    response,
    resolveSession,
    allowedOrigins,
  })
  if (!session) {
    return
  }
  if (typeof getSharedVideoUrl !== "function") {
    sendError({
      request,
      response,
      statusCode: 503,
      code: "SHARED_VIDEO_URL_UNAVAILABLE",
      message: "The shared video URL is not configured.",
      headers: corsHeaders({
        origin: request.headers.origin,
        allowedOrigins,
      }),
    })
    return
  }
  try {
    const setting = await getSharedVideoUrl({
      ownerId: session.ownerId,
    })
    sendJson({
      request,
      response,
      statusCode: 200,
      headers: corsHeaders({
        origin: request.headers.origin,
        allowedOrigins,
      }),
      body: setting,
    })
  } catch (error) {
    sendUnavailable({
      request,
      response,
      allowedOrigins,
      error,
      operation: "read-shared-video-url",
    })
  }
}

function hasControlCharacters(value) {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0)
    return code < 32 || code === 127
  })
}

function isValidPayload(body) {
  return body
    && typeof body === "object"
    && !Array.isArray(body)
    && Object.keys(body).sort().join(",") === "expectedRevision,videoUrl"
    && typeof body.videoUrl === "string"
    && body.videoUrl.trim() === body.videoUrl
    && body.videoUrl.length <= 2_048
    && !hasControlCharacters(body.videoUrl)
    && Number.isSafeInteger(body.expectedRevision)
    && body.expectedRevision >= 0
}

function sendInvalidPayload({ request, response, allowedOrigins }) {
  sendError({
    request,
    response,
    statusCode: 400,
    code: "INVALID_SHARED_VIDEO_URL",
    message: "The shared video URL or revision is invalid.",
    headers: corsHeaders({
      origin: request.headers.origin,
      allowedOrigins,
    }),
  })
}

function sendRevisionConflict({ request, response, allowedOrigins }) {
  sendError({
    request,
    response,
    statusCode: 409,
    code: "VIDEO_URL_REVISION_CONFLICT",
    message: "The selected video changed in another browser. The latest shared value must be loaded before saving again.",
    headers: corsHeaders({
      origin: request.headers.origin,
      allowedOrigins,
    }),
  })
}

function sendNotConfigured({ request, response, allowedOrigins }) {
  sendError({
    request,
    response,
    statusCode: 503,
    code: "SHARED_VIDEO_URL_UNAVAILABLE",
    message: "The shared video URL is not configured.",
    headers: corsHeaders({
      origin: request.headers.origin,
      allowedOrigins,
    }),
  })
}

async function readValidPayload({ request, response, allowedOrigins }) {
  const body = await readApiJsonBody({
    request,
    response,
    allowedOrigins,
  })
  if (!body) {
    return null
  }
  if (!isValidPayload(body)) {
    sendInvalidPayload({
      request,
      response,
      allowedOrigins,
    })
    return null
  }
  return body
}

async function persistSharedVideoUrl({ session, body, setSharedVideoUrl }) {
  try {
    const setting = await setSharedVideoUrl({
      ownerId: session.ownerId,
      ...body,
    })
    return {
      setting,
      error: null,
    }
  } catch (error) {
    return {
      setting: null,
      error,
    }
  }
}

function sendPersistFailure({ request, response, allowedOrigins, error }) {
  if (error?.code === "VIDEO_URL_REVISION_CONFLICT") {
    sendRevisionConflict({
      request,
      response,
      allowedOrigins,
    })
    return
  }
  sendUnavailable({
    request,
    response,
    allowedOrigins,
    error,
    operation: "write-shared-video-url",
  })
}

function sendPersistedSetting({ request, response, allowedOrigins, setting }) {
  sendJson({
    request,
    response,
    statusCode: 200,
    headers: corsHeaders({
      origin: request.headers.origin,
      allowedOrigins,
    }),
    body: setting,
  })
}

export async function handleSharedVideoUrlPut({
  request,
  response,
  server,
  resolveSession,
  setSharedVideoUrl,
  allowedOrigins,
}) {
  const session = await requireMutationSession({
    request,
    response,
    server,
    resolveSession,
    allowedOrigins,
  })
  if (!session) {
    return
  }
  if (typeof setSharedVideoUrl !== "function") {
    sendNotConfigured({
      request,
      response,
      allowedOrigins,
    })
    return
  }
  const body = await readValidPayload({
    request,
    response,
    allowedOrigins,
  })
  if (!body) {
    return
  }
  const result = await persistSharedVideoUrl({
    session,
    body,
    setSharedVideoUrl,
  })
  if (result.error) {
    sendPersistFailure({
      request,
      response,
      allowedOrigins,
      error: result.error,
    })
    return
  }
  sendPersistedSetting({
    request,
    response,
    allowedOrigins,
    setting: result.setting,
  })
}

export async function handleSharedVideoUrlRoute({ context, pathname, handleMethodNotAllowed }) {
  if (pathname !== VIDEO_URL_PATH) {
    return false
  }
  const {
    request,
    response,
    server,
    resolveSession,
    getSharedVideoUrl,
    setSharedVideoUrl,
    allowedOrigins,
  } = context
  if (request.method === "GET" || request.method === "HEAD") {
    await handleSharedVideoUrlGet({
      request,
      response,
      resolveSession,
      getSharedVideoUrl,
      allowedOrigins,
    })
    return true
  }
  if (request.method === "PUT") {
    await handleSharedVideoUrlPut({
      request,
      response,
      server,
      resolveSession,
      setSharedVideoUrl,
      allowedOrigins,
    })
    return true
  }
  handleMethodNotAllowed({
    request,
    response,
    allowedOrigins,
    allow: "GET, HEAD, PUT, OPTIONS",
  })
  return true
}
