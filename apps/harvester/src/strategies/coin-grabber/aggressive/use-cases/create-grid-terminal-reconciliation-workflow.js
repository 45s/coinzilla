import { CanonicalOrder, Fill } from "@coinzilla/entities"
import { addDecimal, compareDecimal, toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { createAggressiveSellAllocationFingerprint } from "../domain/inventory-basis.js"
import { resolveAggressiveSellFillAllocations } from "../domain/resolve-sell-fill-allocations.js"
import { createFillFingerprint } from "../../../../domain/fills/fill-fingerprint.js"
import {
  closeAggressiveGridActiveLot,
  markAggressiveGridBuySubmitted,
  releaseAggressiveGridBuyReservation,
} from "../domain/grid-runtime-state.js"
import { getAggressiveInventoryBasisLedgers, getAggressiveGridStates } from "./create-grid-state-workflow.js"
import {
  resolveAggressiveGridTerminalOrderReplay,
} from "./create-grid-terminal-order-state.js"

import { createAggressiveStrategyError, AGGRESSIVE_STRATEGY_ERROR_CODES } from "../domain/strategy-error.js"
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
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.BUY_TERMINAL_RECONCILIATION_INVALID,
message: "REASON: Aggressive grid BUY terminal reconciliation requires canonical order, ownership and complete fill history" })
  }
}

function getAggressiveGridBuyTerminalReservation({ state, order } = {}) {
  const gridStates = getAggressiveGridStates({ state })
  const gridState = gridStates.get(order.market.id)
  if (!gridState) {
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.BUY_TERMINAL_RECONCILIATION_INVALID,
message: "REASON: Aggressive grid BUY terminal reconciliation has no initialized grid runtime state" })
  }
  const reservation = gridState.buyReservations.find((item) =>
    item.reservationId === order.clientOrderId)
  if (!reservation ||
      (reservation.brokerOrderId !== undefined &&
        reservation.brokerOrderId !== order.brokerOrderId)) {
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.BUY_TERMINAL_RECONCILIATION_INVALID,
message: "REASON: Aggressive grid BUY terminal order does not match its active reservation" })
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
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.BUY_TERMINAL_RECONCILIATION_INVALID,
message: "REASON: Aggressive grid BUY terminal fill history contains invalid or conflicting executions" })
  }
  const lot = gridState.activeLots.find((item) => item.lotId === fill.id)
  if (!lot ||
      lot.reservationId !== order.clientOrderId ||
      lot.brokerOrderId !== order.brokerOrderId) {
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.BUY_TERMINAL_RECONCILIATION_INVALID,
message: "REASON: Aggressive grid BUY terminal fill history is not fully applied to its originating reservation" })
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
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.BUY_TERMINAL_RECONCILIATION_INVALID,
message: "REASON: Aggressive grid BUY terminal fill history does not reconcile to canonical executed quantity" })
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
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.BUY_TERMINAL_RECONCILIATION_INVALID,
message: "REASON: Aggressive grid BUY terminal reconciliation has no initialized grid runtime state" })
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
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.SELL_TERMINAL_RECONCILIATION_INVALID,
message: "REASON: Aggressive grid SELL terminal reconciliation requires canonical order, originating-lot ownership and complete fill history" })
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
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.SELL_TERMINAL_RECONCILIATION_INVALID,
message: "REASON: Aggressive grid SELL terminal fill history contains invalid or conflicting executions" })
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
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.SELL_TERMINAL_RECONCILIATION_INVALID,
message: "REASON: Aggressive grid SELL terminal fill history is not fully applied to its originating inventory basis" })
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
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.SELL_TERMINAL_RECONCILIATION_INVALID,
message: "REASON: Aggressive grid SELL terminal fill history does not include every applied execution for the broker order" })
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
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.SELL_TERMINAL_RECONCILIATION_INVALID,
message: "REASON: Aggressive grid SELL terminal fill history does not reconcile to canonical executed quantity" })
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
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.SELL_TERMINAL_RECONCILIATION_INVALID,
message: "REASON: Aggressive grid SELL terminal order does not match an active originating BUY lot" })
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

function assertAggressiveGridSellTerminalStateAvailable({ gridState, inventoryBasisLedger }) {
  if (!gridState || !inventoryBasisLedger) {
    throw createAggressiveStrategyError({
      code: AGGRESSIVE_STRATEGY_ERROR_CODES.SELL_TERMINAL_RECONCILIATION_INVALID,
      message: "REASON: Aggressive grid SELL terminal reconciliation requires initialized grid and inventory basis state",
    })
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
  assertAggressiveGridSellTerminalStateAvailable({ gridState,
inventoryBasisLedger })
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

function createAggressiveGridBuyTerminalOperation({
  state,
  enqueueTransition,
} = {}) {
  return ({
    order,
    ownership,
    canonicalFills,
  } = {}) => enqueueTransition(() => {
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
  })
}

function createAggressiveGridSellTerminalOperation({
  state,
  enqueueTransition,
} = {}) {
  return ({ order, ownership, canonicalFills } = {}) => enqueueTransition(() => {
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
  })
}

export function createAggressiveGridTerminalReconciliationWorkflow({
  state,
  enqueueTransition,
} = {}) {
  return {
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
