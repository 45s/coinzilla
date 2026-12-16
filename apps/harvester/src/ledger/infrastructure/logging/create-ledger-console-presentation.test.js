import assert from "node:assert/strict"
import test from "node:test"
import { createConsoleRecordPresentation } from "../../../infrastructure/logging/create-console-record-presentation.js"
import { createLedgerConsoleRecordPresentation } from "./create-ledger-console-presentation.js"

const TIMESTAMP = "2026-11-15T21:25:57.000Z"

function present(data) {
  return createLedgerConsoleRecordPresentation({
    timestamp: TIMESTAMP,
    level: "error",
    method: "error",
    data,
  })
}

test("shows the offending execution and exact inventory facts for Ledger accounting failures", () => {
  const record = present({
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
  })
  assert.deepEqual(record.summary.details, {
    symbol: "DOGEUSDT",
    code: "LEDGER_SELL_EXCEEDS_REMAINING_INVENTORY",
    executionId: "execution-12",
    executedAt: 1_800_000_000_000,
    trade: "12",
    side: "SELL",
    debit: "4.01",
    remaining: "4",
  }, "Ledger accounting diagnostics must retain the canonical execution identity, timestamp and exact facts needed to identify an oversell.")
})

test("shows failed markets and safe provider causes for Ledger history synchronization failures", () => {
  const record = present({
    message: "Ledger history synchronization failed",
    durationMs: 13_380,
    currentMarket: "DOGEUSDT",
    marketsFailed: ["ZROUSDT", null, "DOGEUSDT"],
    errorCode: "DB_PROVIDER_OPERATION_FAILED",
    errorName: "DatabaseProviderError",
    causeChain: [
      {
        name: "DatabaseProviderError",
        code: "DB_PROVIDER_OPERATION_FAILED",
      },
      {
        name: "MongoServerError",
        code: 11000,
      },
    ],
  })
  assert.deepEqual(record.summary.details, {
    ms: 13_380,
    market: "DOGEUSDT",
    failed: ["ZROUSDT", "DOGEUSDT"],
    code: "DB_PROVIDER_OPERATION_FAILED",
    cause: "MongoServerError/11000",
  }, "Ledger sync diagnostics must expose bounded market and native provider context.")
})

test("keeps Ledger accounting summaries safe when execution facts are incomplete", () => {
  const record = present({ message: "Ledger market accounting projection is unavailable" })
  assert.deepEqual(record.summary.details, {}, "Missing execution facts must not be fabricated in the operator summary.")
})

test("keeps Ledger history-sync summaries concise when provider context is incomplete", () => {
  const withErrorName = present({
    message: "Ledger history synchronization failed",
    errorName: "DatabaseProviderError",
  })
  const withoutErrorName = present({
    message: "Ledger history synchronization failed",
  })
  assert.deepEqual(
    withErrorName.summary.details,
    { cause: "DatabaseProviderError" },
    "A safe error name remains useful when the nested provider cause is absent.",
  )
  assert.deepEqual(
    withoutErrorName.summary.details,
    {},
    "Missing provider context must remain explicitly absent.",
  )
})


test("passes through non-Ledger and non-object records unchanged", () => {
  for (const data of [null, []]) {
    const input = {
      timestamp: TIMESTAMP,
      level: "info",
      method: "info",
      data,
    }
    const shared = createConsoleRecordPresentation(input)
    const ledger = createLedgerConsoleRecordPresentation(input)

    assert.deepEqual(ledger, shared)
  }
})

test("preserves safe string provider cause codes", () => {
  const record = present({
    message: "Ledger history synchronization failed",
    causeChain: [
      {
        name: "DatabaseProviderError",
        code: "DB_PROVIDER_OPERATION_FAILED",
      },
      {
        name: "MongoServerError",
        code: "E11000",
      },
    ],
  })

  assert.equal(record.summary.details.cause, "MongoServerError/E11000")
})


test("skips aggregate wrappers to show the native provider cause in history-sync summaries", () => {
  const record = present({
    message: "Ledger history synchronization failed",
    errorName: "AccountHistorySynchronizationError",
    errorCode: "HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED",
    causeChain: [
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
    ],
  })

  assert.deepEqual(record.summary.details, {
    code: "HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED",
    cause: "MongoServerError/11000",
  }, "The operator summary must show the native provider cause through domain aggregate wrappers.")
})
