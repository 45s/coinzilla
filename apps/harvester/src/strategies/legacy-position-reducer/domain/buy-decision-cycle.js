import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { assertLegacyPositionReducerCycleState } from "./cycle-state.js"
import {
  applyLegacyPositionReducerLifecycleTransition,
  createLegacyPositionReducerLifecycleDecision,
  createLegacyPositionReducerStopAndReconcileDecision,
} from "./lifecycle-decision.js"
import {
  applyLegacyPositionReducerStopGate,
  createLegacyPositionReducerStopDecision,
  LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES,
} from "./stop-decision.js"

const ACTIVE_ORDER_STATUSES = new Set([
  "PENDING",
  "OPEN",
  "PARTIALLY_FILLED",
  "UNKNOWN",
])

export function createStopResult({ stopState, explanation }) {
  const stopDecision = createLegacyPositionReducerStopDecision({
    explanation,
  })
  const gated = applyLegacyPositionReducerStopGate({
    stopState,
    decision: stopDecision,
  })
  return Object.freeze({
    stopState: gated.stopState,
    stopDecision: gated.stopState.decision,
    decision: gated.decision,
  })
}

export function createStopAndReconcileIfOrderExists({
  stopState,
  activeOrders,
  symbol,
  explanation,
}) {
  if (Array.isArray(activeOrders)) {
    const [existingOrder] = activeOrders.filter((order) =>
      order?.ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
      order?.market?.symbol === symbol &&
      typeof order.clientOrderId === "string" &&
      order.clientOrderId.trim(),
    )
    if (existingOrder) {
      return createLegacyPositionReducerStopAndReconcileDecision({
        stopState,
        orderIdentity: {
          clientOrderId: existingOrder.clientOrderId,
          ...(typeof existingOrder.brokerOrderId === "string" && existingOrder.brokerOrderId.trim()
            ? {
              brokerOrderId: existingOrder.brokerOrderId,
            }
            : {}),
        },
        explanation,
      })
    }
  }
  return createStopResult({
    stopState,
    explanation,
  })
}

function hasValidOrderOwnership({ order, cycleState }) {
  const expectedPurpose = order.side === "BUY" ? "RECOVERY_BUY" : "RECOVERY_SELL"
  return Boolean(
    order.ownership &&
    order.ownership.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
    order.ownership.cycleId === cycleState.cycleId &&
    order.ownership.positionId === cycleState.positionId &&
    typeof order.ownership.positionId === "string" &&
    order.ownership.positionId.trim() &&
    order.ownership.purpose === expectedPurpose
  )
}

function findBlockingOrders({ activeOrders, symbol, cycleState }) {
  if (!Array.isArray(activeOrders)) {
    throw new TypeError("Legacy Position Reducer activeOrders must be an array")
  }
  for (const order of activeOrders) {
    if (!order || typeof order !== "object" || Array.isArray(order) ||
        typeof order.market?.symbol !== "string" || !order.market.symbol.trim() ||
        !["BUY", "SELL"].includes(order.side) ||
        !ACTIVE_ORDER_STATUSES.has(order.status) ||
        !hasValidOrderOwnership({
          order,
          cycleState,
        })) {
      throw new Error("Legacy Position Reducer received a malformed, unowned or unsupported active-order snapshot")
    }
  }
  return activeOrders.filter((order) => order.market.symbol === symbol)
}

function createCycleReconciliationResult({ stopState, orderIdentity, explanation }) {
  if (orderIdentity?.clientOrderId) {
    return createLegacyPositionReducerStopAndReconcileDecision({
      stopState,
      orderIdentity,
      explanation,
    })
  }
  return createStopResult({
    stopState,
    explanation,
  })
}

function createWaitDecision({ stopState, previousDecision, order, reasonCode, explanation }) {
  const decision = createLegacyPositionReducerLifecycleDecision({
    outcome: LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.WAIT,
    reasonCode,
    explanation,
    orderIdentity: {
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    },
  })
  return applyLegacyPositionReducerLifecycleTransition({
    stopState,
    previousDecision,
    nextDecision: decision,
  })
}

function getOrderIdentity(order) {
  if (typeof order.clientOrderId !== "string" || !order.clientOrderId.trim()) {
    return undefined
  }
  return {
    clientOrderId: order.clientOrderId,
    ...(typeof order.brokerOrderId === "string" && order.brokerOrderId.trim()
      ? {
        brokerOrderId: order.brokerOrderId,
      }
      : {}),
  }
}

function resolveClosedOrUnresolvedCycle({ stopState, previousDecision, blockingOrders, cycleState }) {
  if (blockingOrders.length > 0) {
    const [order] = blockingOrders
    return createCycleReconciliationResult({
      stopState,
      orderIdentity: getOrderIdentity(order),
      explanation: "Legacy Position Reducer has an active order after its cycle became terminal or unresolved",
    })
  }
  const isClosed = cycleState.status === "CLOSED"
  const decision = createLegacyPositionReducerLifecycleDecision({
    outcome: LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.BLOCK,
    reasonCode: isClosed ? "CYCLE_CLOSED" : "CYCLE_UNRESOLVED",
    explanation: isClosed
      ? "The prior Legacy Position Reducer cycle is closed; a distinct next-cycle state is required before another BUY"
      : "The Legacy Position Reducer cycle has an unresolved terminal SELL and cannot start another BUY",
  })
  return applyLegacyPositionReducerLifecycleTransition({
    stopState,
    previousDecision,
    nextDecision: decision,
  })
}

function validateSubmittedCycleActiveOrders({ stopState, identity, blockingOrders }) {
  const matchingOrders = blockingOrders.filter((order) =>
    order.clientOrderId === identity.clientOrderId)
  const concurrentBuyOrders = blockingOrders.filter((order) => order.side === "BUY")
  const unexpectedOrders = blockingOrders.filter((order) =>
    order.side !== "BUY" && order.clientOrderId !== identity.clientOrderId)
  const validConcurrentBuyOrders = concurrentBuyOrders.length <= 1 &&
    concurrentBuyOrders.every((order) =>
      ["OPEN", "PARTIALLY_FILLED"].includes(order.status) &&
      typeof order.brokerOrderId === "string" &&
      order.brokerOrderId.trim().length > 0)
  if (unexpectedOrders.length > 0 ||
      matchingOrders.length > 1 ||
      !validConcurrentBuyOrders) {
    return {
      result: createCycleReconciliationResult({
        stopState,
        orderIdentity: identity,
        explanation: "Legacy Position Reducer cycle must have at most one active BUY alongside its one active SELL",
      }),
    }
  }
  return { matchingOrders }
}

function validateSubmittedCycleSellOrder({ stopState, identity, order }) {
  if (order.side !== "SELL" ||
      (identity.brokerOrderId !== undefined &&
       order.brokerOrderId !== undefined &&
       identity.brokerOrderId !== order.brokerOrderId)) {
    return createCycleReconciliationResult({
      stopState,
      orderIdentity: identity,
      explanation: "Legacy Position Reducer active order identity conflicts with the cycle's single SELL identity",
    })
  }
  if (["PENDING", "UNKNOWN"].includes(order.status) ||
      typeof order.brokerOrderId !== "string" ||
      !order.brokerOrderId.trim()) {
    const brokerOrderId = order.brokerOrderId ?? identity.brokerOrderId
    return createCycleReconciliationResult({
      stopState,
      orderIdentity: {
        clientOrderId: identity.clientOrderId,
        ...(brokerOrderId ? { brokerOrderId } : {}),
      },
      explanation: "Legacy Position Reducer cycle SELL acknowledgement or execution outcome remains unresolved",
    })
  }
  if (!["OPEN", "PARTIALLY_FILLED"].includes(order.status)) {
    return createCycleReconciliationResult({
      stopState,
      orderIdentity: identity,
      explanation: "Legacy Position Reducer cycle SELL has an unsupported active-order state",
    })
  }
  return null
}

function resolveSubmittedCycleSell({ stopState, previousDecision, blockingOrders, cycleState }) {
  const identity = cycleState.sellOrderIdentity
  const activeOrderResult = validateSubmittedCycleActiveOrders({
    stopState,
    identity,
    blockingOrders,
  })
  if (activeOrderResult.result) {
    return activeOrderResult.result
  }
  const { matchingOrders } = activeOrderResult
  if (matchingOrders.length === 0) {
    return createCycleReconciliationResult({
      stopState,
      orderIdentity: identity,
      explanation: "Legacy Position Reducer cycle records a submitted SELL but the active-order snapshot has no authoritative terminal result",
    })
  }
  const [order] = matchingOrders
  const invalidOrderResult = validateSubmittedCycleSellOrder({
    stopState,
    identity,
    order,
  })
  if (invalidOrderResult) {
    return invalidOrderResult
  }
  return createWaitDecision({
    stopState,
    previousDecision,
    order,
    reasonCode: "WAIT_FOR_EXISTING_RS_SELL",
    explanation: "The cycle's one active SELL remains live while the single BUY continues filling; a confirmed BUY fill triggers SELL recalculation",
  })
}

function resolveAccumulatingCycle({ stopState, previousDecision, blockingOrders }) {
  const sellOrder = blockingOrders.find((order) => order.side === "SELL")
  if (sellOrder) {
    return createCycleReconciliationResult({
      stopState,
      orderIdentity: getOrderIdentity(sellOrder),
      explanation: "Legacy Position Reducer has a SELL order that was not recorded in the cycle's one-SELL state",
    })
  }
  if (blockingOrders.length === 0) {
    return undefined
  }
  if (blockingOrders.length > 1) {
    const [order] = blockingOrders
    return createCycleReconciliationResult({
      stopState,
      orderIdentity: getOrderIdentity(order),
      explanation: "Legacy Position Reducer has multiple active BUY orders in one cycle",
    })
  }
  const [order] = blockingOrders
  if (["PENDING", "UNKNOWN"].includes(order.status) ||
      typeof order.brokerOrderId !== "string" ||
      !order.brokerOrderId.trim()) {
    return createCycleReconciliationResult({
      stopState,
      orderIdentity: getOrderIdentity(order),
      explanation: "Legacy Position Reducer BUY submission or acknowledgement outcome is unresolved",
    })
  }
  if (typeof order.clientOrderId !== "string" || !order.clientOrderId.trim()) {
    return createStopResult({
      stopState,
      explanation: "Legacy Position Reducer active BUY has no original clientOrderId",
    })
  }
  return createWaitDecision({
    stopState,
    previousDecision,
    order,
    reasonCode: "WAIT_FOR_EXISTING_RS_BUY",
    explanation: "An existing acknowledged Legacy Position Reducer BUY must reach an authoritative terminal state before another tranche is considered",
  })
}

function resolveExistingOrder({
  stopState,
  previousDecision,
  activeOrders,
  symbol,
  cycleState,
}) {
  const blockingOrders = findBlockingOrders({
    activeOrders,
    symbol,
    cycleState,
  })
  if (["UNRESOLVED", "CLOSED"].includes(cycleState.status)) {
    return resolveClosedOrUnresolvedCycle({
      stopState,
      previousDecision,
      blockingOrders,
      cycleState,
    })
  }
  if (["SELL_SUBMITTED", "RECONCILIATION_REQUIRED"].includes(cycleState.status)) {
    return resolveSubmittedCycleSell({
      stopState,
      previousDecision,
      blockingOrders,
      cycleState,
    })
  }
  if (cycleState.status === "ACCUMULATING") {
    return resolveAccumulatingCycle({
      stopState,
      previousDecision,
      blockingOrders,
    })
  }
  return createStopResult({
    stopState,
    explanation: "Legacy Position Reducer cycle has an unsupported lifecycle status",
  })
}


export function getExistingOrderResult({
  stopState,
  previousDecision,
  activeOrders,
  marketPrice,
  cycleState,
}) {
  assertLegacyPositionReducerCycleState({
    state: cycleState,
  })
  const existingOrderResult = resolveExistingOrder({
    stopState,
    previousDecision,
    activeOrders,
    symbol: marketPrice?.symbol,
    cycleState,
  })
  if (existingOrderResult) {
    if (existingOrderResult.stopState.status === "STOPPED") {
      return Object.freeze({
        ...existingOrderResult,
        ...(existingOrderResult.decision.outcome === LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.BLOCK
          ? {
            stopDecision: existingOrderResult.stopState.decision,
          }
          : {}),
      })
    }
    return existingOrderResult
  }
  if (stopState.status !== "STOPPED") {
    return undefined
  }
  const gated = applyLegacyPositionReducerStopGate({
    stopState,
  })
  return Object.freeze({
    stopState: gated.stopState,
    stopDecision: gated.stopState.decision,
    decision: gated.decision,
  })
}

