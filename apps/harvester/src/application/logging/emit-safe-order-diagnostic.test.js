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


test("emits sanitized order diagnostics at the requested DEBUG level", () => {
  const debugRecords = []
  const warnings = []
  emitSafeOrderDiagnostic({
    logger: {
      debug: (record) => debugRecords.push(record),
      warn: (record) => warnings.push(record),
    },
    level: "debug",
    record: {
      message: "LPR_ORDER_TRACE decision.blocked",
      strategyId: "legacy-position-reducer",
      reasonCode: "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
      apiKey: "must-not-appear",
    },
  })
  assert.equal(debugRecords[0].reasonCode, "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
    "The stable blocker reason must be retained at DEBUG.")
  assert.equal(Object.hasOwn(debugRecords[0], "apiKey"), false,
    "Sensitive fields must remain excluded from DEBUG diagnostics.")
  assert.equal(warnings.length, 0,
    "DEBUG diagnostics must not be duplicated as WARN records.")
})
