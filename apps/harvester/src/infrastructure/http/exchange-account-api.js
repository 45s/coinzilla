const ROUTE = "/api/v1/exchanges/accounts"

function sendJson({ response, status, body } = {}) {
  if (response.destroyed || response.writableEnded) {
    return
  }
  const headers = {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  }
  if (response.tradingHistoryOrigin) {
    headers["Access-Control-Allow-Origin"] = response.tradingHistoryOrigin
    headers.Vary = "Origin"
  }
  response.writeHead(status, headers)
  response.end(JSON.stringify(body))
}

function sendFailure({ response, status, code, message } = {}) {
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

function resolveAccount({ exchangeAccounts, providerInstanceId } = {}) {
  return exchangeAccounts.find((account) => account.providerInstanceId === providerInstanceId)
}

function serializeAccountSnapshot(snapshot) {
  return {
    sourceTime: snapshot.sourceTime,
    balances: snapshot.balances.map((balance) => balance?.value ?? balance),
  }
}

function serializeOpenOrders(orders) {
  if (!Array.isArray(orders)) {
    return []
  }
  return orders.map((order) => order?.value ?? order)
}

function mapAccountMetadata(account) {
  return {
    providerInstanceId: account.providerInstanceId,
    providerType: account.providerType,
    accountId: account.accountId,
    environment: account.environment,
    connected: account.connected === true,
  }
}

function sendInvalidProviderId({ response } = {}) {
  sendFailure({
    response,
    status: 400,
    code: "HARVESTER_EXCHANGE_PROVIDER_ID_INVALID",
    message: "The provider account identifier is invalid.",
  })
}

function resolveProviderInstanceId({ pathname, response, suffix = "" } = {}) {
  let providerInstanceId
  try {
    const encodedId = pathname.slice(ROUTE.length + 1, suffix ? -suffix.length : undefined)
    providerInstanceId = decodeURIComponent(encodedId)
  } catch {
    sendInvalidProviderId({ response })
    return null
  }
  if (!providerInstanceId || providerInstanceId.includes("/")) {
    sendInvalidProviderId({ response })
    return null
  }
  return providerInstanceId
}

function handleExchangeAccountListRequest({ response, exchangeAccounts } = {}) {
  sendJson({
    response,
    status: 200,
    body: {
      ok: true,
      data: exchangeAccounts.map(mapAccountMetadata),
    },
  })
}

function sendAccountReadFailure({ response } = {}) {
  sendFailure({
    response,
    status: 502,
    code: "HARVESTER_EXCHANGE_ACCOUNT_READ_FAILED",
    message: "Harvester could not retrieve the current account snapshot.",
  })
}

async function handleExchangeAccountPositionsRequest({ request, response, account } = {}) {
  if (typeof account.readPositions !== "function") {
    sendFailure({
      response,
      status: 503,
      code: "HARVESTER_EXCHANGE_POSITION_HISTORY_UNAVAILABLE",
      message: "Execution-derived position history is unavailable for this provider account.",
    })
    return
  }
  try {
    const forceRefresh = typeof request.url === "string"
      && new URL(request.url, "http://127.0.0.1").searchParams.get("refresh") === "true"
    const positions = await account.readPositions({ forceRefresh })
    sendJson({
      response,
      status: 200,
      body: {
        ok: true,
        data: positions,
      },
    })
  } catch {
    sendFailure({
      response,
      status: 502,
      code: "HARVESTER_EXCHANGE_POSITION_HISTORY_FAILED",
      message: "Harvester could not retrieve execution-derived position history.",
    })
  }
}

async function handleExchangeAccountDetailRequest({ response, account } = {}) {
  try {
    const [snapshot, openOrders] = await Promise.all([
      account.readAccountSnapshot(),
      account.readOpenOrders(),
    ])
    if (snapshot?.ok !== true || openOrders?.ok !== true) {
      sendAccountReadFailure({ response })
      return
    }
    sendJson({
      response,
      status: 200,
      body: {
        ok: true,
        data: {
          ...mapAccountMetadata(account),
          accountSnapshot: serializeAccountSnapshot(snapshot.data),
          openOrders: serializeOpenOrders(openOrders.data),
          observedAt: new Date().toISOString(),
        },
      },
    })
  } catch {
    sendAccountReadFailure({ response })
  }
}

async function handleExchangeAccountResourceRequest({ request, pathname, response, exchangeAccounts } = {}) {
  const positionsSuffix = "/positions"
  const isPositionsRequest = pathname.endsWith(positionsSuffix)
  const providerInstanceId = resolveProviderInstanceId({
    pathname,
    response,
    suffix: isPositionsRequest ? positionsSuffix : "",
  })
  if (providerInstanceId === null) {
    return true
  }
  const account = resolveAccount({
    exchangeAccounts,
    providerInstanceId,
  })
  if (!account) {
    sendFailure({
      response,
      status: 404,
      code: "HARVESTER_EXCHANGE_PROVIDER_NOT_FOUND",
      message: "This provider account is not active in Harvester.",
    })
    return true
  }
  if (isPositionsRequest) {
    await handleExchangeAccountPositionsRequest({
      request,
      response,
      account,
    })
  } else {
    await handleExchangeAccountDetailRequest({
      response,
      account,
    })
  }
  return true
}

/**
 * Read-only API over already-started Harvester provider runtimes.
 * It never constructs a broker, opens an exchange connection, or accepts mutations.
 */
export async function handleExchangeAccountRequest({
  request,
  response,
  pathname,
  exchangeAccounts = [],
} = {}) {
  if (pathname !== ROUTE && !pathname.startsWith(`${ROUTE}/`)) {
    return false
  }
  if (request.method !== "GET") {
    sendFailure({
      response,
      status: 405,
      code: "HARVESTER_EXCHANGE_METHOD_NOT_ALLOWED",
      message: "Exchange account monitoring supports GET requests only.",
    })
    return true
  }
  if (pathname === ROUTE) {
    handleExchangeAccountListRequest({
      response,
      exchangeAccounts,
    })
    return true
  }
  return handleExchangeAccountResourceRequest({
    request,
    pathname,
    response,
    exchangeAccounts,
  })
}
