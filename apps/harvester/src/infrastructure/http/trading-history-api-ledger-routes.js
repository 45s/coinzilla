import { sendApiError, sendJson } from "./trading-history-api-http.js"
import { logRequestFailure } from "./trading-history-api-failure-logging.js"

const LEDGER_ROUTE = "/api/v1/trading/ledger"
const LEDGER_SYNC_ROUTE = `${LEDGER_ROUTE}/sync`
const LEDGER_REBUILD_ROUTE = `${LEDGER_ROUTE}/rebuild`
const LEDGER_SYNC_STATUS_ROUTE = `${LEDGER_ROUTE}/sync-status`
const LEDGER_STORAGE_STATUS_ROUTE = `${LEDGER_ROUTE}/storage-status`

function resolveLedgerRoute({ request,
   url } = {}) {
  if (url.pathname === LEDGER_ROUTE && request.method === "GET") {
    return "snapshot"
  }
  if (url.pathname === LEDGER_SYNC_ROUTE && request.method === "POST") {
    return "synchronize"
  }
  if (url.pathname === LEDGER_REBUILD_ROUTE && request.method === "POST") {
    return "rebuild"
  }
  if (url.pathname === LEDGER_SYNC_STATUS_ROUTE && request.method === "GET") {
    return "status"
  }
  if (url.pathname === LEDGER_STORAGE_STATUS_ROUTE && request.method === "GET") {
    return "storage-status"
  }
  return null
}

async function executeLedgerStorageStatus({ ledger } = {}) {
  if (typeof ledger?.getStorageStatus === "function") {
    return ledger.getStorageStatus()
  }
  const configured = ledger?.available === false
    && !["LEDGER_STORES_DISABLED", "LEDGER_MONGODB_NOT_CONFIGURED"].includes(ledger.code)
  return {
    state: configured ? "unavailable" : "not_configured",
    configured,
    databaseName: null,
    checkedAt: new Date().toISOString(),
    latencyMs: null,
    collections: null,
    errorCode: ledger?.code ?? "LEDGER_REQUIRED_STORE_UNAVAILABLE",
  }
}

async function executeLedgerRoute({ route,
   ledger } = {}) {
  if (route === "snapshot") {
    return ledger.getSnapshot()
  }
  if (route === "synchronize") {
    return ledger.startSynchronization()
  }
  if (route === "rebuild") {
    return ledger.startSynchronization({ rebuild: true })
  }
  if (route === "storage-status") {
    return executeLedgerStorageStatus({ ledger })
  }
  return ledger.getSynchronizationStatuses()
}

export async function handleLedgerRequest({ request,
   response,
   url,
   ledger,
   logger } = {}) {
  const route = resolveLedgerRoute({
    request,
    url,
  })
  if (route === null) {
    return false
  }
  if (route !== "storage-status" && ledger?.available !== true) {
    sendApiError({
      response,
      status: 503,
      code: ledger?.code ?? "LEDGER_REQUIRED_STORE_UNAVAILABLE",
      message: "Ledger history is unavailable because no enabled SQLite or MongoDB store is ready.",
    })
    return true
  }
  try {
    const data = await executeLedgerRoute({
      route,
      ledger,
    })
    sendJson({
      response,
      status: ["synchronize", "rebuild"].includes(route) ? 202 : 200,
      body: {
        ok: true,
        data,
      },
    })
  } catch (error) {
    logRequestFailure({
      logger,
      error,
      operation: route,
      route: url.pathname,
      method: request.method,
    })
    sendApiError({
      response,
      status: 500,
      code: error?.code ?? "HARVESTER_LEDGER_REQUEST_FAILED",
      message: "Ledger request failed.",
    })
  }
  return true
}


export {
  LEDGER_ROUTE,
  LEDGER_SYNC_ROUTE,
  LEDGER_REBUILD_ROUTE,
  LEDGER_SYNC_STATUS_ROUTE,
  LEDGER_STORAGE_STATUS_ROUTE,
}
