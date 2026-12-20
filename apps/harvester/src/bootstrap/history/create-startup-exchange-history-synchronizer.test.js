import assert from "node:assert/strict"
import test from "node:test"
import { createStartupExchangeHistorySynchronizer } from "./create-startup-exchange-history-synchronizer.js"

function createHistoryPersistence() {
  return {
    orderRepository: {
      upsertHistorical() {},
      findByExchangeOrderIdentity() {},
      getOldestPendingOrderId() {},
    },
    fillRepository: {
      upsert() {},
    },
    historySyncCursorRepository: {
      get() {},
      saveOrderCursor() {},
      saveTradeCursor() {},
      beginHistoryReconciliation() {},
      markHistoryReconciled() {},
    },
  }
}

function createHistoryFixture({ recoveryOperationStoreEnabled = true, providerType = "binance", persistence = createHistoryPersistence() } = {}) {
  const logs = {
    info: [],
    warn: [],
    error: [],
  }
  const identity = {
    providerType,
    providerInstanceId: "binance-testnet-primary",
    accountId: "account-primary",
  }
  return {
    identity,
    logs,
    startup: {
      appConfig: {
        components: {
          recoveryOperationStore: { enabled: recoveryOperationStoreEnabled },
        },
        strategies: {
          CG_coinGrabber: {
            settings: {
              processRecovery: { enabled: false },
            },
          },
        },
      },
      providerIdentity: identity,
      executionSymbols: ["BTCUSDT"],
      orderHistoryPersistence: persistence,
      tradingMode: "testnet",
      logger: {
        info: (record) => logs.info.push(record),
        warn: (record) => logs.warn.push(record),
        error: (record) => logs.error.push(record),
      },
    },
    portfolio: {
      accountRuntime: {
        identity,
      },
    },
    resources: {
      broker: { id: "broker" },
    },
  }
}

test("does not let recovery switches suppress startup exchange-history synchronization", async () => {
  let calls = 0
  const fixture = createHistoryFixture({ recoveryOperationStoreEnabled: false })
  const synchronize = createStartupExchangeHistorySynchronizer({
    synchronizeAccountHistory: async () => {
      calls += 1
      return {
        ok: true,
        data: {},
      }
    },
  })

  await synchronize(fixture)

  assert.equal(calls, 1, "Startup history synchronization must remain independent of the Operational State Store and process-restart strategy switches.")
})

test("skips history synchronization for non-Binance providers", async () => {
  let calls = 0
  const fixture = createHistoryFixture({ providerType: "bitunix" })
  const synchronize = createStartupExchangeHistorySynchronizer({
    synchronizeAccountHistory: async () => {
      calls += 1
      return {
        ok: true,
        data: {},
      }
    },
  })

  await synchronize(fixture)

  assert.equal(calls, 0, "Non-Binance providers must not invoke the Binance history synchronizer")
  assert.equal(fixture.logs.warn.length, 0, "An unsupported provider must not be reported as a persistence failure")
})

test("warns and skips when required relational history repositories are incomplete", async () => {
  let calls = 0
  const fixture = createHistoryFixture({
    persistence: {
      orderRepository: {},
      fillRepository: {},
      historySyncCursorRepository: {},
    },
  })
  const synchronize = createStartupExchangeHistorySynchronizer({
    synchronizeAccountHistory: async () => {
      calls += 1
      return {
        ok: true,
        data: {},
      }
    },
  })

  await synchronize(fixture)

  assert.equal(calls, 0, "Incomplete history persistence must prevent synchronization from starting")
  assert.equal(
    fixture.logs.warn[0].providerInstanceId,
    fixture.identity.providerInstanceId,
    "The persistence warning must identify the affected provider account",
  )
})

test("skips history synchronization when cursor reconciliation methods are missing", async () => {
  let calls = 0
  const persistence = createHistoryPersistence()
  delete persistence.historySyncCursorRepository.beginHistoryReconciliation
  const fixture = createHistoryFixture({ persistence })
  const synchronize = createStartupExchangeHistorySynchronizer({
    synchronizeAccountHistory: async () => {
      calls += 1
      return {
        ok: true,
        data: {},
      }
    },
  })

  await synchronize(fixture)

  assert.equal(calls, 0, "The synchronizer must reject a cursor adapter that cannot perform required reconciliation.")
  assert.match(
    fixture.logs.warn[0].message,
    /relational history persistence is unavailable/,
    "The missing repository capability must be explained before synchronization starts.",
  )
})

test("passes canonical broker, account and repository dependencies to history synchronization", async () => {
  const fixture = createHistoryFixture()
  let received
  const result = {
    ok: true,
    data: {
      ordersScanned: 4,
      fillsScanned: 3,
    },
  }
  const synchronize = createStartupExchangeHistorySynchronizer({
    synchronizeAccountHistory: async (input) => {
      received = input
      return result
    },
  })

  await synchronize(fixture)

  assert.deepEqual(
    received,
    {
      broker: fixture.resources.broker,
      symbols: ["BTCUSDT"],
      providerIdentity: fixture.identity,
      environment: "testnet",
      orderRepository: fixture.startup.orderHistoryPersistence.orderRepository,
      fillRepository: fixture.startup.orderHistoryPersistence.fillRepository,
      cursorRepository: fixture.startup.orderHistoryPersistence.historySyncCursorRepository,
    },
    "History synchronization must receive the exact configured provider and persistence ports",
  )
  assert.equal(
    fixture.logs.info[0].ordersScanned,
    4,
    "Successful history synchronization must log the returned scan diagnostics",
  )
})

test("logs a structured failure without turning incomplete history into a startup exception", async () => {
  const fixture = createHistoryFixture()
  const failure = new Error("private provider payload must not enter operator logs")
  failure.code = "HISTORY_PAGE_FAILED"
  failure.historyDiagnostics = {
    currentMarket: "BTCUSDT",
    failures: [{
      market: "BTCUSDT",
      brokerOrderId: "broker-order-1",
      clientOrderId: "client-order-1",
      tradeId: "trade-1",
      failureStage: "TRADE_PAGE",
      errorName: "TypeError",
      causeName: "TypeError",
      stackLocation: "history-sync-cursor-repository.js:123:45",
      marketDurationMs: 17,
      retryable: false,
    }],
  }
  const synchronize = createStartupExchangeHistorySynchronizer({
    synchronizeAccountHistory: async () => ({
      ok: false,
      errors: [failure],
    }),
  })

  await assert.doesNotReject(
    synchronize(fixture),
    "An exchange history synchronization failure must remain non-blocking for runtime startup",
  )
  assert.equal(
    fixture.logs.error[0].errorCode,
    "HISTORY_PAGE_FAILED",
    "The failure log must preserve the stable history-sync error code",
  )
  assert.equal(
    fixture.logs.error[0].symbol,
    "BTCUSDT",
    "The failure log must preserve the affected market identity",
  )
  assert.equal(
    fixture.logs.error[0].executionId,
    "trade-1",
    "The failure log must preserve the affected execution identity",
  )
  assert.equal(
    fixture.logs.error[0].historyDiagnostics.failures[0].stackLocation,
    "history-sync-cursor-repository.js:123:45",
    "The failure log must preserve a safe source location without the full path.",
  )
  assert.equal(fixture.logs.error[0].historyDiagnostics.failures[0].marketDurationMs, 17)
  assert.equal(fixture.logs.error[0].historyDiagnostics.failures[0].retryable, false)
  assert.equal(Object.hasOwn(fixture.logs.error[0], "errors"), false,
    "Raw error objects and stacks must not be copied into operator logs.")
  assert.equal(Object.hasOwn(fixture.logs.error[0], "errorMessage"), false,
    "Unrestricted provider error messages must not be copied into operator logs.")
  assert.equal(JSON.stringify(fixture.logs.error[0]).includes("private provider payload"), false)
})
