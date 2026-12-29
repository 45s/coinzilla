import { compareDecimal, toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import {
  ShutdownRecoveryError,
  getConservativeOrderOwnership,
  getConservativeRecoverySellCancellationScope,
  getShutdownRecoveryInventory,
  getShutdownRecoveryMetadata,
  isConservativeOwnedSell,
  shutdownRecoveryError,
} from "./shutdown-recovery-sell-inventory.js"

function getShutdownRecoverySellPlan({ dependencies, symbol, inventory } = {}) {
  const { state, strategyPolicy, pairs, settings } = dependencies
  const marketPrice = state.prices.get(symbol)
  if (!marketPrice) {return { reason: "MARKET_PRICE_UNAVAILABLE" }}
  if (typeof dependencies.isMarketPriceFresh !== "function" ||
      !dependencies.isMarketPriceFresh(marketPrice)) {
    return { reason: "STALE_MARKET_PRICE" }
  }
  try {
    const decision = strategyPolicy.evaluate({
      marketPrice,
      pairConfig: pairs[symbol],
      settings,
      portfolio: inventory.portfolio,
      recoveryLedger: inventory.recoveryLedger,
      marketMetadata: inventory.metadata,
      activeOrders: [],
      // This value only feeds the BUY intent, which shutdown filters out.
      lastBuyPrice: state.lastBuyPrices.get(symbol) ?? marketPrice.price,
    })
    return {
      plannedSell: decision.actions.find((action) => action.side === "SELL"),
      inventoryDisposition: decision.inventoryDisposition ?? null,
      decisionReasonCode: decision.reasonCode ?? null,
      decisionReason: decision.reason ?? null,
    }
  } catch (cause) {
    const error = cause instanceof ShutdownRecoveryError
      ? cause
      : shutdownRecoveryError({
        code: "SHUTDOWN_RECOVERY_STRATEGY_EVALUATION_FAILED",
        message: `Conservative shutdown recovery could not evaluate a SELL decision for ${symbol}`,
        context: {
          symbol,
          operation: "evaluate-recovery-sell-decision",
        },
        cause,
      })
    return {
      reason: "RECOVERY_SELL_PLAN_UNAVAILABLE",
      error,
      errorCode: error.code,
      errorMessage: error.message,
      errorContext: error.context,
      cause: error,
    }
  }
}

function createShutdownRecoverySellFailure({
  common,
  plannedSell,
  reason,
  inventoryDisposition,
  decisionReasonCode,
  decisionReason,
}) {
  return {
    covered: false,
    ...common,
    reason,
    ...(plannedSell
      ? {
        requiredQuantity: plannedSell.quantity,
        requiredPrice: plannedSell.price,
      }
      : {}),
    ...(inventoryDisposition === undefined
      ? {}
      : { inventoryDisposition }),
    ...(decisionReasonCode ? { decisionReasonCode } : {}),
    ...(decisionReason ? { decisionReason } : {}),
  }
}

function getShutdownRecoverySellOrderFailure({ order } = {}) {
  const terminalOrUnknown = !["OPEN", "PARTIALLY_FILLED"].includes(order.status)
  const missingBrokerIdentity = typeof order.brokerOrderId !== "string" ||
    !order.brokerOrderId.trim()
  return terminalOrUnknown || missingBrokerIdentity
    ? "RECOVERY_SELL_STATE_UNRESOLVED"
    : null
}

function getShutdownRecoverySellComparisonReason({
  order,
  plannedSell,
  common,
}) {
  const quantityComparison = compareDecimal({
    left: order.remainingQuantity.amount,
    right: plannedSell.quantity,
  })
  if (quantityComparison !== 0) {
    return quantityComparison < 0
      ? "RECOVERY_SELL_UNDERSIZED"
      : "RECOVERY_SELL_OVERCOMMITTED"
  }
  const requiredPrice = common.outstandingRecoveryAmount === "0"
    ? "0"
    : plannedSell.price
  const minimumComparison = common.outstandingRecoveryAmount === "0" ? 1 : 0
  const priceComparison = compareDecimal({
    left: order.limitPrice?.amount ?? "0",
    right: requiredPrice,
  })
  return priceComparison < minimumComparison
    ? "RECOVERY_SELL_FINANCIALLY_INSUFFICIENT"
    : null
}

function getShutdownRecoverySellOwnershipFailure({ state, order, position } = {}) {
  const ownership = getConservativeOrderOwnership({
    state,
    order,
  })
  return ownership?.strategyId === StrategyId.COIN_GRABBER &&
    ownership.purpose === "RECOVERY_SELL" &&
    typeof ownership.positionId === "string" &&
    ownership.positionId === position?.positionId
    ? null
    : "RECOVERY_SELL_OWNERSHIP_UNVERIFIED"
}

function compareShutdownRecoverySell({ inventory, plannedSell, state } = {}) {
  const { activeSells, common } = inventory
  if (!plannedSell) {
    return createShutdownRecoverySellFailure({
      common,
      reason: "RECOVERY_SELL_UNAVAILABLE",
      inventoryDisposition: inventory.inventoryDisposition ?? null,
      decisionReasonCode: inventory.decisionReasonCode,
      decisionReason: inventory.decisionReason,
    })
  }
  if (activeSells.length !== 1) {
    return createShutdownRecoverySellFailure({
      common,
      plannedSell,
      reason: activeSells.length === 0
        ? "RECOVERY_SELL_MISSING"
        : "MULTIPLE_ACTIVE_RECOVERY_SELLS",
    })
  }
  const [order] = activeSells
  const orderFailure = getShutdownRecoverySellOrderFailure({
    order,
  })
  if (orderFailure) {
    return createShutdownRecoverySellFailure({
      common,
      plannedSell,
      reason: orderFailure,
    })
  }
  const ownershipFailure = getShutdownRecoverySellOwnershipFailure({
    state,
    order,
    position: inventory.position,
  })
  if (ownershipFailure) {
    return createShutdownRecoverySellFailure({
      common,
      plannedSell,
      reason: ownershipFailure,
    })
  }
  const reason = getShutdownRecoverySellComparisonReason({
    order,
    plannedSell,
    common,
  })
  return {
    covered: reason === null,
    ...common,
    requiredQuantity: plannedSell.quantity,
    requiredPrice: plannedSell.price,
    committedPrice: order.limitPrice?.amount ?? null,
    reason,
  }
}

function createNoRecoveryRequiredAssessment({ inventory, symbol, pairs } = {}) {
  const common = inventory.common ?? {
    activeQuantity: inventory.position?.quantity.amount ?? "0",
    keepQuantity: String(pairs[symbol]?.keepQuantity ?? "0"),
    sellableQuantity: "0",
    outstandingRecoveryAmount: "0",
    activeSellCount: 0,
    committedQuantity: "0",
  }
  return {
    covered: true,
    symbol,
    ...common,
    reason: common.outstandingRecoveryAmount !== "0"
      ? "KEEP_QUANTITY_RETAINED"
      : null,
  }
}

export { shutdownRecoveryError }

function createShutdownRecoveryTerminalAssessment({ inventory, symbol, pairs } = {}) {
  if (inventory.errorReason) {
    return {
      covered: false,
      symbol,
      reason: inventory.errorReason,
      activeSellCount: inventory.activeSells.length,
    }
  }
  if (inventory.noRecoveryRequired) {
    return createNoRecoveryRequiredAssessment({
      inventory,
      symbol,
      pairs,
    })
  }
  if (!inventory.metadata?.market) {
    return {
      covered: false,
      symbol,
      reason: "MARKET_METADATA_UNAVAILABLE",
    }
  }
  if (!inventory.requiresSell) {
    return inventory.activeSells.length === 0
      ? {
        covered: true,
        ...inventory.common,
      }
      : {
        covered: false,
        ...inventory.common,
        reason: "RECOVERY_SELL_UNNECESSARY",
      }
  }
  return null
}

function createShutdownRecoverySellPlanAssessment({ dependencies, symbol, inventory } = {}) {
  const plan = getShutdownRecoverySellPlan({
    dependencies,
    symbol,
    inventory,
  })
  if (plan.reason) {
    return {
      covered: false,
      ...inventory.common,
      reason: plan.reason,
      error: plan.error,
      errorCode: plan.errorCode ?? null,
      errorMessage: plan.errorMessage ?? null,
      errorContext: plan.errorContext ?? null,
      cause: plan.error,
    }
  }
  return compareShutdownRecoverySell({
    inventory: {
      ...inventory,
      inventoryDisposition: plan.inventoryDisposition,
      decisionReasonCode: plan.decisionReasonCode,
      decisionReason: plan.decisionReason,
    },
    plannedSell: plan.plannedSell,
    state: dependencies.state,
  })
}

function createShutdownRecoveryAssessmentFromInventory({ dependencies, symbol, inventory } = {}) {
  const terminalAssessment = createShutdownRecoveryTerminalAssessment({
    inventory,
    symbol,
    pairs: dependencies.pairs,
  })
  return terminalAssessment ?? createShutdownRecoverySellPlanAssessment({
    dependencies,
    symbol,
    inventory,
  })
}

function createShutdownRecoveryAssessmentFromError({ symbol, error } = {}) {
  const ownershipFailure = error.code === "RECOVERY_SELL_OWNERSHIP_LOOKUP_FAILED"
  return {
    covered: false,
    symbol,
    reason: ownershipFailure
      ? "RECOVERY_SELL_OWNERSHIP_UNVERIFIED"
      : "MARKET_METADATA_LOOKUP_FAILED",
    errorCode: error.code,
    errorMessage: error.message,
    errorContext: error.context,
    cause: error,
  }
}

export function assessShutdownRecoverySellCoverage({ dependencies, symbol } = {}) {
  try {
    const inventory = getShutdownRecoveryInventory({
      dependencies,
      symbol,
    })
    return createShutdownRecoveryAssessmentFromInventory({
      dependencies,
      symbol,
      inventory,
    })
  } catch (error) {
    if (!(error instanceof ShutdownRecoveryError)) {
      throw error
    }
    return createShutdownRecoveryAssessmentFromError({
      symbol,
      error,
    })
  }
}

export function isShutdownRecoveryInputUnavailable({ assessment } = {}) {
  return ["MARKET_PRICE_UNAVAILABLE", "STALE_MARKET_PRICE", "MARKET_METADATA_UNAVAILABLE", "MARKET_METADATA_LOOKUP_FAILED", "RECOVERY_SELL_OWNERSHIP_UNVERIFIED", "KEEP_QUANTITY_UNAVAILABLE", "RECOVERY_SELL_PLAN_UNAVAILABLE"].includes(assessment.reason)
}

function getShutdownRecoveryCancellationInputs({ dependencies, symbol } = {}) {
  const { state, getCurrentMarketMetadata } = dependencies
  try {
    const metadata = getShutdownRecoveryMetadata({
      dependencies: { getCurrentMarketMetadata },
      symbol,
    })
    if (!metadata?.market) {
      return {
        ok: false,
        error: shutdownRecoveryError({
          code: "SHUTDOWN_RECOVERY_MARKET_METADATA_UNAVAILABLE",
          message: `Conservative shutdown recovery cannot resolve market metadata for ${symbol}`,
          context: {
            symbol,
            operation: "resolve-recovery-sell-cancellation-market",
          },
        }),
      }
    }
    const activeSells = state.registry.getActiveOrders({
      marketId: metadata.market.id,
    }).filter((order) => isConservativeOwnedSell({
      state,
      order,
    }))
    return {
      ok: true,
      metadata,
      activeSells,
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof ShutdownRecoveryError
        ? error
        : shutdownRecoveryError({
          code: "SHUTDOWN_RECOVERY_CANCELLATION_PRECONDITION_FAILED",
          message: `Conservative shutdown recovery could not verify cancellation preconditions for ${symbol}`,
          context: {
            symbol,
            operation: "verify-recovery-sell-cancellation-preconditions",
          },
          cause: error,
        }),
    }
  }
}

async function performShutdownRecoverySellCancellation({ dependencies, symbol, metadata, scope } = {}) {
  let cancellation
  try {
    cancellation = await dependencies.cancelAndReconcileRecoverySells({
      symbol,
      marketId: metadata.market.id,
      ...scope,
    })
  } catch (cause) {
    return {
      ok: false,
      error: shutdownRecoveryError({
        code: "SHUTDOWN_RECOVERY_CANCELLATION_FAILED",
        message: `Conservative shutdown recovery SELL cancellation failed for ${symbol}`,
        context: {
          symbol,
          operation: "cancel-and-reconcile-recovery-sells",
        },
        cause,
      }),
    }
  }
  if (!cancellation?.ok || cancellation.data?.deferred === true) {
    return {
      ok: false,
      error: cancellation?.errors?.[0] ??
        shutdownRecoveryError({
          code: "SHUTDOWN_RECOVERY_CANCELLATION_UNRESOLVED",
          message: `Shutdown recovery SELL cancellation is unresolved for ${symbol}`,
          context: {
            symbol,
            operation: "cancel-and-reconcile-recovery-sells",
          },
        }),
    }
  }
  return {
    ok: true,
    assessment: assessShutdownRecoverySellCoverage({
      dependencies,
      symbol,
    }),
    canceledStaleSell: true,
  }
}

export async function cancelStaleShutdownRecoverySells({ dependencies, symbol, assessment } = {}) {
  const inputs = getShutdownRecoveryCancellationInputs({
    dependencies,
    symbol,
  })
  if (!inputs.ok) {
    return inputs
  }
  const { metadata, activeSells } = inputs
  if (activeSells.length === 0) {
    return {
      ok: true,
      assessment,
      canceledStaleSell: false,
    }
  }
  const cancellationScope = getConservativeRecoverySellCancellationScope({
    state: dependencies.state,
    activeSells,
    symbol,
  })
  if (!cancellationScope.ok) {
    return toResult({
      error: cancellationScope.error,
    })
  }
  return performShutdownRecoverySellCancellation({
    dependencies,
    symbol,
    metadata,
    scope: cancellationScope.scope,
  })
}
