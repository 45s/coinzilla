/** LPR cycle identity and account-state cycle projection. */
import { EXTERNAL_ORDERS_POLICIES } from "../../../domain/external-orders-policy.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { createPositionId } from "../../../domain/portfolio/position.js"
import {
  createLegacyPositionReducerCycleState,
  recordLegacyPositionReducerCycleSellSubmission,
} from "../domain/cycle-state.js"

export function createLegacyPositionReducerTransitionCycleState({
  marketId,
  cycleId,
  positionId,
  status = "ACCUMULATING",
  orderIdentity,
}) {
  const accumulatingState = createLegacyPositionReducerCycleState({
    cycleId,
    positionId,
  })
  const cycleState = status === "SELL_SUBMITTED"
    ? recordLegacyPositionReducerCycleSellSubmission({
        state: accumulatingState,
        orderIdentity,
      })
    : accumulatingState
  return Object.freeze({
    ...cycleState,
    marketId,
  })
}

export function getLatestBuyExecutionForMarket({ state, marketId }) {
  return [...state.legacyPositionReducerBuyExecutionByCycle.values()]
    .filter((execution) => execution.marketId === marketId)
    .at(-1)
}

export function getOrCreateLegacyPositionReducerCycleState({ state, marketId, createCycleId }) {
  const current = state.legacyPositionReducerCycleStates.get(marketId)
  if (current && current.status !== "CLOSED") {
    if (current.status === "ACCUMULATING") {
      const cycleState = createLegacyPositionReducerTransitionCycleState({
        marketId,
        cycleId: current.cycleId,
        positionId: current.positionId,
      })
      state.legacyPositionReducerCycleStates.set(marketId, cycleState)
      return cycleState
    }
    return Object.freeze({ ...current })
  }
  const latestExecution = getLatestBuyExecutionForMarket({
    state,
    marketId,
  })
  if (latestExecution) {
    const outcome = state.legacyPositionReducerCycleOutcomes.get(latestExecution.cycleId)
    if (outcome?.status !== "CLOSED") {
      const cycleState = outcome?.status === undefined || outcome.status === "ACCUMULATING"
        ? createLegacyPositionReducerTransitionCycleState({
            marketId,
            cycleId: latestExecution.cycleId,
            positionId: latestExecution.positionId,
          })
        : Object.freeze({
            marketId,
            cycleId: latestExecution.cycleId,
            positionId: latestExecution.positionId,
            status: outcome.status,
          })
      state.legacyPositionReducerCycleStates.set(marketId, cycleState)
      return cycleState
    }
  }
  const cycleId = createCycleId()
  if (typeof cycleId !== "string" || !cycleId.trim()) {
    throw new TypeError("createCycleId must return a non-empty string")
  }
  const cycleState = createLegacyPositionReducerTransitionCycleState({
    marketId,
    cycleId,
    positionId: createPositionId({
      marketId,
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    }),
  })
  state.legacyPositionReducerCycleStates.set(marketId, cycleState)
  return cycleState
}

// Ignore other known strategy owners; keep unowned orders visible so Legacy Position Reducer still fails closed.

export function getLegacyPositionReducerMarketActiveOrders({
  state,
  marketId,
  externalOrdersPolicy = EXTERNAL_ORDERS_POLICIES.IGNORE,
}) {
  return state.orderRegistry.getActiveOrders()
    .filter((order) => order.market.id === marketId)
    .map((order) => ({
      order,
      ownership: state.orderRegistry.getOwnership({
        clientOrderId: order.clientOrderId,
      }),
    }))
    .filter(({ ownership }) => {
      if (!ownership) {
        return externalOrdersPolicy !== EXTERNAL_ORDERS_POLICIES.IGNORE
      }
      return ownership.strategyId === StrategyId.LEGACY_POSITION_REDUCER
    })
    .map(({ order, ownership }) => Object.freeze({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
      market: order.market,
      side: order.side,
      status: order.status,
      type: order.type,
      originalQuantity: order.originalQuantity,
      executedQuantity: order.executedQuantity,
      limitPrice: order.limitPrice,
      ownership,
    }))
}

export function resolveLegacyPositionReducerTransitionCycleState({
  state,
  marketId,
  activeOrders,
  createCycleId,
}) {
  const activeRecoveryOrder = activeOrders.find(
    (order) => order.ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
      order.side === "SELL",
  ) ?? activeOrders.find(
    (order) => order.ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
      order.side === "BUY",
  )
  if (activeRecoveryOrder) {
    const cycleState = createLegacyPositionReducerTransitionCycleState({
      marketId,
      cycleId: activeRecoveryOrder.ownership.cycleId,
      positionId: activeRecoveryOrder.ownership.positionId,
      status: activeRecoveryOrder.side === "SELL" ? "SELL_SUBMITTED" : "ACCUMULATING",
      orderIdentity: {
        clientOrderId: activeRecoveryOrder.clientOrderId,
        brokerOrderId: activeRecoveryOrder.brokerOrderId ?? undefined,
      },
    })
    state.legacyPositionReducerCycleStates.set(marketId, cycleState)
    return cycleState
  }
  const reservation = [...state.legacyPositionReducerSellReservations.values()]
    .find((item) => item.marketId === marketId)
  if (reservation) {
    const cycleState = createLegacyPositionReducerTransitionCycleState({
      marketId,
      cycleId: reservation.cycleId,
      positionId: reservation.positionId,
      status: "SELL_SUBMITTED",
      orderIdentity: {
        clientOrderId: reservation.clientOrderId,
        brokerOrderId: reservation.brokerOrderId ?? undefined,
      },
    })
    state.legacyPositionReducerCycleStates.set(marketId, cycleState)
    return cycleState
  }
  return getOrCreateLegacyPositionReducerCycleState({
    state,
    marketId,
    createCycleId,
  })
}

export function createLegacyPositionReducerSnapshotCycleState({
  state,
  marketId,
  createCycleId,
  externalOrdersPolicy = EXTERNAL_ORDERS_POLICIES.IGNORE,
} = {}) {
  const activeOrders = getLegacyPositionReducerMarketActiveOrders({
    state,
    marketId,
    externalOrdersPolicy,
  })
  const cycleState = resolveLegacyPositionReducerTransitionCycleState({
    state,
    marketId,
    activeOrders,
    createCycleId,
  })
  return {
    activeOrders,
    cycleState,
  }
}

export function createLegacyPositionReducerCycleStateApi({ state, createCycleId }) {
  return {
    getOrCreateCycleState: ({ marketId } = {}) =>
      getOrCreateLegacyPositionReducerCycleState({
        state,
        marketId,
        createCycleId,
      }),
    getCycleStateForMarket: ({ marketId } = {}) =>
      state.legacyPositionReducerCycleStates.get(marketId),
    getCycleOutcome: ({ cycleId } = {}) =>
      state.legacyPositionReducerCycleOutcomes.get(cycleId),
    getLatestBuyExecutionForMarket: ({ marketId } = {}) =>
      getLatestBuyExecutionForMarket({
        state,
        marketId,
      }),
    getReservedSellCycleForMarket: ({ marketId } = {}) =>
      [...state.legacyPositionReducerSellReservations.values()]
        .find((reservation) => reservation.marketId === marketId),
  }
}
