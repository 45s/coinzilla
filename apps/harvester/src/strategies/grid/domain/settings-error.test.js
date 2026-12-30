import assert from "node:assert/strict"
import test from "node:test"
import {
  createGridSettingsError,
  GRID_SETTINGS_ERROR_CODES,
  GridSettingsError,
} from "./settings-error.js"

test("creates a stable Grid-owned settings error with immutable safe context", () => {
  const cause = new Error("underlying precision failure")
  const error = createGridSettingsError({
    code: GRID_SETTINGS_ERROR_CODES.INVALID_PRICE_PRECISION,
    message: "pricePrecision must be an integer from 0 to 100",
    context: { field: "pricePrecision" },
    cause,
  })

  assert.ok(error instanceof GridSettingsError)
  assert.equal(error.name, "GridSettingsError")
  assert.equal(error.code, GRID_SETTINGS_ERROR_CODES.INVALID_PRICE_PRECISION)
  assert.equal(error.cause, cause)
  assert.deepEqual(error.context, { field: "pricePrecision" })
  assert.equal(Object.isFrozen(error.context), true)
})

test("rejects unregistered Grid settings error codes", () => {
  assert.throws(() => new GridSettingsError({
    code: "UNKNOWN_GRID_ERROR",
    message: "invalid",
  }), (error) => error instanceof TypeError)
})

test("creates Grid settings errors without a nested cause", () => {
  const error = createGridSettingsError({
    code: GRID_SETTINGS_ERROR_CODES.INVALID_RANGE,
    message: "grid range prices must be greater than zero",
  })

  assert.ok(error instanceof GridSettingsError)
  assert.equal(error.cause, undefined)
})
