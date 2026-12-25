import { CanonicalOrder } from "@coinzilla/entities"
import { subtractDecimal, toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { createAggressiveInventoryBasisLedger } from "../domain/inventory-basis.js"
import { recordAggressiveGridBuyFill } from "../domain/grid-runtime-state.js"
import { createPositionLogSummary } from "../../../../application/logging/trading-state-log-summary.js"
import { updateAggressiveTradingAccounting as applyAggressiveTradingAccounting } from "./update-trading-accounting.js"
import { getAggressiveInventoryBasisLedgers, getAggressiveGridStates } from "./create-grid-state-workflow.js"

import { createAggressiveStrategyError, AGGRESSIVE_STRATEGY_ERROR_CODES } from "../domain/strategy-error.js"
function isAggressiveGridBuyFill({
  fill,
  order,
  ownership,
} = {}) {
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
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.FILL_GRID_STATE_MISSING,
message: "REASON: Aggressive grid BUY fill does not have an initialized grid runtime state" })
  }
  const reservation = gridState.buyReservations.find((item) =>
    item.reservationId === order.clientOrderId)
  if (!reservation ||
      (reservation.brokerOrderId !== undefined &&
        reservation.brokerOrderId !== order.brokerOrderId)) {
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.FILL_RESERVATION_MISMATCH,
message: "REASON: Aggressive grid BUY fill does not match an active reservation or canonical broker order" })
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
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.FILL_ORDER_OWNERSHIP_MISMATCH,
message: "REASON: Aggressive grid BUY fill requires matching canonical order and GRID_BUY ownership" })
  }
}

function assertAggressiveGridBuyFillReplay({ gridState, reservation, order, fill } = {}) {
  const existingLot = gridState.activeLots.find((lot) => lot.lotId === fill.id)
  if (!existingLot ||
      existingLot.reservationId !== reservation.reservationId ||
      existingLot.brokerOrderId !== order.brokerOrderId) {
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.DUPLICATE_FILL_WITHOUT_LOT,
message: "REASON: Duplicate Aggressive grid BUY fill has no matching applied runtime lot" })
  }
}

function getAggressiveGridBuyFillBasisLot({ nextLedger, fill } = {}) {
  const fillLot = nextLedger.lots.find((lot) => lot.buyFillId === fill.id)
  if (!fillLot || fillLot.marketId !== fill.market.id) {
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.APPLIED_BUY_FILL_WITHOUT_LOT,
message: "Applied GC BUY fill has no matching per-BUY inventory basis lot" })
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
  return input.enqueueTransition(() => runAggressiveTradingAccountingTransition(input))
}

export function createAggressiveGridFillAccountingWorkflow({
  state,
  enqueueTransition,
  collectThirdAssetCommissions,
  captureThirdAssetCommissionBaselines,
  logger,
  onCommissionAsset,
} = {}) {
  return {
    updateAggressiveTradingAccounting: ({
      fill,
      order,
      ownership,
      allocations,
    } = {}) =>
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
  }
}
