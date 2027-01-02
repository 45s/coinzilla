import assert from "node:assert/strict"
import { it } from "node:test"
import {
  Asset,
  CanonicalOrder,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { createCompletedStatus, resolveSynchronizationError } from "./synchronization-status.js"
import { createLedgerSynchronization } from "./synchronize-ledger.js"

const scope = Object.freeze({
  environment: "testnet",
  providerIdentity: Object.freeze({
    providerType: "binance",
    providerInstanceId: "binance-primary",
    accountId: "account-testnet",
  }),
})

function createExecutionRepository({
  savedStatuses,
  savedExecutions,
  inserted,
  failStatusWriteAt,
} = {}) {
  let statusWriteCount = 0
  return {
    upsertExecution: async (input) => {
      savedExecutions.push(input)
      return { inserted }
    },
    saveSyncStatus: async (input) => {
      statusWriteCount += 1
      if (statusWriteCount === failStatusWriteAt) {
        throw new Error("progress status store unavailable")
      }
      savedStatuses.push(input)
      return input.status
    },
    getSyncStatus: async () => null,
    listExecutions: async () => [],
  }
}

function createTestLogger({ logEntries } = {}) {
  return {
    info: (entry) => logEntries.push({
      level: "info",
      ...entry,
    }),
    warn: (entry) => logEntries.push({
      level: "warn",
      ...entry,
    }),
    error: (entry) => logEntries.push({
      level: "error",
      ...entry,
    }),
  }
}

function createSynchronizationRepositories({ savedStatuses, savedExecutions, savedPages, savedRebuilds, inserted, failStatusWriteAt } = {}) {
  const positionRepository = {
    beginRebuild: async (input) => savedRebuilds.push(["begin", input]),
    completeRebuild: async (input) => savedRebuilds.push(["complete", input]),
    applyFillPage: async (input) => {
      savedPages.push(input)
      return { applied: inserted }
    },
  }
  return {
    executionRepository: createExecutionRepository({
      savedStatuses,
      savedExecutions,
      inserted,
      failStatusWriteAt,
    }),
    orderRepository: {
      upsertHistorical: async () => null,
      findByExchangeOrderIdentity: async () => null,
      getOldestPendingOrderId: async () => null,
      listPendingOrders: async () => [],
      applyFillPage: async () => ({
        ordersUpdated: 0,
        fillsReconciled: 0,
      }),
      canRemoveReconciledTerminalOrder: async () => true,
      removeReconciledTerminalOrder: async () => true,
    },
    cursorRepository: {
      get: async () => ({
        lastOrderId: null,
        lastTradeId: null,
      }),
      saveOrderCursor: async () => null,
      saveTradeCursor: async () => null,
      beginHistoryReconciliation: async (input) => positionRepository.beginRebuild({
        scope: { providerIdentity: input.providerIdentity,
environment: input.environment },
        symbol: input.symbol,
        updatedAt: input.updatedAt,
      }),
      markHistoryReconciled: async (input) => positionRepository.completeRebuild({
        scope: { providerIdentity: input.providerIdentity,
environment: input.environment },
        symbol: input.symbol,
        updatedAt: input.updatedAt,
        coverage: {
          complete: false,
          retentionVerified: false,
          reason: "The broker API does not expose a verifiable earliest history retention boundary.",
        },
      }),
    },
    positionRepository,
  }
}

function createDependencies({ synchronizeAccountHistoryUseCase, inserted = true, failStatusWriteAt, missingRequiredStores = [] } = {}) {
  const savedStatuses = []
  const logEntries = []
  const savedExecutions = []
  const savedPages = []
  const savedRebuilds = []
  const repositories = createSynchronizationRepositories({
    savedStatuses,
    savedExecutions,
    savedPages,
    savedRebuilds,
    inserted,
    failStatusWriteAt,
  })
  const service = createLedgerSynchronization({
    ...repositories,
    positionRepositories: [repositories.positionRepository],
    missingRequiredStores,
    synchronizeAccountHistoryUseCase,
    logger: createTestLogger({ logEntries }),
    now: () => 1_800_000_000_000,
    idFactory: () => "ledger-run-1",
  })
  return {
    service,
    savedStatuses,
    savedExecutions,
    savedPages,
    savedRebuilds,
    logEntries,
  }
}

function createHistoryOrder(symbol) {
  const baseCode = symbol.replace("USDT", "")
  const baseAsset = new Asset({
    id: baseCode.toLowerCase(),
    code: baseCode,
  })
  const quoteAsset = new Asset({
    id: "usdt",
    code: "USDT",
  })
  const market = new Market({
    venue: "binance",
    symbol,
    baseAsset,
    quoteAsset,
  })
  return new CanonicalOrder({
    ...scope.providerIdentity,
    clientOrderId: `history-${symbol}`,
    brokerOrderId: "1",
    market,
    side: "BUY",
    type: "LIMIT",
    limitPrice: new Money({
      amount: "1",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "1",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "OPEN",
    createdAt: 1,
    updatedAt: 1,
  })
}

function createSyncInput(overrides = {}) {
  const input = {
    ...scope,
    broker: {
      getCanonicalOrderHistory: async () => ({
        ok: true,
        data: [],
      }),
      getOpenOrders: async () => ({
        ok: true,
        data: [],
      }),
      getCanonicalOrder: async () => ({
        ok: true,
        data: null,
      }),
      getFills: async () => ({
        ok: true,
        data: [],
      }),
    },
    ...overrides,
  }
  const methodByCapability = {
    READ_CANONICAL_ORDER_HISTORY: "getCanonicalOrderHistory",
    READ_CANONICAL_ORDER: "getCanonicalOrder",
    READ_FILLS: "getFills",
    READ_OPEN_ORDERS: "getOpenOrders",
  }
  input.broker.capabilities = {
    getStatus: ({ type }) => {
      const method = methodByCapability[type]
      return method && typeof input.broker[method] === "function"
        ? "SUPPORTED"
        : "UNSUPPORTED"
    },
  }
  return input
}

function createSuccessfulSynchronization() {
  return async ({ fillRepository, environment }) => {
    await fillRepository.upsertPage({
      canonicalFills: [{
        id: "binance:DOGEUSDT:trade-1",
        tradeId: "1",
        brokerOrderId: "1",
        market: { id: "binance:DOGEUSDT" },
      }],
      environment,
      orderId: "1",
      lastTradeId: "1",
      updatedAt: "2026-12-19T03:00:00.000Z",
    })
    return {
      ok: true,
      data: {
        marketsAttempted: ["DOGEUSDT"],
        marketsQueried: ["DOGEUSDT"],
        marketsFailed: [],
        ordersObserved: 2,
        fillsObserved: 3,
        fillsPersisted: 3,
      },
    }
  }
}

it("projects broker fill pages and reports a completed synchronization without per-fill writes", async () => {
  const dependencies = createDependencies({
    synchronizeAccountHistoryUseCase: createSuccessfulSynchronization(),
  })
  const result = await dependencies.service.synchronize(createSyncInput())

  assert.equal(result.status, "completed", "A fully successful broker-history import must be reported as completed.")
  assert.equal(result.executionsInserted, 1, "The synchronization result must expose newly persisted execution count.")
  assert.equal(dependencies.savedExecutions.length, 0, "Compact synchronization must never persist individual executions.")
  assert.equal(dependencies.savedPages.length, 1, "One broker page must be applied through the compact position repository.")
  assert.equal(dependencies.savedStatuses.at(-1).status.status, "completed", "The final synchronization status must be durable.")
})

it("reports partial completion when some markets succeed and others fail", async () => {
  const dependencies = createDependencies({
    synchronizeAccountHistoryUseCase: async () => ({
      ok: false,
      errors: [{
        code: "HARVESTER_ACCOUNT_HISTORY_SYNCHRONIZATION_FAILED",
        message: "One market history page failed.",
        historyDiagnostics: {
          marketsAttempted: ["DOGEUSDT", "BTCUSDT"],
          marketsQueried: ["DOGEUSDT"],
          marketsFailed: ["BTCUSDT"],
          fillsObserved: 4,
          fillsPersisted: 2,
        },
      }],
    }),
  })
  const result = await dependencies.service.synchronize(createSyncInput())

  assert.equal(result.status, "partially_completed", "Successful markets must remain usable when another market fails.")
  assert.deepEqual(result.marketsFailed, ["BTCUSDT"], "The synchronization result must identify failed markets.")
})

it("reports failure when no market history was imported", async () => {
  const providerError = Object.assign(new Error("duplicate history record"), {
    name: "MongoServerError",
    code: 11000,
  })
  const aggregateCause = new AggregateError([providerError], "One or more configured-market history scans failed")
  const synchronizationError = Object.assign(
    new Error("Account history synchronization failed for 1 of 1 configured markets", {
      cause: aggregateCause,
    }),
    {
      name: "AccountHistorySynchronizationError",
      code: "HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED",
      historyDiagnostics: {
        marketsAttempted: ["DOGEUSDT"],
        marketsQueried: [],
        marketsFailed: ["DOGEUSDT"],
      },
    },
  )
  const dependencies = createDependencies({
    synchronizeAccountHistoryUseCase: async () => ({
      ok: false,
      errors: [synchronizationError],
    }),
  })
  const result = await dependencies.service.synchronize(createSyncInput())

  assert.equal(result.status, "failed", "A synchronization with no successfully queried markets must be reported as failed.")
  assert.equal(result.errorCode, "HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED",
    "The durable status must retain the canonical result-envelope error code.")
  assert.deepEqual(result.marketsFailed, ["DOGEUSDT"],
    "The durable status must preserve failed-market diagnostics from errors[0].")
  const failureLog = dependencies.logEntries.find((entry) =>
    entry.message === "Ledger history synchronization failed")
  assert.equal(failureLog.errorCode, "HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED",
    "A failed broker-history result must retain its stable error code in Harvester logs.")
  assert.deepEqual(failureLog.marketsFailed, ["DOGEUSDT"],
    "A failed sync log must identify the market that did not import.")
  assert.deepEqual(failureLog.causeChain, [
    {
      name: "AccountHistorySynchronizationError",
      code: "HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED",
    },
    {
      name: "AggregateError",
      code: null,
    },
    {
      name: "MongoServerError",
      code: 11000,
    },
  ], "A failed sync log must retain the native MongoDB cause instead of dropping the errors-array envelope.")
})

it("prevents concurrent synchronizations for the same provider account", async () => {
  let finishSynchronization
  const synchronization = new Promise((resolve) => {
    finishSynchronization = resolve
  })
  let invocationCount = 0
  let resolveInvocation
  const invocationStarted = new Promise((resolve) => {
    resolveInvocation = resolve
  })
  const dependencies = createDependencies({
    synchronizeAccountHistoryUseCase: async () => {
      invocationCount += 1
      resolveInvocation()
      await synchronization
      return {
        ok: true,
        data: {
          marketsAttempted: ["DOGEUSDT"],
          marketsQueried: ["DOGEUSDT"],
          marketsFailed: [],
        },
      }
    },
  })
  const first = dependencies.service.synchronize(createSyncInput())
  await invocationStarted
  const second = await dependencies.service.synchronize(createSyncInput())

  assert.equal(second.status, "already_running", "A second request for the same account must not start a competing broker-history scan.")
  assert.equal(invocationCount, 1, "Only one broker-history synchronization may run for one account at a time.")
  finishSynchronization()
  const completed = await first
  assert.equal(completed.status, "completed", "The original synchronization must finish normally after a concurrent request is rejected.")
})

it("allows different provider accounts to synchronize independently", async () => {
  let finishFirst
  let finishSecond
  const firstWait = new Promise((resolve) => {
    finishFirst = resolve
  })
  const secondWait = new Promise((resolve) => {
    finishSecond = resolve
  })
  const dependencies = createDependencies({
    synchronizeAccountHistoryUseCase: async ({ providerIdentity }) => {
      await (providerIdentity.accountId === "account-testnet" ? firstWait : secondWait)
      return {
        ok: true,
        data: {
          marketsAttempted: ["DOGEUSDT"],
          marketsQueried: ["DOGEUSDT"],
          marketsFailed: [],
        },
      }
    },
  })
  const first = dependencies.service.synchronize(createSyncInput())
  const second = dependencies.service.synchronize(createSyncInput({
    providerIdentity: {
      ...scope.providerIdentity,
      accountId: "account-secondary",
    },
  }))
  await Promise.resolve()

  finishFirst()
  finishSecond()
  const results = await Promise.all([first, second])
  assert.deepEqual(results.map((result) => result.status), ["completed", "completed"], "Different accounts must not block one another's history synchronization.")
})

it("releases the account synchronization guard after failure so a retry can run", async () => {
  let attempt = 0
  const dependencies = createDependencies({
    synchronizeAccountHistoryUseCase: async () => {
      attempt += 1
      if (attempt === 1) {
        throw new Error("Temporary broker history failure")
      }
      return {
        ok: true,
        data: {
          marketsAttempted: ["DOGEUSDT"],
          marketsQueried: ["DOGEUSDT"],
          marketsFailed: [],
        },
      }
    },
  })
  const failed = await dependencies.service.synchronize(createSyncInput())
  const retried = await dependencies.service.synchronize(createSyncInput())

  assert.equal(failed.status, "failed", "An unexpected broker exception must be reported as a failed synchronization.")
  assert.equal(retried.status, "completed", "A retry must be allowed after the failed synchronization releases its account guard.")
  assert.equal(attempt, 2, "The retry must execute a new broker-history synchronization.")
})


it("rejects invalid scope identity and invalid broker-history inputs", async () => {
  const dependencies = createDependencies({
    synchronizeAccountHistoryUseCase: async () => ({
      ok: true,
      data: {},
    }),
  })
  assert.throws(() => dependencies.service.start(createSyncInput({ environment: "paper" })), /environment must be testnet or live/)
  assert.throws(() => dependencies.service.start(createSyncInput({
    providerIdentity: {
      ...scope.providerIdentity,
      accountId: " account-testnet ",
    },
  })), /stable accountId/)
  assert.throws(() => dependencies.service.start(createSyncInput({ broker: {} })), /canonical broker order and fill readers/)
  const accountOnlyStart = dependencies.service.start(createSyncInput())
  assert.equal(accountOnlyStart.status, "running",
    "Ledger must accept account-scoped history without receiving a configured market list or metadata resolver.")
})

it("allows brokers without the optional current open-order reader", async () => {
  const dependencies = createDependencies({
    synchronizeAccountHistoryUseCase: async ({ skipOpenOrdersSnapshot }) => {
      assert.equal(skipOpenOrdersSnapshot, true,
        "A broker without READ_OPEN_ORDERS must skip only the optional current open-order snapshot.")
      return {
        ok: true,
        data: {
          marketsAttempted: ["DOGEUSDT"],
          marketsQueried: ["DOGEUSDT"],
          marketsFailed: [],
        },
      }
    },
  })
  const broker = { ...createSyncInput().broker }
  delete broker.getOpenOrders
  const result = await dependencies.service.synchronize(createSyncInput({ broker }))

  assert.equal(result.status, "completed",
    "Canonical order/fill history must remain available when a provider has no optional open-order method.")
})
 
it("counts duplicate executions and rejects fills outside the active synchronization scope", async () => {
  const duplicate = createDependencies({
    inserted: false,
    synchronizeAccountHistoryUseCase: async ({ fillRepository, environment }) => {
      await fillRepository.upsertPage({
        canonicalFills: [{
          id: "same",
          tradeId: "1",
          brokerOrderId: "1",
          market: { id: "binance:DOGEUSDT" },
        }],
        environment,
        orderId: "1",
        lastTradeId: "1",
        updatedAt: "2026-12-19T03:00:00.000Z",
      })
      return {
        ok: true,
        data: {},
      }
    },
  })
  const result = await duplicate.service.synchronize(createSyncInput())
  assert.equal(result.executionsDuplicate, 1)

  const invalid = createDependencies({
    synchronizeAccountHistoryUseCase: async ({ fillRepository }) => {
      await fillRepository.upsertPage({
        canonicalFills: [],
        environment: "testnet",
        orderId: "1",
        lastTradeId: "1",
        updatedAt: "2026-12-19T03:00:00.000Z",
      })
      return {
        ok: true,
        data: {},
      }
    },
  })
  const failed = await invalid.service.synchronize(createSyncInput())
  assert.equal(failed.status, "failed")
  assert.equal(failed.errorCode, "LEDGER_SYNCHRONIZATION_FAILED")
})

it("exposes persisted status when no synchronization remains active", async () => {
  const dependencies = createDependencies({
    synchronizeAccountHistoryUseCase: async () => ({
      ok: true,
      data: {},
    }),
  })
  const current = await dependencies.service.getStatus(scope)
  assert.equal(current, null)
})

it("logs nested synchronization causes and tolerates diagnostic logger failures", async () => {
  const logger = {
    info() { throw new Error("logger unavailable") },
    warn() { throw new Error("logger unavailable") },
    error() { throw new Error("logger unavailable") },
  }
  const service = createLedgerSynchronization({
    executionRepository: {
      upsertExecution: async () => ({ inserted: false }),
      saveSyncStatus: async () => {},
      getSyncStatus: async () => null,
      listExecutions: async () => [],
    },
    orderRepository: {
      upsertHistorical: async () => null,
      findByExchangeOrderIdentity: async () => null,
      getOldestPendingOrderId: async () => null,
      listPendingOrders: async () => [],
      applyFillPage: async () => ({ ordersUpdated: 0,
fillsReconciled: 0 }),
      canRemoveReconciledTerminalOrder: async () => true,
      removeReconciledTerminalOrder: async () => true,
    },
    cursorRepository: {
      get: async () => null,
      saveOrderCursor: async () => null,
      saveTradeCursor: async () => null,
      beginHistoryReconciliation: async () => null,
      markHistoryReconciled: async () => null,
    },
    positionRepositories: [{ applyFillPage: async () => ({ applied: false }) }],
    synchronizeAccountHistoryUseCase: async () => {
      const root = new Error("root cause")
      const error = new Error("broker failure", { cause: root })
      error.errors = [new TypeError("nested failure")]
      throw error
    },
    logger,
    now: () => 1_800_000_000_000,
    idFactory: () => "run-logger-failure",
  })
  const result = await service.synchronize(createSyncInput())
  assert.equal(result.status, "failed")
})

it("reports a failed synchronization when durable running-status persistence fails", async () => {
  let writes = 0
  const executionRepository = {
    upsertExecution: async () => ({ inserted: false }),
    saveSyncStatus: async () => {
      writes += 1
      if (writes === 1) {
        throw new Error("status store unavailable")
      }
    },
    getSyncStatus: async () => null,
    listExecutions: async () => [],
  }
  const service = createLedgerSynchronization({
    executionRepository,
    orderRepository: {
      upsertHistorical: async () => null,
      findByExchangeOrderIdentity: async () => null,
      getOldestPendingOrderId: async () => null,
      listPendingOrders: async () => [],
      applyFillPage: async () => ({ ordersUpdated: 0,
fillsReconciled: 0 }),
      canRemoveReconciledTerminalOrder: async () => true,
      removeReconciledTerminalOrder: async () => true,
    },
    cursorRepository: {
      get: async () => null,
      saveOrderCursor: async () => null,
      saveTradeCursor: async () => null,
      beginHistoryReconciliation: async () => null,
      markHistoryReconciled: async () => null,
    },
    positionRepositories: [{ applyFillPage: async () => ({ applied: false }) }],
    synchronizeAccountHistoryUseCase: async () => ({
      ok: true,
      data: {},
    }),
    now: () => 1_800_000_000_000,
    idFactory: () => "run-status-error",
  })
  const result = await service.synchronize(createSyncInput())
  assert.equal(result.status, "failed")
  assert.equal(result.errorCode, "LEDGER_SYNCHRONIZATION_FAILED")
})


it("persists per-market progress and preserves the last successful synchronization timestamp", async () => {
  const dependencies = createDependencies({
    synchronizeAccountHistoryUseCase: async ({ onProgress }) => {
      await onProgress?.({
        currentMarket: "DOGEUSDT",
        marketsAttempted: ["DOGEUSDT"],
        ordersObserved: 2,
        fillsObserved: 1,
        fillsPersisted: 1,
        lastPersistedOrderId: "order-12",
        lastPersistedOrderMarket: "DOGEUSDT",
        lastPersistedTradeId: "trade-17",
        lastExecutedAt: 1_800_000_000_000,
      })
      return {
        ok: true,
        data: {
          marketsAttempted: ["DOGEUSDT"],
          marketsQueried: ["DOGEUSDT"],
          marketsFailed: [],
          lastPersistedOrderId: "order-12",
          lastPersistedOrderMarket: "DOGEUSDT",
          lastPersistedTradeId: "trade-17",
          lastExecutedAt: 1_800_000_000_000,
        },
      }
    },
  })
  await dependencies.service.synchronize(createSyncInput())
  const progress = dependencies.savedStatuses.find(({ status }) =>
    status.currentMarket === "DOGEUSDT")
  const completed = dependencies.savedStatuses.at(-1).status
  assert.ok(progress, "The active market must be durably visible while history pages are being imported.")
  assert.equal(progress.status.lastPersistedOrderId, "order-12")
  assert.equal(progress.status.lastPersistedOrderMarket, "DOGEUSDT")
  assert.equal(progress.status.lastPersistedTradeId, "trade-17")
  assert.equal(progress.status.lastExecutedAt, 1_800_000_000_000)
  assert.equal(completed.lastPersistedOrderId, "order-12")
  assert.equal(completed.lastPersistedOrderMarket, "DOGEUSDT")
  assert.equal(completed.lastSuccessfulSyncAt, completed.completedAt,
    "A successful run must advance the durable last-success timestamp.")
})


it("does not abort broker-history synchronization when a progress-status write fails", async () => {
  let historySynchronizationContinued = false
  const dependencies = createDependencies({
    failStatusWriteAt: 2,
    synchronizeAccountHistoryUseCase: async ({ onProgress }) => {
      await onProgress?.({
        currentMarket: "DOGEUSDT",
        marketsAttempted: ["DOGEUSDT"],
      })
      historySynchronizationContinued = true
      return {
        ok: true,
        data: {
          marketsAttempted: ["DOGEUSDT"],
          marketsQueried: ["DOGEUSDT"],
          marketsFailed: [],
        },
      }
    },
  })

  const result = await dependencies.service.synchronize(createSyncInput())

  assert.equal(historySynchronizationContinued, true,
    "A non-authoritative progress snapshot failure must not abort exchange-history retrieval.")
  assert.equal(result.status, "completed",
    "Successful exchange-history retrieval and final status persistence must complete despite a failed intermediate progress write.")
  assert.equal(dependencies.savedStatuses.at(-1).status.status, "completed",
    "The final synchronization status must remain durably available.")
  const progressFailureLog = dependencies.logEntries.find((entry) =>
    entry.message === "Ledger history synchronization progress could not be persisted")
  assert.ok(progressFailureLog, "A failed progress snapshot must remain visible as a diagnostic warning.")
  assert.equal(progressFailureLog.level, "warn")
  assert.equal(progressFailureLog.errorName, "Error")
})


it("continues scanning later markets after a progress-status write fails in the real history synchronizer", async () => {
  const orderMarkets = []
  const tradeMarkets = []
  const dependencies = createDependencies({
    failStatusWriteAt: 2,
  })
  const result = await dependencies.service.synchronize(createSyncInput({
    broker: {
      getExchangeMarkets: async () => ({
        ok: true,
        data: [createHistoryOrder("DOGEUSDT").market, createHistoryOrder("LINKUSDT").market],
      }),
      getCanonicalOrderHistory: async ({ symbol }) => {
        orderMarkets.push(symbol)
        return {
          ok: true,
          data: [createHistoryOrder(symbol)],
        }
      },
      getOpenOrders: async () => ({
        ok: true,
        data: [],
      }),
      getCanonicalOrder: async () => ({
        ok: true,
        data: null,
      }),
      getFills: async ({ symbol }) => {
        tradeMarkets.push(symbol)
        return {
          ok: true,
          data: [],
        }
      },
    },
  }))

  assert.equal(result.status, "completed",
    `A failed observational progress write must not fail a complete broker-history scan: ${JSON.stringify({
      result,
      logEntries: dependencies.logEntries,
    })}`)
  assert.deepEqual(dependencies.savedRebuilds.map(([operation, input]) => [operation, input.symbol]), [
    ["begin", "DOGEUSDT"], ["complete", "DOGEUSDT"],
    ["begin", "LINKUSDT"], ["complete", "LINKUSDT"],
  ], "A first synchronization must stage and promote each broker-listed market through the compact projection rebuild path.")
  assert.deepEqual(orderMarkets, ["DOGEUSDT", "LINKUSDT"], "The real synchronizer must query order history for every broker-listed market.")
  assert.deepEqual(tradeMarkets, ["DOGEUSDT", "LINKUSDT"], "The real synchronizer must query trade history for every configured market.")
  assert.equal(dependencies.savedStatuses.at(-1).status.status, "completed", "Final synchronization status must remain durably persisted.")
  assert.ok(dependencies.logEntries.some(({ message, level }) =>
    message === "Ledger history synchronization progress could not be persisted" && level === "warn"),
  "The failed progress snapshot must remain visible as a warning.")
})


it("reports partial completion when a required store is unavailable but the available store syncs", async () => {
  const dependencies = createDependencies({
    synchronizeAccountHistoryUseCase: createSuccessfulSynchronization(),
    missingRequiredStores: ["sqlite"],
  })
  const result = await dependencies.service.synchronize(createSyncInput())
  assert.equal(result.status, "partially_completed")
  assert.equal(result.errorCode, "LEDGER_REQUIRED_STORE_UNAVAILABLE")
  assert.deepEqual(result.missingRequiredStores, ["sqlite"])
  assert.equal(dependencies.savedPages.length, 1, "The available store must still receive the broker-derived position projection.")
})


it("delegates account history without passing strategy market configuration into Ledger synchronization", async () => {
  let forwardedInput
  const dependencies = createDependencies({
    synchronizeAccountHistoryUseCase: async (input) => {
      forwardedInput = input
      return {
        ok: true,
        data: {
          marketsAttempted: [],
          marketsQueried: [],
          marketsFailed: [],
        },
      }
    },
  })

  await dependencies.service.synchronize(createSyncInput({
    symbols: ["DOGEUSDT"],
  }))

  assert.equal(Object.hasOwn(forwardedInput, "symbols"), false,
    "Ledger must not receive or filter a strategy-derived market list.")
  assert.equal(Object.hasOwn(forwardedInput, "getMarketMetadata"), false,
    "Ledger must delegate broker market discovery and metadata resolution to the account-history use case.")
})


it("aggregates multiple synchronization errors without dropping their causes", () => {
  const errors = [
    new Error("first broker failure"),
    new Error("second broker failure"),
  ]
  const resolved = resolveSynchronizationError({
    result: {
      errors,
    },
  })

  assert.ok(resolved instanceof AggregateError)
  assert.deepEqual(resolved.errors, errors)
})

it("preserves an unavailable open-orders snapshot in synchronization status diagnostics", () => {
  const diagnostics = {
    openOrdersSnapshotAvailable: false,
    failures: [{
      symbol: "BTCUSDT",
      errorCode: "BROKER_HISTORY_UNAVAILABLE",
    }],
  }
  const status = createCompletedStatus({
    runId: "run-status-diagnostics",
    startedAt: 1,
    completedAt: 2,
    status: "partially_completed",
    diagnostics,
  })

  assert.equal(status.openOrdersSnapshotAvailable, false)
  assert.deepEqual(status.historyDiagnostics, diagnostics)
})
