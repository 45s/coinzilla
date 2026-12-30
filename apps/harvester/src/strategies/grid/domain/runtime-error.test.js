import assert from "node:assert/strict"
import test from "node:test"
import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
  GridRuntimeError,
} from "./runtime-error.js"

test("creates a stable Grid-owned runtime lifecycle error", () => {
  const error = createGridRuntimeError({
    code: GRID_RUNTIME_ERROR_CODES.STARTUP_RECONCILIATION_INCOMPLETE,
    message: "Grid startup reconciliation is incomplete for BTCUSDT",
    context: { symbol: "BTCUSDT" },
  })

  assert.ok(error instanceof GridRuntimeError)
  assert.equal(error.name, "GridRuntimeError")
  assert.equal(error.code, GRID_RUNTIME_ERROR_CODES.STARTUP_RECONCILIATION_INCOMPLETE)
  assert.deepEqual(error.context, { symbol: "BTCUSDT" })
  assert.equal(Object.isFrozen(error.context), true)
})

test("preserves an underlying Grid runtime failure cause", () => {
  const cause = new Error("owned order reconciliation failed")
  const error = createGridRuntimeError({
    code: GRID_RUNTIME_ERROR_CODES.SHUTDOWN_NOT_TERMINAL,
    message: "Grid shutdown did not confirm terminal state for all owned orders",
    context: { runtimeCount: 2 },
    cause,
  })

  assert.ok(error instanceof GridRuntimeError)
  assert.equal(error.cause, cause)
})
