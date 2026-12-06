const API_PREFIX = "/api/v1/scenario-runner"
const MAX_REQUEST_BYTES = 64 * 1024
function sendJson({ response,
   status,
   body }) {
  if (response.destroyed || response.writableEnded) {
    return
  }
  response.writeHead(status, {
    ...(response.scenarioRunnerOrigin
      ? {
        "Access-Control-Allow-Origin": response.scenarioRunnerOrigin,
        Vary: "Origin",
      }
      : {}),
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  })
  response.end(JSON.stringify(body))
}


function isAllowedBrowserOrigin({ request }) {
  const origin = request.headers?.origin
  if (origin === undefined) {
    return true
  }
  if (typeof origin !== "string" || origin.length > 512) {
    return false
  }
  try {
    const parsedOrigin = new URL(origin)
    return parsedOrigin.protocol === "http:" &&
      (parsedOrigin.hostname === "localhost" || parsedOrigin.hostname === "127.0.0.1") &&
      parsedOrigin.username === "" &&
      parsedOrigin.password === "" &&
      parsedOrigin.pathname === "/" &&
      parsedOrigin.search === "" &&
      parsedOrigin.hash === "" &&
      parsedOrigin.origin === origin
  } catch {
    return false
  }
}

function resolveErrorStatus({ error }) {
  const status = error?.status
  if (Number.isSafeInteger(status) && status >= 400 && status <= 599) {
    return status
  }
  return 500
}

function resolveErrorCode({ error,
   status }) {
  if (typeof error?.code === "string" && error.code.trim()) {
    return error.code
  }
  return status >= 500
    ? "SCENARIO_RUNNER_INTERNAL_ERROR"
    : "SCENARIO_RUNNER_REQUEST_INVALID"
}

function logScenarioRunnerFailure({ logger,
   error }) {
  try {
    logger?.error?.({
      message: "Scenario Runner API request failed",
      errorName: error?.name ?? "Error",
      errorCode: error?.code ?? "SCENARIO_RUNNER_INTERNAL_ERROR",
    })
  } catch {
    // Logging must not interrupt the API response.
  }
}

function resolveErrorMessage({ error,
   status }) {
  if (status >= 500) {
    return "Scenario Runner request failed."
  }
  if (error instanceof Error) {
    return error.message
  }
  return "Scenario Runner request is invalid."
}

function sendError({ response,
   status,
   code,
   message }) {
  sendJson({
    response,
    status,
    body: {
      ok: false,
      error: {
        code,
        message,
      },
    },
  })
}

async function readBody({ request }) {
  let size = 0
  const chunks = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_REQUEST_BYTES) {
      throw Object.assign(new Error("Request body exceeds the 64 KiB limit."), { status: 413 })
    }
    chunks.push(chunk)
  }
  if (!chunks.length) {
    return {}
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new TypeError()
    }
    return body
  } catch {
    throw Object.assign(new Error("Request body must be a JSON object."), { status: 400 })
  }
}

function resolveRunId({ pathname }) {
  const match = pathname.match(/^\/api\/v1\/scenario-runner\/runs\/([^/]+)(?:\/(?:cancel|replay))?$/)
  if (!match) {
    return null
  }
  try {
    const runId = decodeURIComponent(match[1])
    if (!runId || runId.trim() !== runId || runId.length > 256) {
      return null
    }
    return runId
  } catch {
    return null
  }
}

function handleOptions({ response }) {
  response.writeHead(204, {
    ...(response.scenarioRunnerOrigin
      ? {
        "Access-Control-Allow-Origin": response.scenarioRunnerOrigin,
        Vary: "Origin",
      }
      : {}),
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
  })
  response.end()
}

function handleCatalog({ response,
   catalog }) {
  sendJson({
    response,
    status: 200,
    body: {
      ok: true,
      data: catalog,
    },
  })
}

function handleHistory({ response,
   runner }) {
  sendJson({
    response,
    status: 200,
    body: {
      ok: true,
      data: runner.listRuns?.() ?? [],
    },
  })
}

async function handleSubmit({ request,
   response,
   runner }) {
  const body = await readBody({ request })
  const run = runner.submit(body)
  sendJson({
    response,
    status: run.status === "Blocked" ? 409 : 202,
    body: {
      ok: true,
      data: run,
    },
  })
}

function handleRunDetail({ response,
   runner,
   runId }) {
  const run = runner.getRun(runId)
  if (!run) {
    sendError({
      response,
      status: 404,
      code: "SCENARIO_RUN_NOT_FOUND",
      message: "Scenario run does not exist.",
    })
    return
  }
  sendJson({
    response,
    status: 200,
    body: {
      ok: true,
      data: run,
    },
  })
}

async function handleCancel({ response,
   runner,
   runId }) {
  const accepted = await runner.cancel(runId)
  sendJson({
    response,
    status: accepted ? 202 : 409,
    body: {
      ok: true,
      data: {
        runId,
        accepted,
      },
    },
  })
}

async function handleReplay({ response,
   runner,
   runId }) {
  if (typeof runner.replay !== "function") {
    sendError({
      response,
      status: 503,
      code: "SCENARIO_RUNNER_REPLAY_UNAVAILABLE",
      message: "Exact-revision replay is not configured.",
    })
    return
  }
  if (!runner.getRun(runId)) {
    sendError({
      response,
      status: 404,
      code: "SCENARIO_RUN_NOT_FOUND",
      message: "Scenario run does not exist.",
    })
    return
  }
  const replay = await runner.replay(runId)
  sendJson({
    response,
    status: replay.status === "Blocked" ? 409 : 202,
    body: {
      ok: true,
      data: replay,
    },
  })
}

function handleUnknownRoute({ response }) {
  sendError({
    response,
    status: 404,
    code: "SCENARIO_RUNNER_ROUTE_NOT_FOUND",
    message: "Scenario Runner resource not found.",
  })
}

function handleMethod({ request,
   pathname,
   response,
   runner,
   catalog }) {
  if (request.method === "GET" && pathname === `${API_PREFIX}/catalog`) {
    handleCatalog({
      response,
      catalog,
    })
    return true
  }
  if (request.method === "GET" && pathname === `${API_PREFIX}/runs`) {
    handleHistory({
      response,
      runner,
    })
    return true
  }
  return false
}

async function handleRunRoute({ request,
   response,
   pathname,
   runner }) {
  if (request.method === "POST" && pathname === `${API_PREFIX}/runs`) {
    await handleSubmit({
      request,
      response,
      runner,
    })
    return true
  }
  const runId = resolveRunId({ pathname })
  if (runId && request.method === "GET" && pathname.endsWith(runId)) {
    handleRunDetail({
      response,
      runner,
      runId,
    })
    return true
  }
  if (runId && request.method === "POST" && pathname.endsWith("/cancel")) {
    await handleCancel({
      response,
      runner,
      runId,
    })
    return true
  }
  if (runId && request.method === "POST" && pathname.endsWith("/replay")) {
    await handleReplay({
      response,
      runner,
      runId,
    })
    return true
  }
  return false
}


async function handleScenarioRunnerRoutes({ request,
   response,
   pathname,
   runner,
   catalog,
   logger }) {
  try {
    if (handleMethod({
      request,
      pathname,
      response,
      runner,
      catalog,
    })) {
      return true
    }
    if (await handleRunRoute({
      request,
      response,
      pathname,
      runner,
    })) {
      return true
    }
    handleUnknownRoute({ response })
  } catch (error) {
    const status = resolveErrorStatus({ error })
    if (status >= 500) {
      logScenarioRunnerFailure({
        logger,
        error,
      })
    }
    sendError({
      response,
      status,
      code: resolveErrorCode({
        error,
        status,
      }),
      message: resolveErrorMessage({
        error,
        status,
      }),
    })
  }
  return true
}

export async function handleScenarioRunnerRequest({
  request,
  response,
  pathname,
  runner,
  catalog = [],
  logger,
} = {}) {
  if (!pathname.startsWith(API_PREFIX)) {
    return false
  }
  if (!isAllowedBrowserOrigin({ request })) {
    sendError({
      response,
      status: 403,
      code: "SCENARIO_RUNNER_ORIGIN_FORBIDDEN",
      message: "Scenario Runner requests from this browser origin are not allowed.",
    })
    return true
  }
  if (typeof request.headers?.origin === "string") {
    response.scenarioRunnerOrigin = request.headers.origin
  }
  if (request.method === "OPTIONS") {
    handleOptions({ response })
    return true
  }
  if (!runner || typeof runner.submit !== "function" || typeof runner.getRun !== "function") {
    sendError({
      response,
      status: 503,
      code: "SCENARIO_RUNNER_UNAVAILABLE",
      message: "Scenario Runner is not configured.",
    })
    return true
  }
  return handleScenarioRunnerRoutes({
    request,
    response,
    pathname,
    runner,
    catalog,
    logger,
  })
}
