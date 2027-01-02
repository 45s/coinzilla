import { isLocalSystemUiOrigin } from "../../infrastructure/http/is-local-system-ui-origin.js"

const MAX_BODY_BYTES = 16_384

function send({ response, status, body }) {
  if (response.destroyed || response.writableEnded) {
    return
  }
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  }
  if (response.tradingHistoryOrigin) {
    headers["access-control-allow-origin"] = response.tradingHistoryOrigin
    headers.vary = "Origin"
  }
  response.writeHead(status, headers)
  response.end(JSON.stringify(body))
}

function sendError({ response, status, code, message }) {
  send({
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

function safeError(error) {
  return {
    name: typeof error?.name === "string" ? error.name : "Error",
    code: typeof error?.code === "string"
      ? error.code
      : "TRADING_CONSOLE_REQUEST_FAILED",
    message: String(error?.message ?? "Trading console request failed").replace(
      /(api[_-]?key|api[_-]?secret|signature|secret)\s*[:=]\s*[^\s,;]+/gi,
      "$1=[REDACTED]",
    ),
  }
}

async function readBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) {
      throw Object.assign(new Error("Request body exceeds the allowed size"), {
        status: 413,
      })
    }
    chunks.push(chunk)
  }
  if (size === 0) {
    throw Object.assign(new Error("Request body is required"), { status: 400 })
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new TypeError("Expected JSON object")
    }
    return value
  } catch {
    throw Object.assign(new Error("Request body must be a valid JSON object"), {
      status: 400,
    })
  }
}

function handleOptions({ response }) {
  const headers = {
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "Content-Type",
    "access-control-max-age": "600",
  }
  if (response.tradingHistoryOrigin) {
    headers["access-control-allow-origin"] = response.tradingHistoryOrigin
    headers.vary = "Origin"
  }
  response.writeHead(204, headers)
  response.end()
}

function resolveRoute(pathname) {
  const match = pathname.match(
    /^\/api\/v1\/trading\/console\/([a-z0-9-]+)\/([a-z0-9-]+)\/(workspace|orders|reconcile|merge-preview|merge)$/,
  )
  if (!match) {
    return null
  }
  return {
    broker: match[1],
    marketType: match[2],
    operation: match[3],
  }
}

function requestedSymbol(request) {
  if (typeof request.url !== "string") {
    return undefined
  }
  return new URL(request.url, "http://127.0.0.1").searchParams.get("symbol") ?? undefined
}

function resolveMergeStatus(result) {
  if (result?.ok === true) {
    return 200
  }
  if (result?.mutationOutcome === "NOT_SENT") {
    return 409
  }
  return 502
}

async function dispatchMergePreview({ response, input, tradingConsole }) {
  if (typeof tradingConsole.previewMergeOrders !== "function") {
    sendError({
      response,
      status: 501,
      code: "NOT_IMPLEMENTED",
      message: "This broker and market adapter does not expose authoritative manual-order merge reads.",
    })
    return
  }
  try {
    const result = await tradingConsole.previewMergeOrders({
      sourceOrderIds: input?.sourceOrderIds,
      ...(typeof input?.symbol === "string" ? { symbol: input.symbol } : {}),
      ...(typeof input?.providerInstanceId === "string" ? { providerInstanceId: input.providerInstanceId } : {}),
      ...(typeof input?.accountId === "string" ? { accountId: input.accountId } : {}),
      ...(typeof input?.environment === "string" ? { environment: input.environment } : {}),
    })
    send({
      response,
      status: result?.ok === true ? 200 : 409,
      body: result,
    })
  } catch (error) {
    sendError({
      response,
      status: 503,
      code: "TRADING_CONSOLE_MERGE_PREVIEW_FAILED",
      message: safeError(error).message,
    })
  }
}

async function dispatchMerge({
      response,
      input,
      tradingConsole,
    }) {
  if (input?.confirmation !== "MERGE SELECTED ORDERS") {
    sendError({
      response,
      status: 400,
      code: "TRADING_CONSOLE_MERGE_CONFIRMATION_REQUIRED",
      message: "Explicitly confirm the order merge before cancellation begins.",
    })
    return
  }
  if (typeof tradingConsole.mergeOrders !== "function") {
    sendError({
      response,
      status: 501,
      code: "NOT_IMPLEMENTED",
      message: "This broker and market adapter does not expose the required verified merge capability.",
    })
    return
  }
  try {
    const result = await tradingConsole.mergeOrders({
      sourceOrderIds: input?.sourceOrderIds,
      ...(typeof input?.symbol === "string" ? { symbol: input.symbol } : {}),
      ...(typeof input?.providerInstanceId === "string" ? { providerInstanceId: input.providerInstanceId } : {}),
      ...(typeof input?.accountId === "string" ? { accountId: input.accountId } : {}),
      ...(typeof input?.environment === "string" ? { environment: input.environment } : {}),
      confirmation: input?.confirmation,
    })
    send({
      response,
      status: resolveMergeStatus(result),
      body: result,
    })
  } catch (error) {
    sendUnknownOrderOutcome({
      response,
      error,
    })
  }
}

async function dispatchWorkspace({ request, response, tradingConsole }) {
  const result = await tradingConsole.getWorkspace({
    symbol: requestedSymbol(request),
  })
  send({
    response,
    status: result?.ok === true ? 200 : 503,
    body: result,
  })
}

async function dispatchReconciliation({ response, input, tradingConsole }) {
  const result = await tradingConsole.reconcile({
    symbol: input?.symbol,
  })
  send({
    response,
    status: result?.ok === true ? 200 : 409,
    body: result,
  })
}

function resolveOperationHandler({ operation, method }) {
  const handlers = {
    "GET:workspace": dispatchWorkspace,
    "POST:reconcile": dispatchReconciliation,
    "POST:merge-preview": dispatchMergePreview,
    "POST:merge": dispatchMerge,
    "POST:orders": dispatchOrder,
  }
  return handlers[`${method}:${operation}`]
}

async function dispatchOperation({ request, response, operation, input, tradingConsole }) {
  const handler = resolveOperationHandler({
    operation,
    method: request.method,
  })
  if (handler) {
    await handler({
      request,
      response,
      input,
      tradingConsole,
    })
    return
  }
  sendError({
    response,
    status: 405,
    code: "TRADING_CONSOLE_METHOD_NOT_ALLOWED",
    message: "Unsupported trading console method.",
  })
}

function removeConfirmation(input) {
  const order = { ...input }
  delete order.confirmation
  return order
}

function resolveOrderStatus(result) {
  if (result?.ok === true) {
    return 200
  }
  return result?.mutationOutcome === "NOT_SENT" ? 409 : 502
}

function createOrderResponse(result) {
  return {
    ok: result?.ok === true,
    data: result?.data ?? null,
    mutationOutcome: result?.mutationOutcome
      ?? (result?.ok === true ? "CONFIRMED" : "UNKNOWN"),
    orderOutcome: result?.orderOutcome
      ?? (result?.ok === true ? "ACCEPTED" : "UNKNOWN"),
    errors: (result?.errors ?? []).map(safeError),
  }
}

function sendUnknownOrderOutcome({
      response,
      error,
    }) {
  send({
    response,
    status: 502,
    body: {
      ok: false,
      mutationOutcome: "UNKNOWN",
      orderOutcome: "UNKNOWN",
      error: safeError(error),
    },
  })
}

async function dispatchOrder({ response, input, tradingConsole }) {
  if (input?.confirmation !== "PLACE LIVE ORDER") {
    sendError({
      response,
      status: 400,
      code: "TRADING_CONSOLE_CONFIRMATION_REQUIRED",
      message: "Explicitly confirm the live order before submission.",
    })
    return
  }
  try {
    const result = await tradingConsole.placeOrder(removeConfirmation(input))
    send({
      response,
      status: resolveOrderStatus(result),
      body: createOrderResponse(result),
    })
  } catch (error) {
    sendUnknownOrderOutcome({
      response,
      error,
    })
  }
}

function rejectOrigin({
    request,
    response,
  }) {
  if (isLocalSystemUiOrigin(request.headers.origin)) {
    return false
  }
  if (request.method === "POST") {
    request.resume()
  }
  sendError({
    response,
    status: 403,
    code: "LOCAL_DASHBOARD_ORIGIN_REQUIRED",
    message: "A local System UI origin is required.",
  })
  return true
}

async function readRequestInput({
    request,
    response,
  }) {
  if (request.method !== "POST") {
    return undefined
  }
  try {
    return await readBody(request)
  } catch (error) {
    send({
      response,
      status: error.status ?? 400,
      body: {
        ok: false,
        error: safeError(error),
      },
    })
    return null
  }
}

function rejectUnavailableConsole({
    response,
    route,
    tradingConsole,
  }) {
  if (tradingConsole?.available) {
    return false
  }
  const status = tradingConsole?.getStatus?.() ?? { available: false }
  sendError({
    response,
    status: 503,
    code: "TRADING_CONSOLE_UNAVAILABLE",
    message: status.reason
      ?? `No trading console is configured for ${route.broker} ${route.marketType}.`,
  })
  return true
}

export async function handleTradingConsoleRequest({
  request,
  response,
  pathname,
  tradingConsoles,
} = {}) {
  const route = resolveRoute(pathname)
  if (!route) {
    return false
  }
  if (request.method === "OPTIONS") {
    handleOptions({ response })
    return true
  }
  if (rejectOrigin({
    request,
    response,
  })) {
    return true
  }
  const input = await readRequestInput({
    request,
    response,
  })
  if (request.method === "POST" && input === null) {
    return true
  }
  const tradingConsole = tradingConsoles?.[`${route.broker}:${route.marketType}`]
  if (rejectUnavailableConsole({
    response,
    route,
    tradingConsole,
  })) {
    return true
  }
  await dispatchOperation({
    request,
    response,
    operation: route.operation,
    input,
    tradingConsole,
  })
  return true
}
