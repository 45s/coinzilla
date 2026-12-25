import { createFillFingerprint } from "../../../../domain/fills/fill-fingerprint.js"

import { createAggressiveStrategyError, AGGRESSIVE_STRATEGY_ERROR_CODES } from "../domain/strategy-error.js"
const aggressiveGridTerminalOrdersBySharedState = new WeakMap()

export function getAggressiveGridTerminalOrders({ state } = {}) {
  if (state.aggressiveGridTerminalOrders instanceof Map) {
    return state.aggressiveGridTerminalOrders
  }
  let orders = aggressiveGridTerminalOrdersBySharedState.get(state)
  if (!orders) {
    orders = new Map()
    aggressiveGridTerminalOrdersBySharedState.set(state, orders)
  }
  return orders
}

export function createAggressiveGridTerminalOrderFingerprint({
  order,
  canonicalFills,
} = {}) {
  const fillFingerprints = canonicalFills
    .map((fill) => createFillFingerprint({ fill }))
    .sort()
  return JSON.stringify({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    marketId: order.market.id,
    side: order.side,
    status: order.status,
    executedQuantity: order.executedQuantity.amount,
    fillFingerprints,
  })
}

export function resolveAggressiveGridTerminalOrderReplay({
  state,
  order,
  canonicalFills,
} = {}) {
  const terminalOrders = getAggressiveGridTerminalOrders({ state })
  const fingerprint = createAggressiveGridTerminalOrderFingerprint({
    order,
    canonicalFills,
  })
  const existing = terminalOrders.get(order.clientOrderId)
  if (existing) {
    if (existing.fingerprint !== fingerprint) {
      throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.TERMINAL_REPLAY_CONFLICT,
message: "REASON: Aggressive grid terminal order replay conflicts with previously reconciled fill history" })
    }
    return {
      terminalOrders,
      fingerprint,
      existing,
    }
  }
  return {
    terminalOrders,
    fingerprint,
    existing: undefined,
  }
}
