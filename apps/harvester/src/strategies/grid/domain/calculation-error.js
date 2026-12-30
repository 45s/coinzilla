import { ensure, SystemCustomError } from "@coinzilla/utils"

export const GRID_CALCULATION_ERROR_CODES = Object.freeze({
  INVALID_ORDER_SIDE: "HARVESTER_GRID_INVALID_ORDER_SIDE",
  INVALID_ORDER_PRICE: "HARVESTER_GRID_INVALID_ORDER_PRICE",
  INVALID_ORDER_QUANTITY: "HARVESTER_GRID_INVALID_ORDER_QUANTITY",
  INVALID_ORDER_COMMISSION: "HARVESTER_GRID_INVALID_ORDER_COMMISSION",
  ORDER_LEVEL_NOT_CONFIGURED: "HARVESTER_GRID_ORDER_LEVEL_NOT_CONFIGURED",
  NET_QUANTITY_NOT_POSITIVE: "HARVESTER_GRID_NET_QUANTITY_NOT_POSITIVE",
})

const ALLOWED_CODES = Object.values(GRID_CALCULATION_ERROR_CODES)

/** A typed failure owned by Grid's order calculation invariants. */
export class GridCalculationError extends SystemCustomError {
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
    this.name = "GridCalculationError"
  }
}

export function createGridCalculationError(options) {
  return new GridCalculationError(options)
}
