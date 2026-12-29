import { toResult } from "@coinzilla/utils"

function getGridRuntime({ runtimes,
order }) {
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
  async function applyExecutionFill({ order,
  fill } = {}) {
    const runtime = getGridRuntime({ runtimes,
    order })
    if (!runtime) {
      return toResult({
        error: new Error("Grid execution fill has no active runtime for its market"),
      })
    }
    await runtime.observeOrder({
      executedOrder: toExecutedOrder(order),
      fill,
    })
    return toResult({ data: { applied: true } })
  }

  async function reconcileTerminalOrder({ order,
  canonicalFills = [] } = {}) {
    const runtime = getGridRuntime({ runtimes,
    order })
    if (!runtime) {
      return toResult({
        error: new Error("Grid terminal order has no active runtime for its market"),
      })
    }
    const executedOrder = toExecutedOrder(order)
    for (const fill of canonicalFills) {
      await runtime.observeOrder({ executedOrder,
      fill })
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
