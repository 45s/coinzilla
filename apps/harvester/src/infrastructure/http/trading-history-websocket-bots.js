import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"

const SCENARIO_RUN_UPDATED_EVENT = "scenario-run.updated"
const BOTS_OPERATOR_ACTOR = Object.freeze({
  id: "local-dashboard",
  roles: Object.freeze(["trading-operator"]),
})
const BOTS_UPDATE_EVENTS = Object.freeze([
  HARVESTER_EVENT_NAMES.OPERATOR_BUY_CONTROL_COMPLETED,
  HARVESTER_EVENT_NAMES.PROCESS_STARTED,
  HARVESTER_EVENT_NAMES.STARTED,
  HARVESTER_EVENT_NAMES.STARTUP_FAILED,
  HARVESTER_EVENT_NAMES.STOPPED,
  HARVESTER_EVENT_NAMES.CONFIG_VALIDATED,
  HARVESTER_EVENT_NAMES.BROKER_CONNECTED,
  HARVESTER_EVENT_NAMES.BROKER_CONNECTION_FAILED,
  HARVESTER_EVENT_NAMES.BROKER_DISCONNECTED,
  HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED,
  HARVESTER_EVENT_NAMES.BROKER_SUBSCRIPTION_ESTABLISHED,
  HARVESTER_EVENT_NAMES.BROKER_SUBSCRIPTION_FAILED,
  HARVESTER_EVENT_NAMES.USER_DATA_READINESS_CHANGED,
  HARVESTER_EVENT_NAMES.MARKET_TRADING_RULES_CAPTURED,
  HARVESTER_EVENT_NAMES.FILL_APPLIED,
  HARVESTER_EVENT_NAMES.EXECUTION_ACCOUNTING_FAILED,
  HARVESTER_EVENT_NAMES.EXECUTION_UNOWNED_ORDER,
  HARVESTER_EVENT_NAMES.EXECUTION_INVALID_FILL,
  HARVESTER_EVENT_NAMES.EXECUTION_DUPLICATE_FILL,
  HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_COMPLETED,
  HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_NOT_COMPLETED,
  "account.snapshot_captured",
  "account.open_orders_captured",
])

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isValidStatusSnapshot(data) {
  return isRecord(data)
    && Number.isSafeInteger(data.observedAt)
    && typeof data.runtimeState === "string"
    && typeof data.tradingEnabled === "boolean"
    && isRecord(data.userData)
    && typeof data.userData.ready === "boolean"
    && isRecord(data.readiness)
    && typeof data.readiness.state === "string"
    && Array.isArray(data.readiness.blockers)
    && isRecord(data.markets)
    && Number.isSafeInteger(data.markets.configured)
    && Number.isSafeInteger(data.markets.enabled)
    && Number.isSafeInteger(data.markets.blocked)
}

function isValidMarketsSnapshot(data) {
  if (!isRecord(data) || !Number.isSafeInteger(data.observedAt)
    || typeof data.tradingEnabled !== "boolean"
    || typeof data.userDataReady !== "boolean"
    || typeof data.userDataStatus !== "string"
    || !Array.isArray(data.markets)) {
    return false
  }
  return data.markets.every((market) => isRecord(market)
    && typeof market.symbol === "string"
    && typeof market.enabled === "boolean"
    && typeof market.readiness === "string"
    && Array.isArray(market.blockers)
    && (market.operatorBuysPaused === undefined || typeof market.operatorBuysPaused === "boolean")
    && (market.latestPrice === undefined || market.latestPrice === null || typeof market.latestPrice === "string")
    && (market.priceFresh === undefined || market.priceFresh === null || typeof market.priceFresh === "boolean"))
}

function isValidPositionSnapshot(position) {
  if (!isRecord(position)
    || typeof position.symbol !== "string"
    || typeof position.activeQuantity !== "string"
    || typeof position.investedQuote !== "string") {
    return false
  }
  if (position.recovery === null) {
    return true
  }
  for (const field of ["freeQuantity", "totalQuantity", "quoteNetCashFlow"]) {
    if (position[field] !== undefined && position[field] !== null && typeof position[field] !== "string") {
      return false
    }
  }
  return isRecord(position.recovery)
    && typeof position.recovery.buyCost === "string"
    && typeof position.recovery.netSellProceeds === "string"
    && typeof position.recovery.outstandingRecoveryAmount === "string"
    && typeof position.recovery.realizedNetProfit === "string"
}

function isValidPortfolioSnapshot(data) {
  if (!isRecord(data) || !Number.isSafeInteger(data.observedAt) || !Array.isArray(data.positions)) {
    return false
  }
  return data.positions.every(isValidPositionSnapshot)
}

function isValidOperatorResourceData({ method, data } = {}) {
  if (method === "getStatus") {
    return isValidStatusSnapshot(data)
  }
  if (method === "getMarkets") {
    return isValidMarketsSnapshot(data)
  }
  if (method === "getPositions") {
    return isValidPortfolioSnapshot(data)
  }
  return false
}

function serializeOperatorQuery({ result, method } = {}) {
  if (result?.ok === true && isValidOperatorResourceData({
    method,
    data: result.data,
  })) {
    return {
      ok: true,
      data: result.data,
    }
  }
  const [error] = result?.errors ?? []
  const { code: errorCode } = error ?? {}
  let code = "HARVESTER_OPERATOR_SNAPSHOT_UNAVAILABLE"
  if (result?.ok === true) {
    code = "HARVESTER_OPERATOR_SNAPSHOT_INVALID"
  } else if (typeof errorCode === "string") {
    code = errorCode
  }
  return {
    ok: false,
    error: {
      code,
      message: "Harvester operator snapshot is unavailable.",
    },
  }
}

async function readOperatorResource({ operator, method } = {}) {
  if (typeof operator?.[method] !== "function") {
    return {
      ok: false,
      error: {
        code: "HARVESTER_OPERATOR_QUERY_NOT_FOUND",
        message: "Harvester operator snapshot is unavailable.",
      },
    }
  }
  try {
    return serializeOperatorQuery({
      result: await operator[method]({
        actor: BOTS_OPERATOR_ACTOR,
      }),
      method,
    })
  } catch {
    return {
      ok: false,
      error: {
        code: "HARVESTER_OPERATOR_SNAPSHOT_READ_FAILED",
        message: "Harvester operator snapshot is unavailable.",
      },
    }
  }
}

async function createBotsSnapshotMessage({ operator, revision, type } = {}) {
  const [status, markets, portfolio] = await Promise.all([
    readOperatorResource({
      operator,
      method: "getStatus",
    }),
    readOperatorResource({
      operator,
      method: "getMarkets",
    }),
    readOperatorResource({
      operator,
      method: "getPositions",
    }),
  ])
  const data = {
    status,
    markets,
    portfolio,
  }
  const complete = status.ok && markets.ok && portfolio.ok
  let messageType = type
  if (!complete) {
    if (type === "bots.snapshot") {
      messageType = "bots.snapshot.unavailable"
    } else {
      messageType = "bots.state.updated.unavailable"
    }
  }
  return {
    type: messageType,
    version: 1,
    revision,
    observedAt: new Date().toISOString(),
    data,
  }
}

function broadcastBotsSnapshot({ clients, message, sendJson } = {}) {
  for (const client of clients) {
    sendJson({
      client,
      message,
    })
  }
}

export function createBotsSnapshotCoordinator({ operator, clients, sendJson } = {}) {
  let requestedRevision = 0
  let publishedRevision = 0
  let requestedType = "bots.snapshot"
  let reading = false

  async function drainSnapshots() {
    if (reading || clients.size === 0) {
      return
    }
    reading = true
    try {
      while (clients.size > 0 && publishedRevision < requestedRevision) {
        const revision = requestedRevision
        const type = requestedType
        const message = await createBotsSnapshotMessage({
          operator,
          revision,
          type,
        })
        broadcastBotsSnapshot({
          clients,
          message,
          sendJson,
        })
        publishedRevision = revision
      }
    } finally {
      reading = false
      if (clients.size > 0 && publishedRevision < requestedRevision) {
        void drainSnapshots()
      }
    }
  }

  function requestSnapshot({ type = "bots.state.updated" } = {}) {
    requestedRevision += 1
    requestedType = type
    void drainSnapshots()
  }

  return Object.freeze({
    requestSnapshot,
  })
}

export function subscribeToBotsUpdates({ eventBus, requestSnapshot } = {}) {
  const subscriptions = []
  try {
    for (const name of BOTS_UPDATE_EVENTS) {
      const result = eventBus.subscribe({
        name,
        handler: () => requestSnapshot(),
      })
      if (result?.ok !== true || typeof result.subscription?.unsubscribe !== "function") {
        throw new TypeError("Trading-history WebSocket could not subscribe to Harvester Bots updates.")
      }
      subscriptions.push(result.subscription)
    }
  } catch (error) {
    for (const subscription of subscriptions) {
      subscription.unsubscribe()
    }
    throw error
  }
  return subscriptions
}

export function subscribeToScenarioRunnerUpdates({ eventBus, clients, sendJson } = {}) {
  if (!eventBus || typeof eventBus.subscribe !== "function") {
    return null
  }
  const result = eventBus.subscribe({
    name: SCENARIO_RUN_UPDATED_EVENT,
    handler: (event) => {
      for (const client of clients) {
        sendJson({
          client,
          message: {
            type: "scenario-runner.update",
            data: event.data,
          },
        })
      }
    },
  })
  if (result?.ok !== true || typeof result.subscription?.unsubscribe !== "function") {
    throw new TypeError("Scenario Runner WebSocket subscription could not be established.")
  }
  return result.subscription
}
