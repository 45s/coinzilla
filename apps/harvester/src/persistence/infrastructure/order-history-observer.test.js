import assert from "node:assert/strict"
import test from "node:test"
import { EventBus } from "@coinzilla/event-bus"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { createOrderHistoryObserver } from "./create-order-history-observer.js"
import { createOrderHistoryEventData } from "../../../test-support/order-history-fixtures.js"

function publishOrderLifecycleFixtures(eventBus) {
  const publish = ({ name, data }) => eventBus.publish({
    name,
    source: "harvester",
    data,
  })
  publish({
    name: HARVESTER_EVENT_NAMES.ORDER_SUBMITTED,
    data: createOrderHistoryEventData({
    status: "FILLED",
    executedQuantity: "1.0000",
    remainingQuantity: "0.0000",
    }),
  })
  publish({
    name: HARVESTER_EVENT_NAMES.ORDER_UPDATED,
    data: createOrderHistoryEventData(),
  })
  publish({
    name: HARVESTER_EVENT_NAMES.ORDER_UPDATED,
    data: createOrderHistoryEventData({
    executedQuantity: "1.0000",
    remainingQuantity: "0.0000",
    status: "FILLED",
    updatedAt: 200,
    }),
  })
  publish({
    name: HARVESTER_EVENT_NAMES.ORDER_CANCELLED,
    data: createOrderHistoryEventData({
    status: "CANCELED",
    executedQuantity: "0.2500",
    }),
  })
  publish({
    name: HARVESTER_EVENT_NAMES.ORDER_CANCEL_FAILED,
    data: createOrderHistoryEventData({
    status: "UNKNOWN",
    executedQuantity: "0.2500",
    }),
  })
  publish({
    name: HARVESTER_EVENT_NAMES.ORDER_SUBMITTED,
    data: createOrderHistoryEventData({
    status: "OPEN",
    executedQuantity: "0.0000",
    remainingQuantity: "1.0000",
    }),
  })
}

test("projects immediate acknowledgements, partial fills, final fills, and partial cancellations", async (t) => {
  const eventBus = new EventBus()
  const records = []
  const repository = {
    upsert: async (record) => {
      records.push(record)
      return record
    },
  }
  const observer = createOrderHistoryObserver({
    eventBus,
    repository,
    environment: "testnet",
  })
  t.after(async () => {
    await observer.close()
    await eventBus.close()
  })

  publishOrderLifecycleFixtures(eventBus)

  await eventBus.flush()
  const result = await observer.flush()

  assert.equal(result.ok, true, "Valid order lifecycle events must drain without projection errors.")
  assert.equal(records.length, 5, "Only orders with positive cumulative execution must be projected.")
  assert.equal(records[0].status, "FILLED", "A fully filled acknowledgement must be persisted immediately.")
  assert.equal(records[1].executedQuantity, "0.2500", "A partial fill must be persisted from the canonical order update.")
  assert.equal(records[2].status, "FILLED", "The final fill must update the same logical order identity.")
  assert.equal(records[3].status, "CANCELED", "A partially filled order must retain its later cancellation state.")
  assert.equal(records[4].status, "UNKNOWN", "A partially filled order must retain an unconfirmed cancellation state.")
})

test("bounds pending writes and reports queue overflow without throwing into EventBus", async (t) => {
  const eventBus = new EventBus()
  const logEntries = []
  let releaseWrite
  const blockedWrite = new Promise((resolve) => {
    releaseWrite = resolve
  })
  const repository = {
    upsert: async () => blockedWrite,
  }
  const observer = createOrderHistoryObserver({
    eventBus,
    repository,
    environment: "testnet",
    maxPending: 1,
    logger: {
      error: (entry) => logEntries.push(entry),
    },
  })
  t.after(async () => {
    releaseWrite()
    await observer.close()
    await eventBus.close()
  })

  eventBus.publish({
    name: HARVESTER_EVENT_NAMES.ORDER_UPDATED,
    source: "harvester",
    data: createOrderHistoryEventData(),
  })
  eventBus.publish({
    name: HARVESTER_EVENT_NAMES.ORDER_UPDATED,
    source: "harvester",
    data: createOrderHistoryEventData({
      clientOrderId: "harvester-BTCUSDT-002",
    }),
  })
  await eventBus.flush()

  assert.equal(observer.getDiagnostics().pendingCount, 1, "The observer must not exceed its configured write queue bound.")
  assert.equal(observer.getDiagnostics().droppedCount, 1, "Queue overflow must be counted as an observable history gap.")
  assert.equal(logEntries[0].errorCode, "HARVESTER_ORDER_HISTORY_QUEUE_FULL", "Queue overflow must emit a stable diagnostic code.")

  releaseWrite()
  await observer.flush()
})

test("isolates repository failures without rejecting EventBus delivery", async (t) => {
  const eventBus = new EventBus()
  const logEntries = []
  const repository = {
    upsert: async () => {
      throw new Error("database filename must not be logged")
    },
  }
  const observer = createOrderHistoryObserver({
    eventBus,
    repository,
    environment: "testnet",
    logger: {
      error: (entry) => logEntries.push(entry),
    },
  })
  t.after(async () => {
    await observer.close()
    await eventBus.close()
  })

  const publication = eventBus.publish({
    name: HARVESTER_EVENT_NAMES.ORDER_UPDATED,
    source: "harvester",
    data: createOrderHistoryEventData(),
  })
  assert.equal(publication.ok, true, "A history repository failure must not reject the order lifecycle publisher.")
  await eventBus.flush()
  const result = await observer.flush()

  assert.equal(result.ok, false, "A failed database projection must be visible to the observer flush result.")
  assert.equal(logEntries.length, 1, "A failed projection must be reported exactly once.")
  assert.equal(logEntries[0].message, "Order history projection failed", "Projection diagnostics must use a stable message.")
  assert.equal(logEntries[0].errorMessage, undefined, "Raw database errors must not leak paths or provider details.")
})

test("drains accepted writes on close and unsubscribes before later events", async (t) => {
  const eventBus = new EventBus()
  let releaseWrite
  let writes = 0
  const blockedWrite = new Promise((resolve) => {
    releaseWrite = resolve
  })
  const repository = {
    upsert: async () => {
      writes += 1
      return blockedWrite
    },
  }
  const observer = createOrderHistoryObserver({
    eventBus,
    repository,
    environment: "testnet",
  })
  t.after(async () => {
    releaseWrite()
    await observer.close()
    await eventBus.close()
  })

  eventBus.publish({
    name: HARVESTER_EVENT_NAMES.ORDER_UPDATED,
    source: "harvester",
    data: createOrderHistoryEventData(),
  })
  await eventBus.flush()
  const closePromise = observer.close()
  let closeFinished = false
  closePromise.then(() => {
    closeFinished = true
  })
  await Promise.resolve()

  assert.equal(writes, 1, "The accepted order update must be queued exactly once.")
  assert.equal(closeFinished, false, "Observer close must wait for accepted database writes to drain.")
  releaseWrite()
  await closePromise
  eventBus.publish({
    name: HARVESTER_EVENT_NAMES.ORDER_UPDATED,
    source: "harvester",
    data: createOrderHistoryEventData({
      clientOrderId: "harvester-BTCUSDT-002",
    }),
  })
  await eventBus.flush()

  assert.equal(writes, 1, "Events published after observer close must not enqueue database writes.")
})

function assertOrderHistoryFailureDiagnostic({ diagnostic, expectedField, expectedData }) {
  assert.equal(diagnostic.component, "order-history-observer", "Diagnostics must identify the failing component.")
  assert.equal(diagnostic.operation, "mapping", "Diagnostics must identify the failing mapping operation.")
  assert.equal(diagnostic.persistenceStage, "mapping", "Diagnostics must retain the persistence stage.")
  assert.equal(diagnostic.errorCode, "HARVESTER_ORDER_HISTORY_RECORD_INVALID", "Diagnostics must retain the stable error code.")
  assert.equal(diagnostic.field, expectedField, "Diagnostics must expose the safe validation field.")
  assert.equal(diagnostic.symbol, expectedData.market.symbol, "Diagnostics must identify the affected market.")
  assert.equal(diagnostic.eventSource, "harvester", "Diagnostics must identify the event source.")
  assert.equal(typeof diagnostic.sourceEventTimestamp, "string", "Diagnostics must retain the source event timestamp.")
  assert.equal(diagnostic.eventName, HARVESTER_EVENT_NAMES.ORDER_UPDATED, "Diagnostics must identify the lifecycle event.")
  assert.equal(typeof diagnostic.eventId, "string", "Diagnostics must retain the event correlation identity.")
  assert.equal(diagnostic.providerInstanceId, expectedData.providerInstanceId, "Diagnostics must retain the safe provider identity.")
  assert.equal(diagnostic.accountId, expectedData.accountId, "Diagnostics must retain the safe account identity.")
  assert.equal(diagnostic.clientOrderId, expectedData.clientOrderId, "Diagnostics must retain the safe client-order identity.")
}

test("includes safe validation fields and order context in mapping-failure diagnostics", async (t) => {
  const eventBus = new EventBus()
  const logEntries = []
  const observer = createOrderHistoryObserver({
    eventBus,
    repository: { upsert: async (record) => record },
    environment: "testnet",
    logger: {
      error: (entry) => logEntries.push(entry),
    },
  })
  t.after(async () => {
    await observer.close()
    await eventBus.close()
  })

  const invalidProviderData = createOrderHistoryEventData({
    providerInstanceId: "",
  })
  const validMarketData = createOrderHistoryEventData()
  const invalidMarketData = createOrderHistoryEventData({
    market: {
      ...validMarketData.market,
      baseAsset: {
        ...validMarketData.market.baseAsset,
        code: "",
      },
    },
  })
  for (const data of [invalidProviderData, invalidMarketData]) {
    eventBus.publish({
      name: HARVESTER_EVENT_NAMES.ORDER_UPDATED,
      source: "harvester",
      data,
    })
  }
  await eventBus.flush()
  const result = await observer.flush()

  assert.equal(result.ok, false, "Invalid order records must fail the history projection.")
  assert.equal(result.errors.length, 2, "Both invalid records must retain their validation errors.")
  assert.equal(result.errors[0].context.field, "providerInstanceId", "The first domain error must retain the invalid provider field.")
  assert.equal(result.errors[1].context.field, "market.baseAsset.code", "The second domain error must retain the nested market field.")
  assert.equal(logEntries.length, 2, "Each invalid event must produce one diagnostic.")

  assertOrderHistoryFailureDiagnostic({
    diagnostic: logEntries[0],
    expectedField: "providerInstanceId",
    expectedData: invalidProviderData,
  })
  assertOrderHistoryFailureDiagnostic({
    diagnostic: logEntries[1],
    expectedField: "market.baseAsset.code",
    expectedData: invalidMarketData,
  })
})

test("retains safe database provider operation context in order-history failure diagnostics", async (t) => {
  const eventBus = new EventBus()
  const logEntries = []
  const providerFailure = Object.assign(new Error("private database path must not be logged"), {
    code: "DB_PROVIDER_OPERATION_FAILED",
    context: {
      operation: "upsert",
      collection: "orders",
      databasePath: "C:/private/secret.sqlite",
    },
    cause: Object.assign(new Error("private sqlite error"), {
      name: "SqliteProviderError",
      code: "SQLITE_BUSY",
    }),
  })
  const observer = createOrderHistoryObserver({
    eventBus,
    repository: {
      upsert: async () => {
        throw providerFailure
      },
    },
    environment: "testnet",
    logger: {
      error: (entry) => logEntries.push(entry),
    },
  })
  t.after(async () => {
    await observer.close()
    await eventBus.close()
  })

  eventBus.publish({
    name: HARVESTER_EVENT_NAMES.ORDER_UPDATED,
    source: "harvester",
    data: createOrderHistoryEventData(),
  })
  await eventBus.flush()
  await observer.flush()

  assert.equal(logEntries[0].errorCode, "DB_PROVIDER_OPERATION_FAILED",
    "The observer must retain the provider's stable failure code.")
  assert.equal(logEntries[0].providerOperation, "upsert",
    "The observer must identify the failed database operation.")
  assert.equal(logEntries[0].providerCollection, "orders",
    "The observer must identify the affected database collection.")
  assert.deepEqual(logEntries[0].providerCauseChain, [
    {
      name: "Error",
      code: "DB_PROVIDER_OPERATION_FAILED",
      safeMessage: "database provider operation failed",
    },
    {
      name: "SqliteProviderError",
      code: "SQLITE_BUSY",
      safeMessage: "database is busy",
    },
  ], "The observer must preserve safe nested provider error codes.")
  assert.equal(JSON.stringify(logEntries[0]).includes("private"), false,
    "Database paths and arbitrary provider error messages must never leak into logs.")
})

function assertOrderHistoryPersistenceFailureDiagnostic({ diagnostic } = {}) {
  assert.equal(diagnostic.strategyId, "legacy-position-reducer")
  assert.equal(diagnostic.sessionId, "session-safe-001")
  assert.equal(diagnostic.runId, "run-safe-001")
  assert.equal(diagnostic.marketEventId, "market-event-safe-001")
  assert.equal(diagnostic.evaluationId, "evaluation-safe-001")
  assert.equal(diagnostic.decisionId, "decision-safe-001")
  assert.equal(diagnostic.intentId, "intent-safe-001")
  assert.equal(diagnostic.executionId, "execution-safe-001")
  assert.equal(diagnostic.tradeId, "trade-safe-001")
  assert.equal(diagnostic.side, "SELL")
  assert.equal(diagnostic.quantity, "0.0100")
  assert.equal(diagnostic.price, "0.12345678")
  assert.equal(diagnostic.causeName, "TypeError")
  assert.equal(
    diagnostic.stackLocation,
    "order-history-repository.js:123:45",
    "The first safe application stack frame must identify the failing source location.",
  )
  assert.equal(Number.isFinite(diagnostic.durationMs), true)
  assert.equal(diagnostic.retryable, false)
  assert.equal(JSON.stringify(diagnostic).includes("C:/"), false)
  assert.equal(JSON.stringify(diagnostic).includes("C:\\\\"), false)
}

test("includes safe lifecycle correlation, cause location and write duration on persistence failure", async (t) => {
  const eventBus = new EventBus()
  const logEntries = []
  const failure = new TypeError("Cannot read properties of undefined (reading 'status')")
  failure.stack = [
    "TypeError: Cannot read properties of undefined (reading 'status')",
    "    at upsertOrderHistoryRecord (C:\\apps\\harvester\\src\\persistence\\infrastructure\\order-history-repository.js:123:45)",
  ].join("\n")
  const observer = createOrderHistoryObserver({
    eventBus,
    repository: {
      upsert: async () => {
        throw failure
      },
    },
    environment: "testnet",
    logger: {
      error: (entry) => logEntries.push(entry),
    },
  })
  t.after(async () => {
    await observer.close()
    await eventBus.close()
  })

  const orderData = createOrderHistoryEventData()
  eventBus.publish({
    name: HARVESTER_EVENT_NAMES.ORDER_UPDATED,
    source: "harvester",
    data: {
      ...orderData,
      strategyId: "legacy-position-reducer",
      sessionId: "session-safe-001",
      runId: "run-safe-001",
      marketEventId: "market-event-safe-001",
      evaluationId: "evaluation-safe-001",
      decisionId: "decision-safe-001",
      intentId: "intent-safe-001",
      executionId: "execution-safe-001",
      tradeId: "trade-safe-001",
      side: "SELL",
      quantity: "0.0100",
      price: "0.12345678",
    },
  })
  await eventBus.flush()
  await observer.flush()

  assertOrderHistoryPersistenceFailureDiagnostic({ diagnostic: logEntries[0] })
})

