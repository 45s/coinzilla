import { normalizeStrategyId, StrategyId } from "../../../../shared/domain/strategy-ids.js"

export const UNRESOLVED_BUY_STATUSES = new Set([
  "PENDING",
  "PENDING_SUBMISSION",
  "SUBMISSION_UNKNOWN",
  "UNKNOWN",
  "CANCEL_PENDING",
  "CANCEL_UNKNOWN",
  "OPEN",
  "NEW",
  "PARTIALLY_FILLED",
  "PARTIAL",
])


export const UNRESOLVED_SELL_STATUSES = new Set([
  "PENDING",
  "PENDING_SUBMISSION",
  "SUBMISSION_UNKNOWN",
  "UNKNOWN",
  "CANCEL_PENDING",
  "CANCEL_UNKNOWN",
])

export function getOrderOwnership({ state, order } = {}) {
  try {
    return state.registry.getOwnership?.({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
  } catch {
    return undefined
  }
}

export function getMarketOrderOwnershipEvidence({ state, symbol } = {}) {
  const marketOrders = state.registry.orders.filter((order) => order.market?.symbol === symbol)
  const orderFacts = marketOrders.map((order) => ({
    order,
    ownership: getOrderOwnership({
      state,
      order,
    }),
  }))
  const isConservativeOwned = ({ ownership } = {}) =>
    typeof ownership?.strategyId === "string" &&
    normalizeStrategyId({ strategyId: ownership.strategyId }) ===
      normalizeStrategyId({ strategyId: StrategyId.COIN_GRABBER })
  const conservativeOwnedOrders = orderFacts
    .filter(isConservativeOwned)
    .map(({ order }) => order)
  const otherStrategyOrderFacts = orderFacts.filter(({ ownership }) =>
    typeof ownership?.strategyId === "string" && !isConservativeOwned({ ownership }))
  const ownershipUnverifiedOrders = orderFacts
    .filter(({ ownership }) =>
      typeof ownership?.strategyId !== "string" || !ownership.strategyId.trim())
    .map(({ order }) => order)
  const activeMarketOrders = state.registry.getActiveOrders()
    .filter((order) => order.market?.symbol === symbol)
  const activeOrderFacts = activeMarketOrders.map((order) => ({
    order,
    ownership: getOrderOwnership({
      state,
      order,
    }),
  }))
  const activeConservativeOwnedOrders = activeOrderFacts
    .filter(isConservativeOwned)
    .map(({ order }) => order)
  const activeOtherStrategyOrderFacts = activeOrderFacts.filter(({ ownership }) =>
    typeof ownership?.strategyId === "string" && !isConservativeOwned({ ownership }))
  const ownershipUnverifiedActiveOrders = activeOrderFacts
    .filter(({ ownership }) =>
      typeof ownership?.strategyId !== "string" || !ownership.strategyId.trim())
    .map(({ order }) => order)
  return {
    marketOrders,
    conservativeOwnedOrders,
    activeConservativeOwnedOrders,
    activeOtherStrategyOrderFacts,
    otherStrategyOrderFacts,
    ownershipUnverifiedOrders,
    ownershipUnverifiedActiveOrders,
  }
}

export function getBuyEvidenceSignatureFromState({ state, symbol } = {}) {
  if (!Array.isArray(state.registry?.orders)) {
    return null
  }
  const evidence = state.registry.orders
    .filter((order) => {
      if (order.side !== "BUY" || order.market?.symbol !== symbol) {
        return false
      }
      const ownership = state.registry.getOwnership?.({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      })
      return typeof ownership?.strategyId !== "string" ||
        normalizeStrategyId({ strategyId: ownership.strategyId }) ===
          normalizeStrategyId({ strategyId: StrategyId.COIN_GRABBER })
    })
    .map((order) => [
      order.clientOrderId ?? null,
      order.brokerOrderId ?? null,
      order.executedQuantity?.amount ?? order.executedQuantity ?? null,
    ])
    .sort((...orders) => {
      const [left, right] = orders
      return String(left[0]).localeCompare(String(right[0]))
    })
  return JSON.stringify(evidence)
}
