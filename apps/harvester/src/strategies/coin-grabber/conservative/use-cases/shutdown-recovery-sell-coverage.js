import { addDecimal, compareDecimal, maxDecimal, subtractDecimal, SystemCustomError, toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"

export class ShutdownRecoveryError extends SystemCustomError {
  constructor({ code, message, context = {}, cause } = {}) {
    super(message, {
      code,
      context,
      ...(cause === undefined ? {} : { cause }),
    })
    this.name = "ShutdownRecoveryError"
  }
}

export function shutdownRecoveryError({ code, message, context = {}, cause } = {}) {
  return new ShutdownRecoveryError({ code, message, context, cause })
}

export function getShutdownRecoveryMetadata({ dependencies, symbol } = {}) {
  try {
    return dependencies.getCurrentMarketMetadata({ symbol })
  } catch (cause) {
    throw shutdownRecoveryError({
      code: "SHUTDOWN_RECOVERY_MARKET_METADATA_LOOKUP_FAILED",
      message: `Conservative shutdown recovery could not read market metadata for ${symbol}`,
      context: { symbol, operation: "read-market-metadata" },
      cause,
    })
  }
}

function getConservativeOrderOwnership({ state, order } = {}) {
  const context = {
    symbol: order.market?.symbol ?? null,
    clientOrderId: order.clientOrderId ?? null,
    brokerOrderId: order.brokerOrderId ?? null,
    operation: "resolve-recovery-sell-ownership",
  }
  if (typeof state.registry.getOwnership !== "function") {
    throw shutdownRecoveryError({
      code: "RECOVERY_SELL_OWNERSHIP_LOOKUP_FAILED",
      message: "Conservative shutdown recovery has no order-ownership lookup capability",
      context,
    })
  }
  try {
    return state.registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
  } catch (cause) {
    throw shutdownRecoveryError({
      code: "RECOVERY_SELL_OWNERSHIP_LOOKUP_FAILED",
      message: "Conservative shutdown recovery could not verify SELL order ownership",
      context,
      cause,
    })
  }
}

export function isConservativeOwnedSell({ state, order } = {}) {
  if (order?.side !== "SELL") {
    return false
  }
  const ownership = getConservativeOrderOwnership({ state, order })
  return ownership?.strategyId === StrategyId.COIN_GRABBER &&
    ownership.purpose === "RECOVERY_SELL"
}

export function getConservativeRecoverySellCancellationScope({ state, activeSells, symbol } = {}) {
  let ownerships
  try {
    ownerships = activeSells.map((order) => getConservativeOrderOwnership({
      state,
      order,
    }))
  } catch (cause) {
    return {
      ok: false,
      error: cause instanceof ShutdownRecoveryError
        ? cause
        : shutdownRecoveryError({
          code: "RECOVERY_SELL_OWNERSHIP_LOOKUP_FAILED",
          message: `Conservative shutdown recovery could not verify SELL ownership for ${symbol}`,
          context: { symbol, operation: "resolve-recovery-sell-cancellation-scope" },
          cause,
        }),
    }
  }
  const [first] = ownerships
  const sameScope = ownerships.length > 0 &&
    ownerships.every((ownership) =>
      ownership?.strategyId === StrategyId.COIN_GRABBER &&
      ownership.purpose === "RECOVERY_SELL" &&
      ownership.positionId === first?.positionId)
  if (!sameScope || typeof first?.positionId !== "string" || !first.positionId.trim()) {
    return {
      ok: false,
      error: shutdownRecoveryError({
        code: "RECOVERY_SELL_CANCELLATION_SCOPE_UNVERIFIED",
        message: "Conservative Recovery SELL cancellation requires one canonical strategy/position ownership scope",
        context: { symbol, operation: "verify-recovery-sell-cancellation-scope" },
      }),
    }
  }
  return {
    ok: true,
    scope: {
      strategyId: StrategyId.COIN_GRABBER,
      positionId: first.positionId,
    },
  }
}

function getShutdownRecoveryOrders({ dependencies, symbol, portfolio } = {}) {
  const activeOrdersForSymbol = dependencies.state.registry.orders.filter((order) =>
    order.market.symbol === symbol &&
    ["PENDING", "OPEN", "PARTIALLY_FILLED", "UNKNOWN"].includes(order.status))
  return {
    activeSellsForSymbol: activeOrdersForSymbol.filter((order) => isConservativeOwnedSell({
      state: dependencies.state,
      order,
    })),
    positionBySymbol: portfolio.getPosition({ strategyId: StrategyId.COIN_GRABBER,
      symbol }),
  }
}

function inventoryWithoutMarketMetadata({
  dependencies,
  symbol,
  portfolio,
  metadata,
  positionBySymbol,
  activeSells,
} = {}) {
  const marketEnabled = dependencies.pairs[symbol]?.enabled === true
  return {
    symbol,
    portfolio,
    metadata,
    position: positionBySymbol,
    activeSells,
    errorReason: positionBySymbol || activeSells.length > 0 || marketEnabled
      ? "MARKET_METADATA_UNAVAILABLE"
      : null,
    noRecoveryRequired: !positionBySymbol && activeSells.length === 0 && !marketEnabled,
  }
}

function sumRemainingSellQuantity({ orders } = {}) {
  let total = "0"
  for (const order of orders) {
    total = addDecimal({
      left: total,
      right: order.remainingQuantity.amount,
    })
  }
  return total
}

function createShutdownRecoveryInventorySummary({
  symbol,
  position,
  recoveryLedger,
  activeSells,
  keepQuantity,
}) {
  const activeQuantity = position?.quantity.amount ?? "0"
  const sellableQuantity = maxDecimal({
    left: "0",
    right: subtractDecimal({
      left: activeQuantity,
      right: keepQuantity,
    }),
  })
  // Position.spent is authoritative accumulated BUY cost, including actual commissions.
  // RecoveryLedger.buyCost is only a consistency mirror; the ledger contributes confirmed net SELL proceeds.
  const recoveryCost = position?.spent.amount ?? "0"
  const outstandingRecoveryAmount = maxDecimal({
    left: "0",
    right: subtractDecimal({
      left: recoveryCost,
      right: recoveryLedger?.netSellProceeds ?? "0",
    }),
  })
  const committedQuantity = sumRemainingSellQuantity({
    orders: activeSells,
  })
  const common = {
    symbol,
    activeQuantity,
    keepQuantity,
    sellableQuantity,
    outstandingRecoveryAmount,
    activeSellCount: activeSells.length,
    committedQuantity,
  }
  // A recovery SELL is only required while inventory remains above keepQuantity.
  // An outstanding cost balance cannot justify selling the retained keep quantity.
  return {
    common,
    requiresSell: compareDecimal({
      left: sellableQuantity,
      right: "0",
    }) > 0,
  }
}

function getActiveConservativeRecoverySells({ state, marketId } = {}) {
  return state.registry.getActiveOrders({
    marketId,
  }).filter((order) => isConservativeOwnedSell({
    state,
    order,
  }))
}

function buildShutdownRecoveryInventory({
  dependencies,
  symbol,
  portfolio,
  metadata,
  positionBySymbol,
} = {}) {
  const { state, getRecoveryLedger, pairs } = dependencies
  const position = portfolio.getPosition({
    strategyId: StrategyId.COIN_GRABBER,
    marketId: metadata.market.id,
  }) ?? positionBySymbol
  const recoveryLedger = getRecoveryLedger({
    marketId: metadata.market.id,
  })
  const activeSells = getActiveConservativeRecoverySells({
    state,
    marketId: metadata.market.id,
  })
  if (!position && activeSells.length === 0) {
    return {
      symbol,
      metadata,
      portfolio,
      position: null,
      recoveryLedger,
      activeSells,
      noRecoveryRequired: true,
    }
  }
  if (position && pairs[symbol].keepQuantity === undefined) {
    return {
      symbol,
      metadata,
      portfolio,
      position,
      recoveryLedger,
      activeSells,
      errorReason: "KEEP_QUANTITY_UNAVAILABLE",
    }
  }
  const summary = createShutdownRecoveryInventorySummary({
    symbol,
    position,
    recoveryLedger,
    activeSells,
    keepQuantity: String(pairs[symbol].keepQuantity ?? "0"),
  })
  return {
    symbol,
    metadata,
    portfolio,
    position,
    recoveryLedger,
    activeSells,
    ...summary,
    noRecoveryRequired: !summary.requiresSell && activeSells.length === 0,
  }
}

export function getShutdownRecoveryInventory({ dependencies, symbol } = {}) {
  const metadata = getShutdownRecoveryMetadata({ dependencies,
    symbol })
  const portfolio = dependencies.getPortfolio()
  const { activeSellsForSymbol, positionBySymbol } = getShutdownRecoveryOrders({ dependencies,
    symbol,
    portfolio,
  })
  if (!metadata?.market) {
    return inventoryWithoutMarketMetadata({ dependencies,
      symbol,
      portfolio,
      metadata,
      positionBySymbol,
      activeSells: activeSellsForSymbol,
    })
  }
  return buildShutdownRecoveryInventory({ dependencies,
    symbol,
    portfolio,
    metadata,
    positionBySymbol,
  })
}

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
        context: { symbol, operation: "evaluate-recovery-sell-decision" },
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
  const ownership = getConservativeOrderOwnership({ state, order })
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

export function assessShutdownRecoverySellCoverage({ dependencies, symbol } = {}) {
  try {
    const { pairs } = dependencies
    const inventory = getShutdownRecoveryInventory({ dependencies,
      symbol })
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
      return { covered: false,
        symbol,
        reason: "MARKET_METADATA_UNAVAILABLE" }
    }
    if (!inventory.requiresSell) {
      return inventory.activeSells.length === 0
        ? { covered: true,
          ...inventory.common }
        : { covered: false,
          ...inventory.common,
          reason: "RECOVERY_SELL_UNNECESSARY" }
    }
    const plan = getShutdownRecoverySellPlan({ dependencies,
      symbol,
      inventory })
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
  } catch (error) {
    if (!(error instanceof ShutdownRecoveryError)) {
      throw error
    }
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
    }
  }
}

export function isShutdownRecoveryInputUnavailable({ assessment } = {}) {
  return ["MARKET_PRICE_UNAVAILABLE", "STALE_MARKET_PRICE", "MARKET_METADATA_UNAVAILABLE", "MARKET_METADATA_LOOKUP_FAILED", "RECOVERY_SELL_OWNERSHIP_UNVERIFIED", "KEEP_QUANTITY_UNAVAILABLE", "RECOVERY_SELL_PLAN_UNAVAILABLE"].includes(assessment.reason)
}

export async function cancelStaleShutdownRecoverySells({ dependencies, symbol, assessment } = {}) {
  const { state, getCurrentMarketMetadata, cancelAndReconcileRecoverySells } = dependencies
  let metadata
  let activeSells
  try {
    metadata = getShutdownRecoveryMetadata({ dependencies: { getCurrentMarketMetadata }, symbol })
    if (!metadata?.market) {
      return {
        ok: false,
        error: shutdownRecoveryError({
          code: "SHUTDOWN_RECOVERY_MARKET_METADATA_UNAVAILABLE",
          message: `Conservative shutdown recovery cannot resolve market metadata for ${symbol}`,
          context: { symbol, operation: "resolve-recovery-sell-cancellation-market" },
        }),
      }
    }
    activeSells = state.registry.getActiveOrders({
      marketId: metadata.market.id,
    }).filter((order) => isConservativeOwnedSell({
      state,
      order,
    }))
  } catch (error) {
    return {
      ok: false,
      error: error instanceof ShutdownRecoveryError
        ? error
        : shutdownRecoveryError({
          code: "SHUTDOWN_RECOVERY_CANCELLATION_PRECONDITION_FAILED",
          message: `Conservative shutdown recovery could not verify cancellation preconditions for ${symbol}`,
          context: { symbol, operation: "verify-recovery-sell-cancellation-preconditions" },
          cause: error,
        }),
    }
  }
  if (activeSells.length === 0) {
    return { ok: true,
      assessment,
      canceledStaleSell: false }
  }
  const cancellationScope = getConservativeRecoverySellCancellationScope({
    state,
    activeSells,
    symbol,
  })
  if (!cancellationScope.ok) {
    return toResult({
      error: cancellationScope.error,
    })
  }
  let cancellation
  try {
    cancellation = await cancelAndReconcileRecoverySells({
      symbol,
      marketId: metadata.market.id,
      ...cancellationScope.scope,
    })
  } catch (cause) {
    return {
      ok: false,
      error: shutdownRecoveryError({
        code: "SHUTDOWN_RECOVERY_CANCELLATION_FAILED",
        message: `Conservative shutdown recovery SELL cancellation failed for ${symbol}`,
        context: { symbol, operation: "cancel-and-reconcile-recovery-sells" },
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
          context: { symbol, operation: "cancel-and-reconcile-recovery-sells" },
        }),
    }
  }
  return {
    ok: true,
    assessment: assessShutdownRecoverySellCoverage({ dependencies,
      symbol }),
    canceledStaleSell: true,
  }
}
