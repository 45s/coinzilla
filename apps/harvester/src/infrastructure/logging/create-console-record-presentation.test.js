import assert from "node:assert/strict"
import test from "node:test"
import { createConsoleRecordPresentation } from "./create-console-record-presentation.js"

const TIMESTAMP = "2026-11-15T21:25:57.000Z"

function createRecord({ phase, status, timestamp = TIMESTAMP, correlationId = "runtime-session-1" } = {}) {
  return createConsoleRecordPresentation({
    timestamp,
    level: "info",
    method: "system",
    data: {
      message: `Harvester shutdown phase ${status.toLowerCase()}`,
      shutdownPhase: phase,
      phaseStatus: status,
      shutdownCorrelationId: correlationId,
      elapsedMs: 100,
    },
  })
}

test("includes shutdown phase and status in the console deduplication identity", () => {
  const marketIntakeStarted = createRecord({
    phase: "MARKET_INTAKE_STOP",
    status: "STARTED",
  })
  const marketWorkStarted = createRecord({
    phase: "MARKET_WORK_DRAIN",
    status: "STARTED",
  })
  const marketIntakeCompleted = createRecord({
    phase: "MARKET_INTAKE_STOP",
    status: "COMPLETED",
  })

  assert.notEqual(
    marketIntakeStarted.fingerprint,
    marketWorkStarted.fingerprint,
    "Different phase identifiers must produce different console fingerprints even when their status is identical.",
  )
  assert.notEqual(
    marketIntakeStarted.fingerprint,
    marketIntakeCompleted.fingerprint,
    "Different statuses for the same phase must produce different console fingerprints.",
  )
})

test("keeps identical terminal summaries deduplicable when diagnostic metadata or timestamps differ", () => {
  const firstRecord = createRecord({
    phase: "MARKET_INTAKE_STOP",
    status: "STARTED",
  })
  const secondRecord = createRecord({
    phase: "MARKET_INTAKE_STOP",
    status: "STARTED",
    timestamp: "2026-11-15T21:25:58.000Z",
    correlationId: "another-runtime-session",
  })

  assert.equal(
    secondRecord.fingerprint,
    firstRecord.fingerprint,
    "The deduplication identity must represent the concise terminal summary, not timestamp or omitted diagnostic details.",
  )
})

test("keeps Telegram interaction lifecycle details visible in the INFO console summary", () => {
  const record = createConsoleRecordPresentation({
    timestamp: TIMESTAMP,
    level: "info",
    method: "info",
    data: {
      message: "Telegram interaction FAILED",
      correlationId: "telegram:1201",
      interactionType: "callback",
      action: "PAUSE",
      symbol: "LINKUSDT",
      operation: "pauseMarket",
      stage: "RESPONSE_DELIVERY",
      applicationOperationInvoked: true,
      applicationOperationCompleted: true,
      stateChanged: true,
      failureClassification: "TELEGRAM_SEND_FAILED",
    },
  })

  assert.equal(record.summary.message, "Telegram interaction FAILED")
  assert.deepEqual(record.summary.details, {
    correlationId: "telegram:1201",
    interactionType: "callback",
    symbol: "LINKUSDT",
    operation: "pauseMarket",
    stage: "RESPONSE_DELIVERY",
    applicationOperationInvoked: true,
    applicationOperationCompleted: true,
    stateChanged: true,
    action: "PAUSE",
    failureClassification: "TELEGRAM_SEND_FAILED",
  })
})


test("preserves the full concrete cause and remediation for catalogued persistence failures", () => {
  const record = createConsoleRecordPresentation({
    timestamp: TIMESTAMP,
    level: "error",
    method: "error",
    data: {
      message: "Relational trading history is unavailable; legacy order history remains active",
      errorCode: "ERR_SQLITE_ERROR",
      harvesterErrorCode: "HARVESTER_ORDER_HISTORY_PERSISTENCE_FAILED",
      errorStage: "RELATIONAL_MIGRATION_V5",
      errorMessage: "SQLITE_ERROR: no such column: broker_order_id",
    },
  })

  assert.equal(record.summary.diagnostic.diagnosticId, "HARVESTER_ORDER_HISTORY_PERSISTENCE_FAILED")
  assert.equal(record.summary.diagnostic.stage, "RELATIONAL_MIGRATION_V5")
  assert.equal(record.summary.diagnostic.cause, "ERR_SQLITE_ERROR: SQLITE_ERROR: no such column: broker_order_id")
  assert.match(record.summary.details.action, /do not reset/)
})


test("keeps the offending execution and exact inventory facts visible for Ledger accounting failures", () => {
  const record = createConsoleRecordPresentation({
    timestamp: TIMESTAMP,
    level: "error",
    method: "error",
    data: {
      message: "Ledger market accounting projection is unavailable",
      symbol: "DOGEUSDT",
      errorName: "RangeError",
      errorCode: "LEDGER_SELL_EXCEEDS_REMAINING_INVENTORY",
      execution: {
        id: "execution-12",
        tradeId: "12",
        side: "SELL",
        executedAt: 1_800_000_000_000,
      },
      accountingFacts: {
        inventoryDebit: "4.01",
        remainingInventory: "4",
      },
      causeChain: [{
        name: "RangeError",
        code: "LEDGER_SELL_EXCEEDS_REMAINING_INVENTORY",
      }],
    },
  })

  assert.equal(record.summary.message, "Ledger market accounting projection is unavailable")
  assert.deepEqual(record.summary.details, {
    symbol: "DOGEUSDT",
    code: "LEDGER_SELL_EXCEEDS_REMAINING_INVENTORY",
    trade: "12",
    side: "SELL",
    debit: "4.01",
    remaining: "4",
  }, "The operator console must show the offending trade and exact inventory invariant facts in a bounded line.")
})

test("keeps safe market and provider cause details visible for Ledger history sync failures", () => {
  const record = createConsoleRecordPresentation({
    timestamp: TIMESTAMP,
    level: "error",
    method: "error",
    data: {
      message: "Ledger history synchronization failed",
      status: "failed",
      durationMs: 13_380,
      currentMarket: "DOGEUSDT",
      marketsAttempted: ["LINKUSDT", "ZROUSDT", "DOGEUSDT"],
      marketsQueried: ["LINKUSDT"],
      marketsFailed: ["ZROUSDT", "DOGEUSDT"],
      errorCode: "DB_PROVIDER_OPERATION_FAILED",
      errorName: "DatabaseProviderError",
      causeChain: [{
        name: "DatabaseProviderError",
        code: "DB_PROVIDER_OPERATION_FAILED",
      }, {
        name: "MongoServerError",
        code: 11000,
      }],
    },
  })

  assert.equal(record.summary.message, "Ledger history synchronization failed")
  assert.deepEqual(record.summary.details, {
    ms: 13_380,
    market: "DOGEUSDT",
    failed: ["ZROUSDT", "DOGEUSDT"],
    code: "DB_PROVIDER_OPERATION_FAILED",
    cause: "MongoServerError/11000",
  }, "The operator console must expose failed markets and the safe native provider cause in a bounded line.")
})


test("keeps Ledger accounting summaries safe when execution facts are incomplete", () => {
  const record = createConsoleRecordPresentation({
    timestamp: TIMESTAMP,
    level: "error",
    method: "error",
    data: {
      message: "Ledger market accounting projection is unavailable",
    },
  })

  assert.equal(record.summary.message, "Ledger market accounting projection is unavailable")
  assert.deepEqual(record.summary.details, {})
})

test("keeps Ledger history-sync summaries concise when provider context is incomplete", () => {
  const withErrorName = createConsoleRecordPresentation({
    timestamp: TIMESTAMP,
    level: "error",
    method: "error",
    data: {
      message: "Ledger history synchronization failed",
      errorName: "DatabaseProviderError",
    },
  })
  assert.deepEqual(withErrorName.summary.details, {
    cause: "DatabaseProviderError",
  })

  const withoutErrorName = createConsoleRecordPresentation({
    timestamp: TIMESTAMP,
    level: "error",
    method: "error",
    data: {
      message: "Ledger history synchronization failed",
    },
  })
  assert.deepEqual(withoutErrorName.summary.details, {})
})


test("keeps the shared console presentation domain-neutral for Ledger accounting failures", () => {
  const record = createConsoleRecordPresentation({
    timestamp: TIMESTAMP,
    level: "error",
    method: "error",
    data: {
      message: "Ledger market accounting projection is unavailable",
      symbol: "DOGEUSDT",
      errorCode: "LEDGER_SELL_EXCEEDS_REMAINING_INVENTORY",
      execution: { tradeId: "12", side: "SELL" },
      accountingFacts: { inventoryDebit: "4.01", remainingInventory: "4" },
    },
  })

  assert.deepEqual(record.summary.details, {}, "Ledger-specific fields must be formatted by the Ledger-owned presentation adapter, not shared infrastructure.")
})
