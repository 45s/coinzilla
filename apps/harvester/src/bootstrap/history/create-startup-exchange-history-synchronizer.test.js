import assert from "node:assert/strict"
import test from "node:test"
import { createStartupExchangeHistorySynchronizer } from "./create-startup-exchange-history-synchronizer.js"

function createHistoryCapabilities(overrides = {}) {
  const statuses = new Map([
    ["READ_CANONICAL_ORDER_HISTORY", "SUPPORTED"],
    ["READ_CANONICAL_ORDER", "SUPPORTED"],
    ["READ_OPEN_ORDERS", "SUPPORTED"],
    ["READ_FILLS", "SUPPORTED"],
    ...Object.entries(overrides),
  ])
  return {
    getStatus: ({ type }) => statuses.get(type) ?? "UNKNOWN",
  }
}

function createHistoryAppConfig({ recoveryOperationStoreEnabled } = {}) {
  return {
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
  }
}

function createHistoryFixture({
  recoveryOperationStoreEnabled = true,
  providerType = "bitunix",
  requiredLedgerStores = ["mongodb"],
  ledgerPersistence = { available: true },
} = {}) {
  const logs = {
    info: [],
    warn: [],
    error: [],
  }
  const identity = {
    providerType,
    providerInstanceId: `${providerType}-primary`,
    accountId: "account-primary",
  }
  return {
    identity,
    logs,
    startup: {
      appConfig: createHistoryAppConfig({ recoveryOperationStoreEnabled }),
      providerIdentity: identity,
      executionSymbols: ["BTCUSDT"],
      requiredLedgerStores,
      ledgerPersistence,
      orderHistoryPersistence: null,
      tradingMode: "testnet",
      now: () => 1_800_000_000_000,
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
      getMarketMetadata: async ({ symbol }) => ({
        market: {
          id: `${providerType}:${symbol}`,
          venue: providerType,
          symbol,
        },
      }),
    },
    resources: {
      broker: {
        id: `${providerType}-broker`,
        capabilities: createHistoryCapabilities(),
      },
    },
  }
}

function createAvailableCoordinator() {
  const coordinator = {
    available: true,
    missingRequiredStores: [],
    executionRepository: { name: "execution" },
    orderRepository: { name: "orders" },
    cursorRepository: {
      name: "cursors",
      get: async () => ({}),
      saveOrderCursor: async () => null,
      saveTradeCursor: async () => null,
      beginHistoryReconciliation: async () => null,
      markHistoryReconciled: async () => null,
    },
    positionRepositories: [{ name: "positions" }],
  }
  return {
    coordinator,
    create: (input) => {
      coordinator.input = input
      return coordinator
    },
  }
}

function createCompletedStatus(overrides = {}) {
  return {
    status: "completed",
    ordersObserved: 4,
    fillsObserved: 3,
    marketsAttempted: ["BTCUSDT"],
    marketsQueried: ["BTCUSDT"],
    marketsFailed: [],
    ...overrides,
  }
}

test("startup history synchronization is independent of recovery switches", async () => {
  let calls = 0
  const fixture = createHistoryFixture({
    recoveryOperationStoreEnabled: false,
  })
  const { create } = createAvailableCoordinator()
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: create,
    createLedgerSynchronization: () => ({
      synchronize: async () => {
        calls += 1
        return createCompletedStatus()
      },
    }),
  })

  await synchronize(fixture)

  assert.equal(calls, 1, "Startup Ledger history synchronization must not depend on recovery or process-restart switches.")
})

test("derives startup history scope from configured strategy pairs when execution symbols are empty", async () => {
  const fixture = createHistoryFixture()
  fixture.startup.executionSymbols = []
  fixture.startup.marketSymbols = []
  fixture.startup.enabledSymbols = []
  fixture.startup.appConfig.strategies = {
    coinGrabber: {
      enabled: true,
      pairs: {
        BTCUSDT: { enabled: true },
        DOGEUSDT: { enabled: false },
      },
    },
    legacyPositionReducer: {
      enabled: false,
      pairs: {
        LINEAUSDT: { enabled: false },
      },
    },
  }
  let receivedInput
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: () => createAvailableCoordinator().coordinator,
    createLedgerSynchronization: () => ({
      synchronize: async (input) => {
        receivedInput = input
        return createCompletedStatus({
          marketsAttempted: input.symbols,
          marketsQueried: input.symbols,
        })
      },
    }),
  })

  await synchronize(fixture)

  assert.deepEqual(
    receivedInput.symbols,
    ["BTCUSDT", "DOGEUSDT", "LINEAUSDT"],
    "Startup history must include configured markets even when their strategy or pair is not enabled for current execution.",
  )
})

test("uses canonical history capabilities for non-Binance providers without open-order snapshots", async () => {
  let calls = 0
  let receivedInput
  const fixture = createHistoryFixture({ providerType: "bitunix" })
  fixture.resources.broker.capabilities = createHistoryCapabilities({
    READ_OPEN_ORDERS: "UNSUPPORTED",
  })
  const { create } = createAvailableCoordinator()
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: create,
    createLedgerSynchronization: () => ({
      synchronize: async (input) => {
        calls += 1
        receivedInput = input
        return createCompletedStatus({ openOrdersSnapshotAvailable: false })
      },
    }),
  })

  await synchronize(fixture)

  assert.equal(calls, 1, "Startup synchronization must not contain a Binance-only provider gate.")
  assert.equal(receivedInput.skipOpenOrdersSnapshot, true)
  assert.match(fixture.logs.warn[0].message, /without a current open-order snapshot/)
})

test("skips providers that do not declare canonical history capabilities", async () => {
  let calls = 0
  const fixture = createHistoryFixture({ providerType: "bitunix" })
  fixture.resources.broker.capabilities = createHistoryCapabilities({
    READ_CANONICAL_ORDER_HISTORY: "UNSUPPORTED",
  })
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: () => {
      calls += 1
      return createAvailableCoordinator().coordinator
    },
    createLedgerSynchronization: () => ({
      synchronize: async () => createCompletedStatus(),
    }),
  })

  await synchronize(fixture)

  assert.equal(calls, 0, "Unsupported broker capabilities must be skipped before persistence or history access.")
  assert.match(fixture.logs.warn[0].reason, /READ_CANONICAL_ORDER_HISTORY/)
})

test("skips history synchronization when cursor reconciliation methods are missing", async () => {
  let calls = 0
  const fixture = createHistoryFixture()
  const { coordinator } = createAvailableCoordinator()
  delete coordinator.cursorRepository.markHistoryReconciled
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: () => coordinator,
    createLedgerSynchronization: () => ({
      synchronize: async () => {
        calls += 1
        return createCompletedStatus()
      },
    }),
  })

  await synchronize(fixture)

  assert.equal(calls, 0, "Startup must not admit synchronization without the complete durable cursor contract.")
  assert.match(fixture.logs.warn[0].reason, /markHistoryReconciled/)
})

test("warns and skips when no required compact Ledger store is available", async () => {
  let calls = 0
  const fixture = createHistoryFixture({
    ledgerPersistence: { available: false },
  })
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: () => ({
      available: false,
      missingRequiredStores: ["mongodb"],
    }),
    createLedgerSynchronization: () => ({
      synchronize: async () => {
        calls += 1
        return createCompletedStatus()
      },
    }),
  })

  await synchronize(fixture)

  assert.equal(calls, 0, "History synchronization must not start without an available required store.")
  assert.equal(fixture.logs.warn[0].providerInstanceId, fixture.identity.providerInstanceId)
  assert.deepEqual(fixture.logs.warn[0].missingRequiredStores, ["mongodb"])
})

test("passes canonical broker, account, market and compact-store dependencies to Ledger synchronization", async () => {
  const fixture = createHistoryFixture()
  const { create, coordinator } = createAvailableCoordinator()
  let receivedDependencies
  let receivedInput
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: create,
    createLedgerSynchronization: (dependencies) => {
      receivedDependencies = dependencies
      return {
        synchronize: async (input) => {
          receivedInput = input
          return createCompletedStatus()
        },
      }
    },
  })

  await synchronize(fixture)

  assert.deepEqual(coordinator.input, {
    ledgerPersistence: fixture.startup.ledgerPersistence,
    orderHistoryPersistence: fixture.startup.orderHistoryPersistence,
    requiredStores: ["mongodb"],
    logger: fixture.startup.logger,
  })
  assert.deepEqual(receivedDependencies, {
    executionRepository: coordinator.executionRepository,
    orderRepository: coordinator.orderRepository,
    cursorRepository: coordinator.cursorRepository,
    positionRepositories: coordinator.positionRepositories,
    missingRequiredStores: [],
    logger: fixture.startup.logger,
    now: fixture.startup.now,
  })
  assert.deepEqual(receivedInput, {
    broker: fixture.resources.broker,
    getMarketMetadata: fixture.portfolio.getMarketMetadata,
    symbols: ["BTCUSDT"],
    providerIdentity: fixture.identity,
    environment: "testnet",
    now: fixture.startup.now,
    skipOpenOrdersSnapshot: false,
  })
  assert.equal(fixture.logs.info[0].ordersObserved, 4)
})

test("treats an already-running account synchronization as a benign startup outcome", async () => {
  const fixture = createHistoryFixture()
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: () => createAvailableCoordinator().coordinator,
    createLedgerSynchronization: () => ({
      synchronize: async () => ({
        status: "already_running",
        runId: "existing-run",
      }),
    }),
  })

  await synchronize(fixture)

  assert.equal(fixture.logs.error.length, 0)
  assert.match(fixture.logs.info[0].message, /already-running account sync/)
  assert.equal(fixture.logs.info[0].runId, "existing-run")
})

function createPartialHistoryFailureStatus() {
  return {
    status: "partially_completed",
    errorCode: "HISTORY_PAGE_FAILED",
    marketsAttempted: ["BTCUSDT", "ETHUSDT"],
    marketsQueried: ["ETHUSDT"],
    marketsFailed: ["BTCUSDT"],
    historyDiagnostics: {
      currentMarket: null,
      marketsAttempted: ["BTCUSDT", "ETHUSDT"],
      marketsQueried: ["ETHUSDT"],
      marketsFailed: ["BTCUSDT"],
      orderPagesChecked: 2,
      ordersObserved: 1,
      ordersPersisted: 1,
      fillPagesChecked: 1,
      failureCount: 1,
      historyPagesComplete: false,
      failures: [{
        market: "BTCUSDT",
        brokerOrderId: "broker-order-1",
        clientOrderId: "client-order-1",
        tradeId: "trade-1",
        failureStage: "ORDER_CURSOR_SAVE",
        errorName: "TypeError",
        errorCode: "HISTORY_PAGE_FAILED",
        errorMessage: "history page failed",
        stackLocation: "history-sync-cursor-repository.js:123:45",
        marketDurationMs: 17,
        retryable: false,
      }],
    },
  }
}

test("logs structured partial history failures without blocking runtime startup", async () => {
  const fixture = createHistoryFixture()
  const { create } = createAvailableCoordinator()
  const status = createPartialHistoryFailureStatus()
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: create,
    createLedgerSynchronization: () => ({
      synchronize: async () => status,
    }),
  })

  await assert.doesNotReject(
    synchronize(fixture),
    "Incomplete history coverage must remain non-blocking for runtime startup.",
  )
  assert.equal(fixture.logs.error[0].errorName, "AccountHistorySynchronizationError")
  assert.equal(fixture.logs.error[0].errorCode, "HISTORY_PAGE_FAILED")
  assert.equal(fixture.logs.error[0].errorMessage, "Account history synchronization failed for 1 of 2 configured markets")
  assert.equal(fixture.logs.error[0].symbol, "BTCUSDT")
  assert.equal(fixture.logs.error[0].executionId, "trade-1")
  assert.equal(fixture.logs.error[0].historyDiagnostics.fillPagesChecked, 1)
  assert.equal(
    fixture.logs.error[0].historyDiagnostics.failures[0].stackLocation,
    "history-sync-cursor-repository.js:123:45",
    "The failure log must preserve a safe source location without the full path.",
  )
  assert.equal(fixture.logs.error[0].historyDiagnostics.failures[0].marketDurationMs, 17)
  assert.equal(fixture.logs.error[0].historyDiagnostics.failures[0].retryable, false)
  assert.equal(Object.hasOwn(fixture.logs.error[0], "errors"), false,
    "Raw error objects and stacks must not be copied into operator logs.")
  assert.equal(JSON.stringify(fixture.logs.error[0]).includes("private provider payload"), false)
})

test("skips startup history when no configured market scope exists", async () => {
  const fixture = createHistoryFixture()
  fixture.startup.executionSymbols = []
  fixture.startup.marketSymbols = []
  fixture.startup.enabledSymbols = []
  fixture.startup.appConfig.marketSymbols = []
  fixture.startup.appConfig.strategies = {}
  fixture.startup.providerIdentity = undefined
  let coordinatorCreated = false
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: () => {
      coordinatorCreated = true
      return createAvailableCoordinator().coordinator
    },
    createLedgerSynchronization: () => ({
      synchronize: async () => createCompletedStatus(),
    }),
  })

  await synchronize(fixture)

  assert.equal(coordinatorCreated, false)
  assert.equal(fixture.logs.info.length, 0)
  assert.equal(fixture.logs.warn.length, 0)
})

test("skips startup history when no Ledger stores are configured", async () => {
  const fixture = createHistoryFixture({
    requiredLedgerStores: [],
  })
  let coordinatorCreated = false
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: () => {
      coordinatorCreated = true
      return createAvailableCoordinator().coordinator
    },
    createLedgerSynchronization: () => ({
      synchronize: async () => createCompletedStatus(),
    }),
  })

  await synchronize(fixture)

  assert.equal(coordinatorCreated, false)
  assert.equal(fixture.logs.warn.length, 0)
})

test("reports unavailable startup persistence adapters without starting synchronization", async () => {
  const fixture = createHistoryFixture()

  await createStartupExchangeHistorySynchronizer()(fixture)

  assert.equal(fixture.logs.warn.length, 1)
  assert.match(
    fixture.logs.warn[0].reason,
    /Ledger persistence adapters are unavailable/,
  )
})

test("logs a safe structured failure when startup synchronization throws", async () => {
  const fixture = createHistoryFixture()
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: () => createAvailableCoordinator().coordinator,
    createLedgerSynchronization: () => ({
      synchronize: async () => {
        throw new Error("private broker response")
      },
    }),
  })

  await synchronize(fixture)

  const [failure] = fixture.logs.error
  assert.equal(failure.errorName, "AccountHistorySynchronizationError")
  assert.equal(failure.errorCode, "HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED")
  assert.match(failure.errorMessage, /Account history synchronization could not complete/)
  assert.equal(
    failure.historyDiagnostics.failures[0].failureStage,
    "STARTUP_HISTORY_SYNCHRONIZATION",
  )
  assert.equal(failure.historyDiagnostics.failures[0].market, "BTCUSDT")
  assert.equal(failure.stack, undefined)
})

test("skips startup history when the required Ledger store is unavailable", async () => {
  const fixture = createHistoryFixture()
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: () => ({
      available: false,
      missingRequiredStores: ["mongodb"],
    }),
    createLedgerSynchronization: () => {
      throw new Error("unavailable stores must not create a synchronizer")
    },
  })

  await synchronize(fixture)

  assert.equal(fixture.logs.warn.length, 1)
  assert.equal(fixture.logs.info.length, 0)
})

test("skips startup history when the synchronization factory returns no service", async () => {
  const fixture = createHistoryFixture()
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: () => createAvailableCoordinator().coordinator,
    createLedgerSynchronization: () => null,
  })

  await synchronize(fixture)

  assert.equal(fixture.logs.warn.length, 0)
  assert.equal(fixture.logs.info.length, 0)
  assert.equal(fixture.logs.error.length, 0)
})

test("reports an already-running startup synchronization without starting another run", async () => {
  const fixture = createHistoryFixture()
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: () => createAvailableCoordinator().coordinator,
    createLedgerSynchronization: () => ({
      synchronize: async () => ({
        status: "already_running",
        runId: "existing-run",
      }),
    }),
  })

  await synchronize(fixture)

  assert.equal(fixture.logs.info.length, 1)
  assert.equal(fixture.logs.error.length, 0)
})

test("synchronizes the union of execution, resolved, configured, and enabled market scopes", async () => {
  const fixture = createHistoryFixture()
  fixture.startup.executionSymbols = ["LINKUSDT", "ZROUSDT", "DOGEUSDT"]
  fixture.startup.marketSymbols = ["LINKUSDT", "ZROUSDT", "DOGEUSDT"]
  fixture.startup.enabledSymbols = ["ADAUSDT", "ARBUSDT", "LINEAUSDT"]
  fixture.startup.appConfig.marketSymbols = ["ADAUSDT", "ARBUSDT"]
  fixture.startup.appConfig.strategies = {
    legacyPositionReducer: {
      enabled: true,
      pairs: {
        ADAUSDT: { enabled: true },
        ARBUSDT: { enabled: true },
        LINEAUSDT: { enabled: true },
      },
    },
  }
  let receivedSymbols = []
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: () => createAvailableCoordinator().coordinator,
    createLedgerSynchronization: () => ({
      synchronize: async (input) => {
        receivedSymbols = input.symbols
        return createCompletedStatus({
          marketsAttempted: input.symbols,
          marketsQueried: input.symbols,
        })
      },
    }),
  })

  await synchronize(fixture)

  assert.deepEqual(
    receivedSymbols,
    ["LINKUSDT", "ZROUSDT", "DOGEUSDT", "ADAUSDT", "ARBUSDT", "LINEAUSDT"],
    "Startup Ledger history must cover every configured/enabled market, not stop at the first non-empty strategy execution list.",
  )
})

test("preserves safe diagnostics and provider error codes from unexpected failures", async () => {
  const fixture = createHistoryFixture()
  const error = new Error("private broker response")
  error.code = "BROKER_TIMEOUT"
  error.historyDiagnostics = {
    currentMarket: "ETHUSDT",
    marketsAttempted: ["BTCUSDT", "ETHUSDT"],
    marketsFailed: ["ETHUSDT"],
    failures: [],
  }
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: () => createAvailableCoordinator().coordinator,
    createLedgerSynchronization: () => ({
      synchronize: async () => {
        throw error
      },
    }),
  })

  await synchronize(fixture)

  const [failure] = fixture.logs.error
  assert.equal(failure.errorName, "AccountHistorySynchronizationError")
  assert.equal(failure.errorCode, "BROKER_TIMEOUT")
  assert.equal(failure.symbol, "ETHUSDT")
  assert.deepEqual(failure.historyDiagnostics.failures, [])
})

test("sanitizes generic errors returned in a failed synchronization status", async () => {
  const fixture = createHistoryFixture()
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: () => createAvailableCoordinator().coordinator,
    createLedgerSynchronization: () => ({
      synchronize: async () => ({
        status: "failed",
        errors: [new Error("private broker response")],
        historyDiagnostics: {
          marketsAttempted: ["BTCUSDT"],
          marketsFailed: ["BTCUSDT"],
          failures: [{
            market: "BTCUSDT",
            errorMessage: "private broker response",
          }],
        },
      }),
    }),
  })

  await synchronize(fixture)

  const [failure] = fixture.logs.error
  assert.equal(failure.errorName, "AccountHistorySynchronizationError")
  assert.match(
    failure.errorMessage,
    /Account history synchronization failed for 1 of 1 configured markets/,
  )
  assert.equal(
    failure.historyDiagnostics.failures[0].errorMessage,
    "Broker history synchronization failed; inspect structured error metadata.",
  )
})

test("handles non-object diagnostics on an unexpected startup failure", async () => {
  const fixture = createHistoryFixture()
  const error = new Error("private broker response")
  error.historyDiagnostics = "invalid diagnostics"
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: () => createAvailableCoordinator().coordinator,
    createLedgerSynchronization: () => ({
      synchronize: async () => {
        throw error
      },
    }),
  })

  await synchronize(fixture)

  const [failure] = fixture.logs.error
  assert.equal(failure.historyDiagnostics, "invalid diagnostics")
  assert.match(
    failure.errorMessage,
    /Account history synchronization could not complete/,
  )
})

test("preserves safe current-market diagnostics when failure metadata is malformed", async () => {
  const fixture = createHistoryFixture()
  const error = new Error("private broker response")
  error.historyDiagnostics = {
    currentMarket: "ETHUSDT",
    failures: "invalid failures",
  }
  const synchronize = createStartupExchangeHistorySynchronizer({
    createLedgerStoreCoordinator: () => createAvailableCoordinator().coordinator,
    createLedgerSynchronization: () => ({
      synchronize: async () => {
        throw error
      },
    }),
  })

  await synchronize(fixture)

  const [failure] = fixture.logs.error
  assert.equal(failure.symbol, "ETHUSDT")
  assert.equal(failure.historyDiagnostics.currentMarket, "ETHUSDT")
})
