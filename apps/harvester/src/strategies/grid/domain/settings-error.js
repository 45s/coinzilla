import { ensure, SystemCustomError } from "@coinzilla/utils"

export const GRID_SETTINGS_ERROR_CODES = Object.freeze({
  INVALID_NUMBER: "HARVESTER_GRID_SETTINGS_INVALID_NUMBER",
  INVALID_RANGE: "HARVESTER_GRID_SETTINGS_INVALID_RANGE",
  INVALID_LEVEL_COUNT: "HARVESTER_GRID_SETTINGS_INVALID_LEVEL_COUNT",
  INVALID_AMOUNT: "HARVESTER_GRID_SETTINGS_INVALID_AMOUNT",
  INVALID_PRICE_PRECISION: "HARVESTER_GRID_SETTINGS_INVALID_PRICE_PRECISION",
  INVALID_QUANTITY_PRECISION: "HARVESTER_GRID_SETTINGS_INVALID_QUANTITY_PRECISION",
  INVALID_SYMBOL: "HARVESTER_GRID_SETTINGS_INVALID_SYMBOL",
  INVALID_FEES: "HARVESTER_GRID_SETTINGS_INVALID_FEES",
  INVALID_SETTINGS_ID: "HARVESTER_GRID_SETTINGS_INVALID_SETTINGS_ID",
  INVALID_INTERVAL: "HARVESTER_GRID_SETTINGS_INVALID_INTERVAL",
  INVALID_POSITION_SIZE: "HARVESTER_GRID_SETTINGS_INVALID_POSITION_SIZE",
  LEVEL_PRECISION_COLLISION: "HARVESTER_GRID_SETTINGS_LEVEL_PRECISION_COLLISION",
})

const ALLOWED_CODES = Object.values(GRID_SETTINGS_ERROR_CODES)

/** A typed failure owned by Grid's domain settings and level-construction rules. */
export class GridSettingsError extends SystemCustomError {
  constructor({ code, message, context = {}, cause } = {}) {
    ensure.oneOf({
      value: code,
      values: ALLOWED_CODES,
      name: "code",
    })
    ensure.nonEmptyString({
      value: message,
      name: "message",
    })
    ensure.plainObject({
      value: context,
      name: "context",
    })
    super(message, {
      code,
      context,
      ...(cause === undefined ? {} : { cause }),
    })
    this.name = "GridSettingsError"
  }
}

export function createGridSettingsError(options) {
  return new GridSettingsError(options)
}
