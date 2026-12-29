/** Canonical LPR BUY fill attribution and durable-before-publish accounting. */
import { Fill } from "@coinzilla/entities"
import { addDecimal } from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES,
  LegacyPositionReducerAccountingError,
} from "../domain/accounting-error.js"
import {
  assertCanonicalLegacyPositionReducerBuyFillQuantities,
  isLegacyPositionReducerBuyExecutionIdentityCompatible,
} from "./helpers/buy-execution-calculations.js"
import { createLegacyPositionReducerTransitionCycleState } from "./cycle-state.js"

function resolveLegacyPositionReducerBuyOrderOwnership({ registry, fill }) {
  if (!(fill instanceof Fill) || fill.side !== "BUY") {
    throw new TypeError("Legacy Position Reducer BUY accounting requires a canonical BUY Fill")
  }
  const order = registry.getOrderByBrokerOrderId({
    brokerOrderId: fill.brokerOrderId,
    marketId: fill.market.id,
  })
  if (!order ||
      order.status === "REJECTED" ||
      order.side !== "BUY" ||
      (fill.clientOrderId !== undefined && fill.clientOrderId !== order.clientOrderId)) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer BUY Fill does not match a registered broker order identity",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RECONCILIATION_INVALID,
      context: {
        clientOrderId: fill.clientOrderId ?? null,
        brokerOrderId: fill.brokerOrderId,
        marketId: fill.market.id,
      },
    })
  }
  const ownership = registry.getOwnership({
    clientOrderId: order.clientOrderId,
    brokerOrderId: fill.brokerOrderId,
    marketId: fill.market.id,
  })
  if (!ownership ||
      ownership.strategyId !== StrategyId.LEGACY_POSITION_REDUCER ||
      ownership.purpose !== "RECOVERY_BUY" ||
      typeof ownership.cycleId !== "string" ||
      !ownership.cycleId.trim()) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer BUY Fill requires registered LPR Position and cycle ownership",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.OWNERSHIP_MISSING,
      context: {
        clientOrderId: order.clientOrderId,
        brokerOrderId: fill.brokerOrderId,
        marketId: fill.market.id,
      },
    })
  }
  return {
    order,
    ownership,
  }
}

function createNextLegacyPositionReducerBuyExecution({ state, fill, ownership } = {}) {
  const { quantity, quoteQuantity } = assertCanonicalLegacyPositionReducerBuyFillQuantities({ fill })
  const existing = state.legacyPositionReducerBuyExecutionByCycle.get(ownership.cycleId)
  const identity = {
    cycleId: ownership.cycleId,
    marketId: fill.market.id,
    positionId: ownership.positionId,
    baseAssetId: fill.market.baseAsset.id,
    quoteAssetId: fill.market.quoteAsset.id,
  }
  if (!isLegacyPositionReducerBuyExecutionIdentityCompatible({
    existing,
    identity,
  })) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer cycle identity was reused across a different market, Position or asset pair",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RESERVATION_CONFLICT,
      context: {
        cycleId: identity.cycleId,
        marketId: identity.marketId,
        positionId: identity.positionId,
        baseAsset: identity.baseAsset,
        quoteAsset: identity.quoteAsset,
      },
    })
  }
  return Object.freeze({
    ...identity,
    quantity: addDecimal({
      left: existing?.quantity ?? "0",
      right: quantity,
    }),
    quoteQuantity: addDecimal({
      left: existing?.quoteQuantity ?? "0",
      right: quoteQuantity,
    }),
  })
}

export async function applyLegacyPositionReducerBuyFillTransition({
  state,
  fill,
  onOperationalStateExecutionFill,
}) {
  const { order, ownership } = resolveLegacyPositionReducerBuyOrderOwnership({
    registry: state.orderRegistry,
    fill,
  })
  const result = state.portfolio.applyFill({
    fill,
    positionId: ownership.positionId,
    strategyId: ownership.strategyId,
  })
  const nextBuyExecution = result.applied
    ? createNextLegacyPositionReducerBuyExecution({
        state,
        fill,
        ownership,
      })
    : undefined
  if (result.applied && onOperationalStateExecutionFill) {
    const durableResult = await onOperationalStateExecutionFill({
      fill,
      order,
      ownership,
    })
    if (durableResult?.ok !== true || durableResult.data?.durable !== true) {
      throw durableResult?.errors?.[0] ??
        new LegacyPositionReducerAccountingError({
          message: "Execution-fill fact append did not confirm durable commitment",
          code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.DURABLE_FACT_COMMIT_FAILED,
          context: {
            clientOrderId: order.clientOrderId,
            cycleId: ownership.cycleId,
          },
        })
    }
  }
  state.portfolio = result.portfolio
  if (nextBuyExecution) {
    state.legacyPositionReducerBuyExecutionByCycle.set(ownership.cycleId, nextBuyExecution)
    state.legacyPositionReducerCycleStates.set(nextBuyExecution.marketId, createLegacyPositionReducerTransitionCycleState({
      marketId: nextBuyExecution.marketId,
      cycleId: ownership.cycleId,
      positionId: ownership.positionId,
    }))
  }
  return Object.freeze({
    ...result,
    order,
    ownership,
  })
}
