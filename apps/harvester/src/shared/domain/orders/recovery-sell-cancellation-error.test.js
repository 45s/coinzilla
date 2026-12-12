import assert from "node:assert/strict"
import { test } from "node:test"

import {
  RECOVERY_SELL_CANCELLATION_ERROR_CODES,
  RecoverySellCancellationError,
} from "./recovery-sell-cancellation-error.js"

test("recovery SELL cancellation errors retain stable code and order diagnostics", () => {
  const error = new RecoverySellCancellationError({
    message: "Active SELL fill history is incomplete",
    code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.ACTIVE_FILL_RECONCILIATION_UNAVAILABLE,
    symbol: "ADAUSDT",
    stage: "RS_ACTIVE_ORDER_FILL_RECONCILIATION",
    operation: "reconcileOwnedOrderFills",
    order: {
      clientOrderId: "sell-1",
      brokerOrderId: "broker-sell-1",
    },
  })

  assert.equal(error.code, RECOVERY_SELL_CANCELLATION_ERROR_CODES.ACTIVE_FILL_RECONCILIATION_UNAVAILABLE, "Active fill-history failures must expose their stable cancellation/reconciliation code.")
  assert.equal(error.context.marketSymbol, "ADAUSDT", "The failure context must identify the affected market.")
  assert.equal(error.context.clientOrderId, "sell-1", "The failure context must retain the public client order identity.")
  assert.equal(error.context.brokerOrderId, "broker-sell-1", "The failure context must retain the public broker order identity.")
  assert.equal(error.context.stage, "RS_ACTIVE_ORDER_FILL_RECONCILIATION", "The failure context must identify the active-order reconciliation stage.")
  assert.equal(error.context.operation, "reconcileOwnedOrderFills", "The failure context must identify the reconciliation operation.")
})

test("recovery SELL cancellation errors reject unknown failure codes", () => {
  assert.throws(() => new RecoverySellCancellationError({
    message: "unknown",
    code: "HARVESTER_RECOVERY_SELL_UNKNOWN",
  }), /code/, "Unregistered cancellation error codes must be rejected.")
})
