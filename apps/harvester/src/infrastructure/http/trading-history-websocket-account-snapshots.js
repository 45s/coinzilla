import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"

const ACCOUNT_UPDATE_EVENTS = Object.freeze([
  HARVESTER_EVENT_NAMES.ACCOUNT_SNAPSHOT_CAPTURED,
  HARVESTER_EVENT_NAMES.ACCOUNT_OPEN_ORDERS_CAPTURED,
  HARVESTER_EVENT_NAMES.ORDER_SUBMITTED,
  HARVESTER_EVENT_NAMES.ORDER_UPDATED,
  HARVESTER_EVENT_NAMES.ORDER_CANCELLED,
  HARVESTER_EVENT_NAMES.FILL_APPLIED,
])

function serializeAccountSnapshot(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.balances)) {
    return null
  }
  return {
    sourceTime: snapshot.sourceTime ?? null,
    balances: snapshot.balances.map((balance) => balance?.value ?? balance),
  }
}

function serializeOpenOrders(orders) {
  if (!Array.isArray(orders)) {
    return null
  }
  return orders.map((order) => order?.value ?? order)
}

function resolveSnapshotRead({ result, serializer, key, errors, errorMessage } = {}) {
  if (result.status === "fulfilled" && result.value?.ok === true) {
    try {
      const serialized = serializer(result.value.data)
      if (serialized !== null) {
        return serialized
      }
    } catch {
      errors[key] = errorMessage
      return null
    }
  }
  errors[key] = errorMessage
  return null
}

/**
 * Read one provider independently so failures cannot hide other account snapshots.
 */
async function createExchangeAccountSnapshot({ account } = {}) {
  const results = await Promise.allSettled([
    Promise.resolve().then(() => account.readAccountSnapshot()),
    Promise.resolve().then(() => account.readOpenOrders()),
  ])
  const errors = {}
  const accountSnapshot = resolveSnapshotRead({
    result: results[0],
    serializer: serializeAccountSnapshot,
    key: "accountSnapshot",
    errors,
    errorMessage: "Account snapshot is unavailable.",
  })
  const openOrders = resolveSnapshotRead({
    result: results[1],
    serializer: serializeOpenOrders,
    key: "openOrders",
    errors,
    errorMessage: "Open orders are unavailable.",
  })
  return {
    providerInstanceId: account.providerInstanceId,
    providerType: account.providerType,
    accountId: account.accountId,
    environment: account.environment,
    connected: account.connected === true,
    accountSnapshot,
    openOrders,
    errors,
  }
}

async function createExchangeAccountsSnapshot({ exchangeAccounts } = {}) {
  return Promise.all(exchangeAccounts.map((account) => createExchangeAccountSnapshot({ account })))
}

function createExchangeAccountsMessage({ accounts, type } = {}) {
  return {
    type,
    observedAt: new Date().toISOString(),
    accounts,
  }
}

export function sendInitialExchangeAccountSnapshot({ client, exchangeAccounts, sendJson, closeClient } = {}) {
  const generation = (client.accountSnapshotGeneration ?? 0) + 1
  client.accountSnapshotGeneration = generation
  void createExchangeAccountsSnapshot({ exchangeAccounts }).then((accounts) => {
    if (client.accountSnapshotGeneration !== generation) {
      return
    }
    sendJson({
      client,
      message: createExchangeAccountsMessage({
        accounts,
        type: "exchange-accounts.snapshot",
      }),
    })
  }, () => {
    closeClient({
      client,
      code: 1011,
      reason: "Could not read Harvester account snapshots.",
    })
  })
}

function broadcastExchangeAccountUpdate({ clients, exchangeAccounts, sendJson, isCurrent = () => true } = {}) {
  const generations = new Map()
  for (const client of clients) {
    const generation = (client.accountSnapshotGeneration ?? 0) + 1
    client.accountSnapshotGeneration = generation
    generations.set(client, generation)
  }
  void createExchangeAccountsSnapshot({ exchangeAccounts }).then((accounts) => {
    if (!isCurrent()) {
      return
    }
    const message = createExchangeAccountsMessage({
      accounts,
      type: "exchange-accounts.updated",
    })
    for (const client of clients) {
      if (client.accountSnapshotGeneration !== generations.get(client)) {
        continue
      }
      sendJson({
        client,
        message,
      })
    }
  }, () => undefined)
}

export function subscribeToExchangeAccountUpdates({ eventBus, clients, exchangeAccounts, subscribeExchangeAccountUpdates, sendJson } = {}) {
  const subscriptions = []
  let latestSnapshotRequest = 0
  const broadcastLatestSnapshot = () => {
    const request = ++latestSnapshotRequest
    broadcastExchangeAccountUpdate({
      clients,
      exchangeAccounts,
      sendJson,
      isCurrent: () => request === latestSnapshotRequest,
    })
  }
  try {
    if (typeof subscribeExchangeAccountUpdates === "function") {
      const unsubscribe = subscribeExchangeAccountUpdates(broadcastLatestSnapshot)
      if (typeof unsubscribe !== "function") {
        throw new TypeError("Trading-history WebSocket requires an exchange-account update unsubscribe function.")
      }
      subscriptions.push({ unsubscribe })
    }
    for (const name of ACCOUNT_UPDATE_EVENTS) {
      const result = eventBus.subscribe({
        name,
        handler: broadcastLatestSnapshot,
      })
      if (result?.ok !== true || typeof result.subscription?.unsubscribe !== "function") {
        throw new TypeError("Trading-history WebSocket could not subscribe to Harvester account updates.")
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
