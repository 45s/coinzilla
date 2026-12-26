import assert from "node:assert/strict"
import { it } from "node:test"
import { assertLedgerExecutionRepository } from "./ledger-execution-repository.js"
import { assertLedgerExecutionQueryRepository } from "./ledger-execution-query-repository.js"
import { assertLedgerOrderHistoryRepository } from "./ledger-order-history-repository.js"
import { assertLedgerHistoryCursorRepository } from "./ledger-history-cursor-repository.js"

it("validates all application-owned Ledger repository contracts", () => {
  const executionRepository = {
    upsertExecution() {},
    listExecutions() {},
    saveSyncStatus() {},
    getSyncStatus() {},
  }
  const orderRepository = {
    upsertHistorical() {},
    findByExchangeOrderIdentity() {},
    getOldestPendingOrderId() {},
    listPendingOrders() {},
    applyFillPage() {},
    canRemoveReconciledTerminalOrder() {},
    removeReconciledTerminalOrder() {},
  }
  const cursorRepository = {
    get() {},
    saveOrderCursor() {},
    saveTradeCursor() {},
    beginHistoryReconciliation() {},
    markHistoryReconciled() {},
  }
  assert.equal(assertLedgerExecutionRepository({ repository: executionRepository }), executionRepository)
  assert.equal(assertLedgerExecutionQueryRepository({ repository: executionRepository }), executionRepository)
  assert.equal(assertLedgerOrderHistoryRepository({ repository: orderRepository }), orderRepository)
  assert.equal(assertLedgerHistoryCursorRepository({ repository: cursorRepository }), cursorRepository)
})

it("rejects incomplete Ledger adapters at the application boundary", () => {
  assert.throws(
    () => assertLedgerExecutionRepository({ repository: { upsertExecution() {} } }),
    /must implement listExecutions/,
  )
  assert.throws(
    () => assertLedgerExecutionQueryRepository({ repository: { listExecutions() {} } }),
    /must implement getSyncStatus/,
  )
  assert.throws(
    () => assertLedgerOrderHistoryRepository({ repository: {} }),
    /must implement upsertHistorical/,
  )
  assert.throws(
    () => assertLedgerHistoryCursorRepository({ repository: { get() {} } }),
    /must implement saveOrderCursor/,
  )
})
