import { calculateMergedLimitOrder } from "../domain/calculate-merged-limit-order.js"

const TERMINAL = new Set(["FILLED", "CANCELED", "CANCELLED", "EXPIRED", "REJECTED"])

function failure(code, message, data = undefined) {
  return {
    ok: false,
    mutationOutcome: "NOT_SENT",
    orderOutcome: "NOT_SENT",
    error: { code, message },
    ...(data === undefined ? {} : { data }),
  }
}

function isOpen(order) {
  return order?.status === "OPEN" || order?.status === "PARTIALLY_FILLED"
}

function sameOrderIdentity(left, right) {
  return left?.brokerOrderId === right?.brokerOrderId
    && left?.symbol === right?.symbol
    && left?.side === right?.side
    && left?.providerInstanceId === right?.providerInstanceId
    && left?.accountId === right?.accountId
    && left?.environment === right?.environment
}

/**
 * Exchange-neutral cancel-and-replace orchestration.
 *
 * The injected port owns provider protocols and must return normalized order
 * snapshots with exact decimal strings and explicit mutation outcomes.
 * The merger never assumes a provider, market type, or time-in-force default.
 */
export function createOrderMerger({ port, calculate = calculateMergedLimitOrder } = {}) {
  if (!port || typeof port.readOrders !== "function"
    || typeof port.cancelOrder !== "function"
    || typeof port.submitOrder !== "function") {
    throw new TypeError("Order merger requires readOrders, cancelOrder and submitOrder port operations")
  }

  let running = false

  return async function mergeOrders({ orders, marketRules, confirmation } = {}) {
    if (running) {
      return failure("TRADING_CONSOLE_MERGE_IN_PROGRESS", "Another merge operation is already running.")
    }
    if (confirmation !== "MERGE SELECTED ORDERS") {
      return failure("TRADING_CONSOLE_MERGE_CONFIRMATION_REQUIRED", "Explicitly confirm the order merge.")
    }
    let preview
    try {
      preview = calculate({ orders, marketRules })
    } catch (error) {
      return failure(error?.code ?? "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
        error?.message ?? "The selected orders cannot be merged.")
    }

    running = true
    try {
      const initial = await port.readOrders({ sourceOrderIds: preview.sourceOrderIds })
      if (initial?.ok !== true || !Array.isArray(initial.data)) {
        return failure("TRADING_CONSOLE_MERGE_PREFLIGHT_FAILED",
          "The broker could not verify the selected orders before cancellation.")
      }
      const currentById = new Map(initial.data.map(order => [order.brokerOrderId, order]))
      const verified = orders.every(order => {
        const current = currentById.get(order.brokerOrderId)
        return current && sameOrderIdentity(order, current) && isOpen(current)
          && current.remainingQuantity === order.remainingQuantity
          && current.limitPrice === order.limitPrice
          && current.timeInForce === order.timeInForce
          && current.expiryTime === order.expiryTime
          && JSON.stringify(current.executionPolicy ?? null) === JSON.stringify(order.executionPolicy ?? null)
      })
      if (!verified || currentById.size !== orders.length) {
        return failure("TRADING_CONSOLE_MERGE_SOURCE_ORDERS_CHANGED",
          "At least one selected order changed or is no longer open. Refresh and select again.")
      }

      const cancelled = []
      for (const source of orders) {
        let cancellation
        try {
          cancellation = await port.cancelOrder({
            brokerOrderId: source.brokerOrderId,
            symbol: source.symbol,
          })
        } catch {
          return failure("TRADING_CONSOLE_MERGE_CANCELLATION_OUTCOME_UNKNOWN",
            "A cancellation outcome is unknown. Reconcile open orders before any replacement is submitted.",
            { cancelledOrderIds: cancelled.map(order => order.brokerOrderId), unresolvedOrderId: source.brokerOrderId })
        }
        if (cancellation?.mutationOutcome === "OUTCOME_UNKNOWN"
          || cancellation?.mutationOutcome === "UNKNOWN") {
          return failure("TRADING_CONSOLE_MERGE_CANCELLATION_OUTCOME_UNKNOWN",
            "A cancellation outcome is unknown. Reconcile open orders before any replacement is submitted.",
            { cancelledOrderIds: cancelled.map(order => order.brokerOrderId), unresolvedOrderId: source.brokerOrderId })
        }
        const afterCancel = await port.readOrders({ sourceOrderIds: [source.brokerOrderId] })
        if (afterCancel?.ok !== true || !Array.isArray(afterCancel.data)) {
          return failure("TRADING_CONSOLE_MERGE_CANCELLATION_UNVERIFIED",
            "Cancellation could not be verified. No replacement was submitted.",
            { cancelledOrderIds: cancelled.map(order => order.brokerOrderId), unresolvedOrderId: source.brokerOrderId })
        }
        const observed = afterCancel.data.find(order => order.brokerOrderId === source.brokerOrderId)
        if (observed?.status === "FILLED") {
          return failure("TRADING_CONSOLE_MERGE_SOURCE_FILLED_DURING_CANCEL",
            "A source order filled during cancellation. Reconcile balances and orders before merging.",
            { cancelledOrderIds: cancelled.map(order => order.brokerOrderId), filledOrderId: source.brokerOrderId })
        }
        if (!observed || !["CANCELED", "CANCELLED"].includes(observed.status)) {
          return failure("TRADING_CONSOLE_MERGE_CANCELLATION_UNVERIFIED",
            "The broker did not provide an authoritative canceled source-order snapshot. No replacement was submitted.",
            { cancelledOrderIds: cancelled.map(order => order.brokerOrderId), unresolvedOrderId: source.brokerOrderId })
        }
        if (observed.remainingQuantity !== source.remainingQuantity
          || observed.executedQuantity !== source.executedQuantity) {
          return failure("TRADING_CONSOLE_MERGE_SOURCE_FILLED_DURING_CANCEL",
            "A source order partially filled while cancellation was in flight. Reconcile and select again.",
            { cancelledOrderIds: cancelled.map(order => order.brokerOrderId), changedOrderId: source.brokerOrderId })
        }
        if (cancellation?.ok !== true && cancellation?.mutationOutcome !== "CONFIRMED") {
          return failure("TRADING_CONSOLE_MERGE_CANCELLATION_REJECTED",
            "The broker rejected a cancellation. No replacement was submitted.",
            { cancelledOrderIds: cancelled.map(order => order.brokerOrderId), rejectedOrderId: source.brokerOrderId })
        }
        cancelled.push(source)
      }

      const replacement = calculate({ orders: cancelled, marketRules })
      let submission
      try {
        submission = await port.submitOrder({
          symbol: replacement.symbol,
          side: replacement.side,
          orderType: "LIMIT",
          quantity: replacement.quantity,
          price: replacement.price,
          timeInForce: replacement.timeInForce,
          ...(replacement.expiryTime === undefined ? {} : { expiryTime: replacement.expiryTime }),
          ...(replacement.executionPolicy === undefined ? {} : { executionPolicy: replacement.executionPolicy }),
          sourceOrderIds: replacement.sourceOrderIds,
        })
      } catch {
        return {
          ok: false,
          mutationOutcome: "UNKNOWN",
          orderOutcome: "UNKNOWN",
          error: { code: "TRADING_CONSOLE_MERGE_REPLACEMENT_OUTCOME_UNKNOWN",
            message: "The replacement submission outcome is unknown. Reconcile broker orders before retrying." },
          data: { replacement, cancelledOrderIds: cancelled.map(order => order.brokerOrderId) },
        }
      }
      if (submission?.ok !== true) {
        return {
          ok: false,
          mutationOutcome: submission?.mutationOutcome ?? "UNKNOWN",
          orderOutcome: submission?.orderOutcome ?? "UNKNOWN",
          error: submission?.error ?? { code: "TRADING_CONSOLE_MERGE_REPLACEMENT_FAILED",
            message: "Source orders were cancelled but the replacement was not confirmed. Reconcile immediately." },
          data: { replacement, cancelledOrderIds: cancelled.map(order => order.brokerOrderId) },
        }
      }
      return {
        ok: true,
        mutationOutcome: "CONFIRMED",
        orderOutcome: "ACCEPTED",
        data: { replacement, cancelledOrderIds: cancelled.map(order => order.brokerOrderId),
          replacementOrder: submission.data ?? null },
      }
    } finally {
      running = false
    }
  }
}
