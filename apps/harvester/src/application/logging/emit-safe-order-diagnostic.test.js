import assert from "node:assert/strict"
import test from "node:test"
import { emitSafeOrderDiagnostic } from "./emit-safe-order-diagnostic.js"

test("does not propagate logger failures into order execution", () => {
  assert.doesNotThrow(() => emitSafeOrderDiagnostic({
    logger: {
      warn() {
        throw new Error("logger transport unavailable")
      },
    },
    record: {
      message: "LPR_ORDER_TRACE broker.submission.result",
      symbol: "ADAUSDT",
      order: {
        side: "SELL",
        price: "0.4567",
        quantity: "12.34",
      },
    },
  }), "A failing diagnostic transport must never change the trading result.")
})

test("does not require a logger to emit a diagnostic", () => {
  assert.doesNotThrow(() => emitSafeOrderDiagnostic({
    logger: undefined,
    record: {
      message: "LPR_ORDER_TRACE broker.submission.result",
    },
  }), "Diagnostics must remain optional when no logger is configured.")
})
