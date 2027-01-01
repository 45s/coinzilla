import { ensure, SystemCustomError } from "@coinzilla/utils"

export const GRID_RUNTIME_ERROR_CODES = Object.freeze({
  SETTINGS_CHANGED_WITH_OWNED_ORDERS: "HARVESTER_GRID_SETTINGS_CHANGED_WITH_OWNED_ORDERS",
  STARTUP_RECONCILIATION_INCOMPLETE: "HARVESTER_GRID_STARTUP_RECONCILIATION_INCOMPLETE",
  SHUTDOWN_NOT_TERMINAL: "HARVESTER_GRID_SHUTDOWN_NOT_TERMINAL",
  RUNTIME_STOPPED: "HARVESTER_GRID_RUNTIME_STOPPED",
  RESTORED_ORDER_MISMATCH: "HARVESTER_GRID_RESTORED_ORDER_MISMATCH",
  ORDER_SUBMISSION_OUTCOME_UNKNOWN: "HARVESTER_GRID_ORDER_SUBMISSION_OUTCOME_UNKNOWN",
})

const ALLOWED_CODES = Object.values(GRID_RUNTIME_ERROR_CODES)

/** A typed failure owned by Grid's runtime, restoration, and lifecycle invariants. */
export class GridRuntimeError extends SystemCustomError {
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
    this.name = "GridRuntimeError"
  }
}

/** Create a Grid-owned runtime failure with stable diagnostics. */
export function createGridRuntimeError(options) {
  return new GridRuntimeError(options)
}
