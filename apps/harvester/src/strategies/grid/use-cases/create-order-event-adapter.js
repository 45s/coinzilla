import { toResult } from "@coinzilla/utils"
import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
} from "../domain/runtime-error.js"

function getGridRuntime({ runtimes, order }) {
  const symbol = order?.market?.symbol
  return runtimes?.get?.(symbol)
}

function toExecutedOrder(order) {
  return {
    ...order,
    symbol: order.market.symbol,
    orderId: order.brokerOrderId ?? order.orderId ?? order.id ?? order.clientOrderId,
    clientOrderId: order.clientOrderId,
  }
}

export function createGridOrderEventAdapter({ runtimes } = {}) {
  async function applyExecutionFill({ order, fill } = {}) {
    const runtime = getGridRuntime({
      runtimes,
      order,
    })
    if (!runtime) {
      return toResult({
        error: createGridRuntimeError({
          code: GRID_RUNTIME_ERROR_CODES.ORDER_EVENT_RUNTIME_UNAVAILABLE,
          message: "Grid execution fill has no active runtime for its market.",
          context: {
            symbol: order?.market?.symbol ?? null,
            operation: "applyExecutionFill",
          },
        }),
      })
    }
    await runtime.observeOrder({
      executedOrder: toExecutedOrder(order),
      fill,
    })
    return toResult({ data: { applied: true } })
  }

  async function reconcileTerminalOrder({
    order,
    canonicalFills = [],
  } = {}) {
    const runtime = getGridRuntime({
      runtimes,
      order,
    })
    if (!runtime) {
      return toResult({
        error: createGridRuntimeError({
          code: GRID_RUNTIME_ERROR_CODES.ORDER_EVENT_RUNTIME_UNAVAILABLE,
          message: "Grid terminal order has no active runtime for its market.",
          context: {
            symbol: order?.market?.symbol ?? null,
            operation: "reconcileTerminalOrder",
          },
        }),
      })
    }
    const executedOrder = toExecutedOrder(order)
    for (const fill of canonicalFills) {
      await runtime.observeOrder({
        executedOrder,
        fill,
      })
    }
    await runtime.observeOrder({ executedOrder })
    return toResult({ data: { reconciled: true } })
  }

  return Object.freeze({
    requiresProviderProvenance: true,
    applyExecutionFill,
    reconcileTerminalOrder,
  })
}
