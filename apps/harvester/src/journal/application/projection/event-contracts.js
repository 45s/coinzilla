
export const EVENT = Object.freeze({
  STARTED: "harvester.started",
  STOPPED: "harvester.stopped",
  ACCOUNT_SNAPSHOT: "account.snapshot_captured",
  ACCOUNT_OPEN_ORDERS: "account.open_orders_captured",
  SUBMISSION_REQUESTED: "order.submission_requested",
  SUBMITTED: "order.submitted",
  SUBMISSION_FAILED: "order.submission_failed",
  CANCEL_REQUESTED: "order.cancel_requested",
  CANCELLED: "order.cancelled",
  CANCEL_FAILED: "order.cancel_failed",
  FILL_APPLIED: "execution.fill_applied",
  RECOVERY_COMPLETED: "recovery.cycle_completed",
  RECOVERY_NOT_COMPLETED: "recovery.cycle_not_completed",
  STRATEGY_PAUSED: "strategy.paused",
  EXECUTION_UNOWNED_ORDER: "execution.unowned_order",
  EXECUTION_INVALID_FILL: "execution.invalid_fill",
  EXECUTION_ACCOUNTING_FAILED: "execution.accounting_failed",
})


export const ORDER_SIDES = new Set(["BUY", "SELL"])
