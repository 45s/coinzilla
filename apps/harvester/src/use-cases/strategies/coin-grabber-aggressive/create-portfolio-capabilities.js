import { CanonicalOrder, Fill } from "@coinzilla/entities"
import { addDecimal, compareDecimal, subtractDecimal, toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../domain/strategies/strategy-ids.js"
import {
  createAggressiveInventoryBasisLedger,
  createAggressiveSellAllocationFingerprint,
} from "../../../domain/strategies/aggressive/aggressive-inventory-basis.js"
import { resolveAggressiveSellFillAllocations } from "../../../domain/strategies/aggressive/resolve-aggressive-sell-fill-allocations.js"
import { createFillFingerprint } from "../../../domain/fills/fill-fingerprint.js"
import {
  closeAggressiveGridActiveLot,
  createAggressiveGridRuntimeState,
  markAggressiveGridBuySubmitted,
  recordAggressiveGridBuyFill,
  releaseAggressiveGridBuyReservation,
} from "../../../domain/strategies/aggressive/aggressive-grid-runtime-state.js"
import { createPositionLogSummary } from "../../../application/logging/trading-state-log-summary.js"
import { updateAggressiveTradingAccounting as applyAggressiveTradingAccounting } from "./update-trading-accounting.js"

const aggressiveInventoryBasisLedgersBySharedState = new WeakMap()
const aggressiveGridStatesBySharedState = new WeakMap()
const aggressiveGridTerminalOrdersBySharedState = new WeakMap()

function getAggressiveInventoryBasisLedgers({ state } = {}) {
  if (state.aggressiveInventoryBasisLedgers instanceof Map) {
    return state.aggressiveInventoryBasisLedgers
  }
  let ledgers = aggressiveInventoryBasisLedgersBySharedState.get(state)
  if (!ledgers) {
    ledgers = new Map()
    aggressiveInventoryBasisLedgersBySharedState.set(state, ledgers)
  }
  return ledgers
}

function getAggressiveGridTerminalOrders({ state } = {}) {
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

function createAggressiveGridTerminalOrderFingerprint({ order, canonicalFills } = {}) {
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

function resolveAggressiveGridTerminalOrderReplay({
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
      throw new Error("GC grid terminal order replay conflicts with previously reconciled fill history")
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

function getAggressiveGridStates({ state } = {}) {
  if (state.aggressiveGridStates instanceof Map) {
    return state.aggressiveGridStates
  }
  let gridStates = aggressiveGridStatesBySharedState.get(state)
  if (!gridStates) {
    gridStates = new Map()
    aggressiveGridStatesBySharedState.set(state, gridStates)
  }
  return gridStates
}

function validateAggressiveGridTransitionInput({ marketId, gridDepth, transition } = {}) {
  if (typeof marketId !== "string" || !marketId.trim()) {
    throw new TypeError("Aggressive grid state transition requires marketId")
  }
  if (!Number.isSafeInteger(gridDepth) || gridDepth < 1 || gridDepth > 20) {
    throw new RangeError("Aggressive grid state transition gridDepth must be an integer from 1 to 20")
  }
  if (typeof transition !== "function") {
    throw new TypeError("Aggressive grid state transition requires a transition function")
  }
}

function isAggressiveGridBuyFill({ fill, order, ownership } = {}) {
  return fill.side === "BUY" && (order !== undefined || ownership !== undefined)
}

function hasValidAggressiveGridBuyFillIdentity({ fill, order, ownership } = {}) {
  return order instanceof CanonicalOrder &&
    order.side === "BUY" &&
    order.market.id === fill.market.id &&
    order.brokerOrderId === fill.brokerOrderId &&
    (fill.clientOrderId === undefined || fill.clientOrderId === order.clientOrderId) &&
    ownership?.strategyId === StrategyId.COIN_GRABBER_AGGRESSIVE &&
    ownership.clientOrderId === order.clientOrderId &&
    ownership.purpose === "GRID_BUY"
}

function getAggressiveGridBuyFillReservation({ state, fill, order } = {}) {
  const gridState = getAggressiveGridStates({ state }).get(fill.market.id)
  if (!gridState) {
    throw new Error("GC grid BUY fill does not have an initialized grid runtime state")
  }
  const reservation = gridState.buyReservations.find((item) =>
    item.reservationId === order.clientOrderId)
  if (!reservation ||
      (reservation.brokerOrderId !== undefined &&
        reservation.brokerOrderId !== order.brokerOrderId)) {
    throw new Error("Aggressive grid BUY fill does not match an active reservation or canonical broker order")
  }
  return {
    gridState,
    reservation,
  }
}

function assertAggressiveGridBuyFillIdentity({ fill, order, ownership } = {}) {
  if (!hasValidAggressiveGridBuyFillIdentity({
    fill,
    order,
    ownership,
  })) {
    throw new Error("GC grid BUY fill requires matching canonical order and GRID_BUY ownership")
  }
}

function assertAggressiveGridBuyFillReplay({ gridState, reservation, order, fill } = {}) {
  const existingLot = gridState.activeLots.find((lot) => lot.lotId === fill.id)
  if (!existingLot ||
      existingLot.reservationId !== reservation.reservationId ||
      existingLot.brokerOrderId !== order.brokerOrderId) {
    throw new Error("Duplicate GC grid BUY fill has no matching applied runtime lot")
  }
}

function getAggressiveGridBuyFillBasisLot({ nextLedger, fill } = {}) {
  const fillLot = nextLedger.lots.find((lot) => lot.buyFillId === fill.id)
  if (!fillLot || fillLot.marketId !== fill.market.id) {
    throw new Error("Applied GC BUY fill has no matching per-BUY inventory basis lot")
  }
  return fillLot
}

function recordAggressiveGridBuyFillState({
  gridState,
  reservation,
  order,
  fill,
  fillLot,
} = {}) {
  const remainingQuoteCommitment = subtractDecimal({
    left: reservation.quoteCommitment,
    right: fillLot.originalQuoteCost,
  })
  return recordAggressiveGridBuyFill({
    state: gridState,
    reservationId: reservation.reservationId,
    brokerOrderId: order.brokerOrderId,
    lotId: fill.id,
    remainingQuoteCommitment,
  })
}

function prepareAggressiveGridBuyFillState({
  state,
  fill,
  order,
  ownership,
  nextLedger,
  applied,
} = {}) {
  if (!isAggressiveGridBuyFill({
    fill,
    order,
    ownership,
  })) {
    return undefined
  }
  assertAggressiveGridBuyFillIdentity({
    fill,
    order,
    ownership,
  })
  const { gridState, reservation } = getAggressiveGridBuyFillReservation({
    state,
    fill,
    order,
  })
  if (!applied) {
    assertAggressiveGridBuyFillReplay({
      gridState,
      reservation,
      order,
      fill,
    })
    return gridState
  }
  const fillLot = getAggressiveGridBuyFillBasisLot({
    nextLedger,
    fill,
  })
  return recordAggressiveGridBuyFillState({
    gridState,
    reservation,
    order,
    fill,
    fillLot,
  })
}

function logAggressiveAccountingRejection({ logger, fill, result } = {}) {
  logger.error?.({
    message: "Aggressive execution accounting rejected",
    executionId: fill?.id,
    symbol: fill?.market?.symbol,
    errors: (result.errors ?? []).map((error) => ({
      name: error?.name,
      message: error?.message ?? String(error),
    })),
  })
  return result
}

function reconcileAggressiveGridBuyAccountingState({
  state,
  fill,
  order,
  ownership,
  nextLedger,
  applied,
  logger,
} = {}) {
  try {
    return toResult({
      data: prepareAggressiveGridBuyFillState({
        state,
        fill,
        order,
        ownership,
        nextLedger,
        applied,
      }),
    })
  } catch (error) {
    logger.error?.({
      message: "Aggressive grid BUY fill reconciliation rejected",
      executionId: fill?.id,
      symbol: fill?.market?.symbol,
      errors: [{
        name: error?.name,
        message: error?.message ?? String(error),
      }],
    })
    return toResult({ error })
  }
}

async function captureAggressiveFillCommissionBaseline({
  fill,
  applied,
  onCommissionAsset,
  logger,
  collectThirdAssetCommissions,
  captureThirdAssetCommissionBaselines,
} = {}) {
  if (applied !== true) {
    return
  }
  const thirdAssetCommissions = collectThirdAssetCommissions({ fill })
  if (thirdAssetCommissions instanceof Map) {
    await captureThirdAssetCommissionBaselines({
      onCommissionAsset,
      logger,
      fill,
      commissions: thirdAssetCommissions,
    })
  }
}

function commitAggressiveTradingAccountingState({
  state,
  fill,
  result,
  nextGridState,
  logger,
} = {}) {
  state.portfolio = result.data.portfolio
  getAggressiveInventoryBasisLedgers({ state }).set(fill.market.id, result.data.inventoryBasisLedger)
  if (nextGridState !== undefined) {
    getAggressiveGridStates({ state }).set(fill.market.id, nextGridState)
  }
  logger.debug?.({
    message: "Aggressive execution accounted",
    executionId: fill.id,
    tradeId: fill.tradeId,
    symbol: fill.market.symbol,
    applied: result.data.applied,
    duplicate: result.data.duplicate,
    position: createPositionLogSummary({
      position: state.portfolio.getPosition({
        marketId: fill.market.id,
        strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      }),
    }),
    ...(nextGridState === undefined ? {} : {
      gridState: {
        reservedQuote: nextGridState.reservedQuote,
        occupiedLevels: nextGridState.occupiedLevels,
        activeLotCount: nextGridState.activeLots.length,
      },
    }),
  })
}

async function runAggressiveTradingAccountingTransition({
  state,
  fill,
  order,
  ownership,
  allocations = [],
  logger,
  onCommissionAsset,
  collectThirdAssetCommissions,
  captureThirdAssetCommissionBaselines,
}) {
  const ledgerMap = getAggressiveInventoryBasisLedgers({ state })
  const inventoryBasisLedger = ledgerMap.get(fill?.market?.id) ??
    createAggressiveInventoryBasisLedger()
  const result = applyAggressiveTradingAccounting({
    portfolio: state.portfolio,
    inventoryBasisLedger,
    fill,
    allocations,
  })
  if (!result.ok) {
    return logAggressiveAccountingRejection({
      logger,
      fill,
      result,
    })
  }
  const gridResult = reconcileAggressiveGridBuyAccountingState({
    state,
    fill,
    order,
    ownership,
    nextLedger: result.data.inventoryBasisLedger,
    applied: result.data.applied,
    logger,
  })
  if (!gridResult.ok) {
    return gridResult
  }
  await captureAggressiveFillCommissionBaseline({
    fill,
    applied: result.data.applied,
    onCommissionAsset,
    logger,
    collectThirdAssetCommissions,
    captureThirdAssetCommissionBaselines,
  })
  commitAggressiveTradingAccountingState({
    state,
    fill,
    result,
    nextGridState: gridResult.data,
    logger,
  })
  return result
}

function runUpdateAggressiveTradingAccounting(input = {}) {
  return enqueueAccountingTransition({
    enqueueTransition: input.enqueueTransition,
    transition: () => runAggressiveTradingAccountingTransition(input),
  })
}


function hasValidAggressiveGridBuyTerminalOrder({
  order,
  ownership,
  canonicalFills,
} = {}) {
  return order instanceof CanonicalOrder &&
    order.side === "BUY" &&
    ["FILLED", "CANCELED", "EXPIRED", "REJECTED"].includes(order.status) &&
    typeof order.brokerOrderId === "string" &&
    Boolean(order.brokerOrderId.trim()) &&
    ownership?.strategyId === StrategyId.COIN_GRABBER_AGGRESSIVE &&
    ownership.clientOrderId === order.clientOrderId &&
    ownership.purpose === "GRID_BUY" &&
    Array.isArray(canonicalFills)
}

function assertAggressiveGridBuyTerminalOrder({ order, ownership, canonicalFills } = {}) {
  if (!hasValidAggressiveGridBuyTerminalOrder({
    order,
    ownership,
    canonicalFills,
  })) {
    throw new Error("GC grid BUY terminal reconciliation requires canonical order, ownership and complete fill history")
  }
}

function getAggressiveGridBuyTerminalReservation({ state, order } = {}) {
  const gridStates = getAggressiveGridStates({ state })
  const gridState = gridStates.get(order.market.id)
  if (!gridState) {
    throw new Error("GC grid BUY terminal reconciliation has no initialized grid runtime state")
  }
  const reservation = gridState.buyReservations.find((item) =>
    item.reservationId === order.clientOrderId)
  if (!reservation ||
      (reservation.brokerOrderId !== undefined &&
        reservation.brokerOrderId !== order.brokerOrderId)) {
    throw new Error("GC grid BUY terminal order does not match its active reservation")
  }
  return {
    gridStates,
    gridState,
    reservation,
  }
}

function assertAggressiveGridBuyTerminalFill({
  fill,
  order,
  gridState,
  fillIds,
} = {}) {
  if (!(fill instanceof Fill) ||
      fill.side !== "BUY" ||
      fill.market.id !== order.market.id ||
      fill.brokerOrderId !== order.brokerOrderId ||
      (fill.clientOrderId !== undefined && fill.clientOrderId !== order.clientOrderId) ||
      fillIds.has(fill.id)) {
    throw new Error("GC grid BUY terminal fill history contains invalid or conflicting executions")
  }
  const lot = gridState.activeLots.find((item) => item.lotId === fill.id)
  if (!lot ||
      lot.reservationId !== order.clientOrderId ||
      lot.brokerOrderId !== order.brokerOrderId) {
    throw new Error("GC grid BUY terminal fill history is not fully applied to its originating reservation")
  }
}

function getAggressiveGridBuyTerminalFillQuantity({
  order,
  gridState,
  canonicalFills,
} = {}) {
  let reconciledQuantity = "0"
  const fillIds = new Set()
  for (const fill of canonicalFills) {
    assertAggressiveGridBuyTerminalFill({
      fill,
      order,
      gridState,
      fillIds,
    })
    fillIds.add(fill.id)
    reconciledQuantity = addDecimal({
      left: reconciledQuantity,
      right: fill.quantity.amount,
    })
  }
  if (compareDecimal({
    left: reconciledQuantity,
    right: order.executedQuantity.amount,
  }) !== 0) {
    throw new Error("GC grid BUY terminal fill history does not reconcile to canonical executed quantity")
  }
  return reconciledQuantity
}

function markAggressiveGridBuyTerminalReservationSubmitted({
  gridState,
  reservation,
  order,
} = {}) {
  if (reservation.status !== "RESERVED") {
    return gridState
  }
  return markAggressiveGridBuySubmitted({
    state: gridState,
    reservationId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
}

function reconcileAggressiveGridBuyTerminalState({
  state,
  order,
  ownership,
  canonicalFills,
} = {}) {
  assertAggressiveGridBuyTerminalOrder({
    order,
    ownership,
    canonicalFills,
  })
  const gridStates = getAggressiveGridStates({ state })
  const gridState = gridStates.get(order.market.id)
  if (!gridState) {
    throw new Error("GC grid BUY terminal reconciliation has no initialized grid runtime state")
  }
  const replay = resolveAggressiveGridTerminalOrderReplay({
    state,
    order,
    canonicalFills,
  })
  if (replay.existing) {
    return gridState
  }
  const { reservation } = getAggressiveGridBuyTerminalReservation({
    state,
    order,
  })
  getAggressiveGridBuyTerminalFillQuantity({
    order,
    gridState,
    canonicalFills,
  })
  const submitted = markAggressiveGridBuyTerminalReservationSubmitted({
    gridState,
    reservation,
    order,
  })
  const released = releaseAggressiveGridBuyReservation({
    state: submitted,
    reservationId: order.clientOrderId,
    terminalOutcome: order.status,
    fillReconciled: true,
  })
  gridStates.set(order.market.id, released)
  replay.terminalOrders.set(order.clientOrderId, {
    fingerprint: replay.fingerprint,
  })
  return released
}

function hasValidAggressiveGridSellTerminalOrder({
  order,
  ownership,
  canonicalFills,
} = {}) {
  return order instanceof CanonicalOrder &&
    order.side === "SELL" &&
    ["FILLED", "CANCELED", "EXPIRED", "REJECTED"].includes(order.status) &&
    typeof order.brokerOrderId === "string" &&
    Boolean(order.brokerOrderId.trim()) &&
    ownership?.strategyId === StrategyId.COIN_GRABBER_AGGRESSIVE &&
    ownership.clientOrderId === order.clientOrderId &&
    ownership.purpose === "GRID_SELL" &&
    typeof ownership.inventoryLotId === "string" &&
    Boolean(ownership.inventoryLotId.trim()) &&
    Array.isArray(canonicalFills)
}

function assertAggressiveGridSellTerminalOrder({ order, ownership, canonicalFills } = {}) {
  if (!hasValidAggressiveGridSellTerminalOrder({
    order,
    ownership,
    canonicalFills,
  })) {
    throw new Error("GC grid SELL terminal reconciliation requires canonical order, originating-lot ownership and complete fill history")
  }
}

function validateAggressiveGridSellTerminalFill({
  fill,
  order,
  inventoryBasisLedger,
  inventoryLotId,
  fillIds,
} = {}) {
  if (!(fill instanceof Fill) ||
      fill.side !== "SELL" ||
      fill.market.id !== order.market.id ||
      fill.brokerOrderId !== order.brokerOrderId ||
      (fill.clientOrderId !== undefined && fill.clientOrderId !== order.clientOrderId) ||
      fillIds.has(fill.id)) {
    throw new Error("GC grid SELL terminal fill history contains invalid or conflicting executions")
  }
  const appliedFill = inventoryBasisLedger.appliedFills.find((item) =>
    item.fillId === fill.id)
  const expectedAllocations = resolveAggressiveSellFillAllocations({
    fill,
    inventoryLotId,
  })
  const expectedAllocationFingerprint = createAggressiveSellAllocationFingerprint({
    allocations: expectedAllocations,
  })
  if (!appliedFill ||
      appliedFill.side !== "SELL" ||
      appliedFill.fingerprint !== createFillFingerprint({ fill }) ||
      appliedFill.allocationFingerprint !== expectedAllocationFingerprint) {
    throw new Error("GC grid SELL terminal fill history is not fully applied to its originating inventory basis")
  }
  fillIds.add(fill.id)
  return fill.quantity.amount
}

function getAppliedAggressiveGridSellFillIds({
  inventoryBasisLedger,
  order,
} = {}) {
  return inventoryBasisLedger.appliedFills
    .filter((applied) => {
      if (applied.side !== "SELL") {
        return false
      }
      const fillFacts = JSON.parse(applied.fingerprint)
      return fillFacts.marketId === order.market.id &&
        fillFacts.brokerOrderId === order.brokerOrderId
    })
    .map((applied) => applied.fillId)
}

function assertAggressiveGridSellFillHistoryComplete({
  inventoryBasisLedger,
  order,
  canonicalFills,
} = {}) {
  const appliedFillIds = new Set(getAppliedAggressiveGridSellFillIds({
    inventoryBasisLedger,
    order,
  }))
  if (appliedFillIds.size !== canonicalFills.length ||
      canonicalFills.some((fill) => !appliedFillIds.has(fill.id))) {
    throw new Error("GC grid SELL terminal fill history does not include every applied execution for the broker order")
  }
}

function validateAggressiveGridSellTerminalFillHistory({
  order,
  inventoryBasisLedger,
  inventoryLotId,
  canonicalFills,
} = {}) {
  let reconciledQuantity = "0"
  const fillIds = new Set()
  for (const fill of canonicalFills) {
    reconciledQuantity = addDecimal({
      left: reconciledQuantity,
      right: validateAggressiveGridSellTerminalFill({
        fill,
        order,
        inventoryBasisLedger,
        inventoryLotId,
        fillIds,
      }),
    })
  }
  assertAggressiveGridSellFillHistoryComplete({
    inventoryBasisLedger,
    order,
    canonicalFills,
  })
  if (compareDecimal({
    left: reconciledQuantity,
    right: order.executedQuantity.amount,
  }) !== 0) {
    throw new Error("GC grid SELL terminal fill history does not reconcile to canonical executed quantity")
  }
  return reconciledQuantity
}

function findAggressiveGridSellTerminalLot({
  inventoryBasisLedger,
  gridState,
  order,
  ownership,
} = {}) {
  const lot = inventoryBasisLedger.lots.find((item) =>
    item.buyFillId === ownership.inventoryLotId &&
    item.marketId === order.market.id)
  if (!lot || !gridState.activeLots.some((item) => item.lotId === lot.buyFillId)) {
    throw new Error("GC grid SELL terminal order does not match an active originating BUY lot")
  }
  return lot
}

function recordAggressiveGridSellTerminalReplay({
  gridStates,
  replay,
  order,
  nextGridState,
  lot,
  lotClosed,
} = {}) {
  gridStates.set(order.market.id, nextGridState)
  replay.terminalOrders.set(order.clientOrderId, {
    fingerprint: replay.fingerprint,
    lotClosed,
    remainingBaseQuantity: lot.remainingBaseQuantity,
  })
  return {
    gridState: nextGridState,
    lotClosed,
    remainingBaseQuantity: lot.remainingBaseQuantity,
  }
}

function createAggressiveGridSellReplayResult({ gridState, existing } = {}) {
  return {
    gridState,
    lotClosed: existing.lotClosed,
    remainingBaseQuantity: existing.remainingBaseQuantity,
  }
}

function reconcileAggressiveGridSellTerminalState({
  state,
  order,
  ownership,
  canonicalFills,
} = {}) {
  assertAggressiveGridSellTerminalOrder({
    order,
    ownership,
    canonicalFills,
  })
  const gridStates = getAggressiveGridStates({ state })
  const gridState = gridStates.get(order.market.id)
  const inventoryBasisLedger = getAggressiveInventoryBasisLedgers({ state }).get(order.market.id)
  if (!gridState || !inventoryBasisLedger) {
    throw new Error("GC grid SELL terminal reconciliation requires initialized grid and inventory basis state")
  }
  const replay = resolveAggressiveGridTerminalOrderReplay({
    state,
    order,
    canonicalFills,
  })
  if (replay.existing) {
    return createAggressiveGridSellReplayResult({
      gridState,
      existing: replay.existing,
    })
  }
  const lot = findAggressiveGridSellTerminalLot({
    inventoryBasisLedger,
    gridState,
    order,
    ownership,
  })
  validateAggressiveGridSellTerminalFillHistory({
    order,
    inventoryBasisLedger,
    inventoryLotId: ownership.inventoryLotId,
    canonicalFills,
  })
  const lotClosed = compareDecimal({
    left: lot.remainingBaseQuantity,
    right: "0",
  }) === 0
  const nextGridState = lotClosed
    ? closeAggressiveGridActiveLot({
        state: gridState,
        lotId: lot.buyFillId,
        sellReconciled: true,
      })
    : gridState
  return recordAggressiveGridSellTerminalReplay({
    gridStates,
    replay,
    order,
    nextGridState,
    lot,
    lotClosed,
  })
}

function createAggressiveGridStateOperations({ state, enqueueTransition } = {}) {
  const transitionAggressiveGridState = ({
    marketId,
    gridDepth,
    transition,
  } = {}) => {
    validateAggressiveGridTransitionInput({
      marketId,
      gridDepth,
      transition,
    })
    return enqueueAccountingTransition({
      enqueueTransition,
      transition: () => {
        const gridStates = getAggressiveGridStates({
          state,
        })
        const currentState = gridStates.get(marketId) ??
          createAggressiveGridRuntimeState({
            gridDepth,
          })
        if (currentState.gridDepth !== gridDepth) {
          throw new Error("Aggressive grid state gridDepth cannot change during an active account market state")
        }
        const nextState = transition(currentState)
        if (!nextState || typeof nextState !== "object" ||
          !Object.isFrozen(nextState) || nextState.gridDepth !== gridDepth) {
          throw new TypeError("Aggressive grid state transition must return an immutable state with matching gridDepth")
        }
        gridStates.set(marketId, nextState)
        return nextState
      },
    })
  }
  const getAggressiveGridState = ({ marketId } = {}) => {
    if (typeof marketId !== "string" || !marketId.trim()) {
      throw new TypeError("Aggressive grid state lookup requires marketId")
    }
    return getAggressiveGridStates({
      state,
    }).get(marketId)
  }
  return {
    getAggressiveGridState,
    transitionAggressiveGridState,
  }
}

function createAggressiveGridBuyTerminalOperation({ state, enqueueTransition } = {}) {
  return ({ order, ownership, canonicalFills } = {}) => enqueueAccountingTransition({
    enqueueTransition,
    transition: () => {
      try {
        const gridState = reconcileAggressiveGridBuyTerminalState({
          state,
          order,
          ownership,
          canonicalFills,
        })
        return toResult({
          data: {
            reconciled: true,
            reservedQuote: gridState.reservedQuote,
            occupiedLevels: gridState.occupiedLevels,
          },
        })
      } catch (error) {
        return toResult({ error })
      }
    },
  })
}

function createAggressiveGridSellTerminalOperation({ state, enqueueTransition } = {}) {
  return ({ order, ownership, canonicalFills } = {}) => enqueueAccountingTransition({
    enqueueTransition,
    transition: () => {
      try {
        const result = reconcileAggressiveGridSellTerminalState({
          state,
          order,
          ownership,
          canonicalFills,
        })
        return toResult({
          data: {
            reconciled: true,
            lotClosed: result.lotClosed,
            remainingBaseQuantity: result.remainingBaseQuantity,
            occupiedLevels: result.gridState.occupiedLevels,
          },
        })
      } catch (error) {
        return toResult({ error })
      }
    },
  })
}



function enqueueAccountingTransition({ enqueueTransition, transition } = {}) {
  return enqueueTransition(transition)
}

/**
 * Create the Aggressive strategy's account-scoped Portfolio capabilities.
 *
 * The shared Portfolio workflow supplies the account state and serialized
 * transition queue. This module owns Aggressive inventory-basis and grid
 * lifecycle behavior without taking ownership of the shared Portfolio.
 *
 * @param {object} options
 * @param {object} options.state Shared account runtime state.
 * @param {Function} options.enqueueTransition Account-wide serialized transition port.
 * @param {Function} options.collectThirdAssetCommissions Shared commission-asset collector.
 * @param {Function} options.captureThirdAssetCommissionBaselines Shared commission-baseline persistence effect.
 * @param {object} [options.logger] Structured workflow logger.
 * @param {Function} [options.onCommissionAsset] Optional durable commission-baseline callback.
 * @returns {object} Aggressive accounting, inventory and grid-state operations.
 */
export function createPortfolioCapabilities({
  state,
  enqueueTransition,
  collectThirdAssetCommissions,
  captureThirdAssetCommissionBaselines,
  logger,
  onCommissionAsset,
} = {}) {
  if (!state || typeof state !== "object") {
    throw new TypeError("Aggressive Portfolio capabilities require shared account state")
  }
  if (typeof enqueueTransition !== "function") {
    throw new TypeError("Aggressive Portfolio capabilities require the account transition queue")
  }
  if (typeof collectThirdAssetCommissions !== "function") {
    throw new TypeError("Aggressive Portfolio capabilities require the shared commission collector")
  }
  if (typeof captureThirdAssetCommissionBaselines !== "function") {
    throw new TypeError("Aggressive Portfolio capabilities require the shared commission-baseline effect")
  }
  return {
    updateAggressiveTradingAccounting: ({ fill, order, ownership, allocations } = {}) =>
      runUpdateAggressiveTradingAccounting({
        state,
        enqueueTransition,
        fill,
        order,
        ownership,
        allocations,
        logger,
        onCommissionAsset,
        collectThirdAssetCommissions,
        captureThirdAssetCommissionBaselines,
      }),
    getAggressiveInventoryBasisLedger: ({ marketId } = {}) =>
      getAggressiveInventoryBasisLedgers({ state }).get(marketId),
    ...createAggressiveGridStateOperations({
      state,
      enqueueTransition,
    }),
    reconcileAggressiveGridBuyOrderTerminal: createAggressiveGridBuyTerminalOperation({
      state,
      enqueueTransition,
    }),
    reconcileAggressiveGridSellOrderTerminal: createAggressiveGridSellTerminalOperation({
      state,
      enqueueTransition,
    }),
  }
}
