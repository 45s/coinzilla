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


function resolveWorkspaceRoute({ pathname }) {
  const match = pathname.match(/^\/api\/v1\/scenario-runner\/(graphs|profiles|sessions)(?:\/([^/]+))?(?:\/(steps|reset|cancel))?$/)
  if (!match) {
    return null
  }
  let resourceId = null
  if (match[2] !== undefined) {
    try {
      resourceId = decodeURIComponent(match[2])
    } catch {
      throw Object.assign(new Error("Scenario workspace resource identity is invalid."), { status: 400 })
    }
    if (!resourceId || resourceId.trim() !== resourceId || resourceId.length > 256) {
      throw Object.assign(new Error("Scenario workspace resource identity is invalid."), { status: 400 })
    }
  }
  return {
    resource: match[1],
    resourceId,
    action: match[3] ?? null,
  }
}

function requireWorkspace({ workspace }) {
  const requiredOperations = [
    "listGraphs",
    "getGraph",
    "saveGraph",
    "deleteGraph",
    "listProfiles",
    "getProfile",
    "saveProfile",
    "deleteProfile",
    "listSessions",
    "createSession",
    "createSessionFromProfile",
    "getSession",
    "stepSession",
    "resetSession",
    "cancelSession",
    "deleteSession",
  ]
  if (!workspace || requiredOperations.some((operation) =>
    typeof workspace[operation] !== "function")) {
    throw Object.assign(new Error("Persistent DSR workspace is not configured."), {
      status: 503,
      code: "SCENARIO_WORKSPACE_UNAVAILABLE",
    })
  }
}

async function handleGraphCollectionRoute({ request, response, workspace }) {
  if (request.method === "GET") {
    sendJson({
      response,
      status: 200,
      body: {
        ok: true,
        data: await workspace.listGraphs(),
      },
    })
    return true
  }
  if (request.method === "POST") {
    const graph = await workspace.saveGraph(await readBody({ request }))
    sendJson({
      response,
      status: 201,
      body: {
        ok: true,
        data: graph,
      },
    })
    return true
  }
  return false
}

async function handleGraphDetailRoute({ request, response, workspace, resourceId }) {
  if (request.method === "GET") {
    sendJson({
      response,
      status: 200,
      body: {
        ok: true,
        data: await workspace.getGraph({ graphId: resourceId }),
      },
    })
    return true
  }
  if (request.method === "PUT") {
    const graph = await workspace.saveGraph({
      ...await readBody({ request }),
      graphId: resourceId,
    })
    sendJson({
      response,
      status: 200,
      body: {
        ok: true,
        data: graph,
      },
    })
    return true
  }
  if (request.method !== "DELETE") {
    return false
  }
  await workspace.deleteGraph({ graphId: resourceId })
  sendJson({
    response,
    status: 200,
    body: {
      ok: true,
      data: {
        graphId: resourceId,
        deleted: true,
      },
    },
  })
  return true
}

async function handleProfileCollectionRoute({ request,
   response,
   workspace }) {
  if (request.method === "GET") {
    sendJson({
      response,
      status: 200,
      body: {
        ok: true,
        data: await workspace.listProfiles(),
      },
    })
    return true
  }
  if (request.method === "POST") {
    const profile = await workspace.saveProfile(await readBody({ request }))
    sendJson({
      response,
      status: 201,
      body: {
        ok: true,
        data: profile,
      },
    })
    return true
  }
  return false
}

async function handleProfileDetailRoute({ request,
   response,
   workspace,
   resourceId }) {
  if (request.method === "GET") {
    sendJson({
      response,
      status: 200,
      body: {
        ok: true,
        data: await workspace.getProfile({ profileId: resourceId }),
      },
    })
    return true
  }
  if (request.method === "PUT") {
    const profile = await workspace.saveProfile({
      ...await readBody({ request }),
      profileId: resourceId,
    })
    sendJson({
      response,
      status: 200,
      body: {
        ok: true,
        data: profile,
      },
    })
    return true
  }
  if (request.method !== "DELETE") {
    return false
  }
  await workspace.deleteProfile({ profileId: resourceId })
  sendJson({
    response,
    status: 200,
    body: {
      ok: true,
      data: {
        profileId: resourceId,
        deleted: true,
      },
    },
  })
  return true
}

async function handleSessionCollectionRoute({ request,
   response,
   workspace }) {
  if (request.method === "GET") {
    sendJson({
      response,
      status: 200,
      body: { ok: true,
         data: await workspace.listSessions() },
    })
    return true
  }
  if (request.method === "POST") {
    const session = await workspace.createSession(await readBody({ request }))
    sendJson({
      response,
      status: 201,
      body: { ok: true,
         data: session },
    })
    return true
  }
  return false
}

async function handleCreateSessionFromProfile({ request,
   response,
   workspace }) {
  const { profileId } = await readBody({ request })
  const session = await workspace.createSessionFromProfile({ profileId })
  sendJson({
    response,
    status: 201,
    body: { ok: true,
       data: session },
  })
  return true
}

async function handleSessionDetailRoute({ request,
   response,
   workspace,
   resourceId,
   action }) {
  if (request.method === "DELETE" && action === null) {
    await workspace.deleteSession({ sessionId: resourceId })
    sendJson({
      response,
      status: 200,
      body: { ok: true,
         data: { sessionId: resourceId,
         deleted: true } },
    })
    return true
  }
  if (request.method === "GET" && action === null) {
    sendJson({
      response,
      status: 200,
      body: { ok: true,
         data: await workspace.getSession({ sessionId: resourceId }) },
    })
    return true
  }
  if (request.method !== "POST") {
    return false
  }
  let data
  if (action === "steps") {
    data = await workspace.stepSession({
      ...await readBody({ request }),
      sessionId: resourceId,
    })
  } else if (action === "reset") {
    data = await workspace.resetSession({ sessionId: resourceId })
  } else if (action === "cancel") {
    data = await workspace.cancelSession({ sessionId: resourceId })
  } else {
    return false
  }
  sendJson({
    response,
    status: 200,
    body: { ok: true,
       data },
  })
  return true
}

async function handleWorkspaceRoute({ request,
   response,
   pathname,
   workspace }) {
  const route = resolveWorkspaceRoute({ pathname })
  if (!route) {
    return false
  }
  requireWorkspace({ workspace })
  const routeArguments = { request,
     response,
     workspace }
  if (route.resource === "sessions" &&
      route.resourceId === "from-profile" &&
      route.action === null &&
      request.method === "POST") {
    return handleCreateSessionFromProfile(routeArguments)
  }
  const resourceHandlers = {
    graphs: {
      collection: handleGraphCollectionRoute,
      detail: handleGraphDetailRoute,
    },
    profiles: {
      collection: handleProfileCollectionRoute,
      detail: handleProfileDetailRoute,
    },
    sessions: {
      collection: handleSessionCollectionRoute,
      detail: handleSessionDetailRoute,
    },
  }
  const handlers = resourceHandlers[route.resource]
  if (!handlers || (route.resource !== "sessions" && route.action !== null)) {
    return false
  }
  const handler = route.resourceId === null ? handlers.collection : handlers.detail
  return handler({
    ...routeArguments,
    resourceId: route.resourceId,
    action: route.action,
  })
}

async function handleScenarioRunnerRoutes({ request,
   response,
   pathname,
   runner,
   catalog,
   workspace,
   logger }) {
  try {
    if (await handleWorkspaceRoute({ request,
       response,
       pathname,
       workspace })) {
      return true
    }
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
  workspace,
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
    workspace,
    logger,
  })
}
