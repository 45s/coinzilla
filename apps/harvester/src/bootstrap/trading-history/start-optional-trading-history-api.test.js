import assert from "node:assert/strict"
import test from "node:test"
import { startOptionalTradingHistoryApi } from "./start-optional-trading-history-api.js"

function createApiOptions({ logs, startedInputs, service, startupError } = {}) {
  return {
    env: {
      TRADING_MODE: "testnet",
    },
    logger: {
      info: (record) => logs.info.push(record),
      warn: (record) => logs.warn.push(record),
      error: (record) => logs.error.push(record),
    },
    startTradingHistoryApi: async (input) => {
      startedInputs.push(input)
      if (startupError) {
        throw startupError
      }
      return service
    },
  }
}

function createApiResources({ enabled, database } = {}) {
  return {
    appConfig: {
      components: {
        tradingHistoryApi: {
          enabled,
        },
        localTradingHistory: {
          enabled: true,
        },
        ledger: {
          enabled: true,
        },
      },
    },
    persistenceConfig: {
      ledger: { enabled: true },
      tradingHistory: { enabled: true },
    },
    orderHistoryPersistence: {
      relationalDatabase: database,
    },
    runtimeConfig: {
      tradingMode: "testnet",
    },
    eventBus: { id: "event-bus" },
  }
}

function createApiFixture({
  enabled = true,
  database = { id: "history-database" },
  runtimeStop = () => {},
  ledgerPersistence = { available: true },
  startupError,
} = {}) {
  const logs = {
    info: [],
    warn: [],
    error: [],
  }
  const startedInputs = []
  const closedLedgers = []
  const service = {
    address: {
      address: "127.0.0.1",
      port: 8787,
    },
  }
  const options = createApiOptions({
    logs,
    startedInputs,
    service,
    startupError,
  })
  const resources = createApiResources({
    enabled,
    database,
  })
  const runtime = {
    stop: runtimeStop,
    getOperator: () => "operator",
    accountRuntimes: [],
  }
  const prepareLedgerPersistence = async () => ({
    ...ledgerPersistence,
    close: async () => {
      closedLedgers.push("closed")
    },
  })
  return {
    logs,
    startedInputs,
    closedLedgers,
    service,
    options,
    resources,
    runtime,
    prepareLedgerPersistence,
  }
}

test("does not start the optional API when configuration disables it", async () => {
  const fixture = createApiFixture({ enabled: false })

  await startOptionalTradingHistoryApi({
    ...fixture,
    prepareLedgerPersistence: fixture.prepareLedgerPersistence,
  })

  assert.equal(fixture.startedInputs.length, 0, "Disabled API configuration must prevent API startup")
  assert.match(
    fixture.logs.info[0].message,
    /disabled by app configuration/,
    "The disabled API path must be visible in startup logs",
  )
})

test("does not start the optional API without a stoppable runtime", async () => {
  const fixture = createApiFixture({
    runtimeStop: null,
  })

  await startOptionalTradingHistoryApi({
    ...fixture,
    prepareLedgerPersistence: fixture.prepareLedgerPersistence,
  })

  assert.equal(fixture.startedInputs.length, 0, "The optional API must not start without a runtime shutdown contract")
})

test("starts the API with injected account readers and logs its bound address", async () => {
  const fixture = createApiFixture()
  const exchangeAccounts = ["account-reader"]
  const subscribeExchangeAccountUpdates = () => "subscription"
  await startOptionalTradingHistoryApi({
    ...fixture,
    prepareLedgerPersistence: fixture.prepareLedgerPersistence,
    createExchangeAccountReaders: () => exchangeAccounts,
    createExchangeAccountUpdateSubscription: () => subscribeExchangeAccountUpdates,
  })

  assert.equal(fixture.resources.tradingHistoryApi, fixture.service, "The started service must be retained in process resources")
  assert.equal(fixture.startedInputs[0].database, fixture.resources.orderHistoryPersistence.relationalDatabase, "The API must receive relational history persistence")
  assert.equal(fixture.startedInputs[0].exchangeAccounts, exchangeAccounts, "The API must receive account-scoped readers")
  assert.equal(fixture.startedInputs[0].subscribeExchangeAccountUpdates, subscribeExchangeAccountUpdates, "The API must receive the account update subscription")
  assert.equal(fixture.startedInputs[0].operator, "operator", "The API must receive the current runtime operator")
  assert.deepEqual(fixture.startedInputs[0].requiredStores, ["mongodb", "sqlite"], "Both explicitly enabled history stores must be required by the shared sync workflow.")
  assert.equal(fixture.logs.info[0].port, 8787, "The API startup log must expose the bound port")
})

test("logs missing database and ledger persistence without blocking optional API startup", async () => {
  const fixture = createApiFixture({
    database: null,
    ledgerPersistence: {
      available: false,
      code: "LEDGER_PERSISTENCE_UNAVAILABLE",
      cause: new Error("ledger database unavailable"),
    },
  })

  await startOptionalTradingHistoryApi({
    ...fixture,
    prepareLedgerPersistence: fixture.prepareLedgerPersistence,
  })

  assert.equal(fixture.startedInputs.length, 1, "Unavailable persistence must not prevent the optional API from starting")
  assert.equal(fixture.logs.warn.length, 2, "Missing relational and ledger persistence must each produce a warning")
  assert.equal(fixture.startedInputs[0].database, null, "The API must receive the unavailable database state")
})

test("contains API startup failure and closes its ledger persistence", async () => {
  const fixture = createApiFixture({
    startupError: Object.assign(new Error("API bind failed"), {
      code: "API_BIND_FAILED",
    }),
  })

  await assert.doesNotReject(
    startOptionalTradingHistoryApi({
      ...fixture,
      prepareLedgerPersistence: fixture.prepareLedgerPersistence,
    }),
    "An optional API startup failure must not abort Harvester trading startup",
  )
  assert.deepEqual(fixture.closedLedgers, ["closed"], "Failed API startup must close its dedicated ledger persistence")
  assert.equal(
    fixture.logs.error[0].errorCode,
    "API_BIND_FAILED",
    "The non-blocking API failure log must preserve its stable error code",
  )
})

test("passes only the explicitly enabled independent Ledger stores to the API", async () => {
  const fixture = createApiFixture()
  fixture.resources.appConfig.components.localTradingHistory.enabled = false

  await startOptionalTradingHistoryApi({
    ...fixture,
    prepareLedgerPersistence: fixture.prepareLedgerPersistence,
  })

  assert.deepEqual(fixture.startedInputs[0].requiredStores, ["mongodb"])
})

test("respects the effective SQLite persistence override without disabling MongoDB Ledger", async () => {
  const fixture = createApiFixture()
  fixture.resources.persistenceConfig.tradingHistory.enabled = false

  await startOptionalTradingHistoryApi({
    ...fixture,
    prepareLedgerPersistence: fixture.prepareLedgerPersistence,
  })

  assert.deepEqual(fixture.startedInputs[0].requiredStores, ["mongodb"])
})

test("respects the effective MongoDB persistence override without disabling SQLite Trading History", async () => {
  const fixture = createApiFixture()
  fixture.resources.persistenceConfig.ledger.enabled = false

  await startOptionalTradingHistoryApi({
    ...fixture,
    prepareLedgerPersistence: fixture.prepareLedgerPersistence,
  })

  assert.deepEqual(fixture.startedInputs[0].requiredStores, ["sqlite"])
})


test("does not initialize MongoDB when only local SQLite Trading History is enabled", async () => {
  const fixture = createApiFixture()
  fixture.resources.appConfig.components.ledger.enabled = false
  fixture.resources.persistenceConfig.ledger.enabled = false
  let ledgerPreparationCount = 0

  await startOptionalTradingHistoryApi({
    ...fixture,
    prepareLedgerPersistence: async () => {
      ledgerPreparationCount += 1
      throw new Error("MongoDB must remain disabled for a SQLite-only configuration")
    },
  })

  assert.equal(ledgerPreparationCount, 0)
  assert.deepEqual(fixture.startedInputs[0].requiredStores, ["sqlite"])
})

test("contains logger failures while reporting that the optional API is disabled", async () => {
  const fixture = createApiFixture({ enabled: false })
  fixture.options.logger.info = () => {
    throw new Error("optional logger unavailable")
  }

  await assert.doesNotReject(startOptionalTradingHistoryApi({
    ...fixture,
    prepareLedgerPersistence: fixture.prepareLedgerPersistence,
  }))

  assert.equal(fixture.startedInputs.length, 0)
})

test("recognizes an open SQLite store as available for the shared Ledger workflow", async () => {
  const fixture = createApiFixture()
  fixture.resources.orderHistoryPersistence.database = {
    state: "open",
    create: () => ({}),
  }

  await startOptionalTradingHistoryApi({
    ...fixture,
    prepareLedgerPersistence: fixture.prepareLedgerPersistence,
  })

  assert.deepEqual(fixture.startedInputs[0].requiredStores, ["mongodb", "sqlite"])
  assert.equal(fixture.logs.warn.length, 0)
})
