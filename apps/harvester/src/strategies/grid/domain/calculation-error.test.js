import assert from "node:assert/strict"
import test from "node:test"
import {
  createGridCalculationError,
  GRID_CALCULATION_ERROR_CODES,
  GridCalculationError,
} from "./calculation-error.js"

test("creates a stable Grid-owned order calculation error", () => {
  const error = createGridCalculationError({
    code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_SIDE,
    message: "Executed order side must be BUY or SELL",
    context: { field: "side" },
  })

  assert.ok(error instanceof GridCalculationError)
  assert.equal(error.name, "GridCalculationError")
  assert.equal(error.code, GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_SIDE)
  assert.deepEqual(error.context, { field: "side" })
  assert.equal(Object.isFrozen(error.context), true)
})

test("preserves an underlying cause on Grid calculation errors", () => {
  const cause = new Error("broker fill validation failed")
  const error = createGridCalculationError({
    code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_QUANTITY,
    message: "Executed order quantity must be greater than zero",
    context: { field: "quantity" },
    cause,
  })

  assert.ok(error instanceof GridCalculationError)
  assert.equal(error.cause, cause)
})
