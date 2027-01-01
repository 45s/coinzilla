import { addDecimal, compareDecimal, maxDecimal, subtractDecimal, SystemCustomError } from "@coinzilla/utils"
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
  return new ShutdownRecoveryError({
    code,
    message,
    context,
    cause,
  })
}

export function getShutdownRecoveryMetadata({ dependencies, symbol } = {}) {
  try {
    return dependencies.getCurrentMarketMetadata({ symbol })
  } catch (cause) {
    throw shutdownRecoveryError({
      code: "SHUTDOWN_RECOVERY_MARKET_METADATA_LOOKUP_FAILED",
      message: `Conservative shutdown recovery could not read market metadata for ${symbol}`,
      context: {
        symbol,
        operation: "read-market-metadata",
      },
      cause,
    })
  }
}

export function getConservativeOrderOwnership({ state, order } = {}) {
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
  const ownership = getConservativeOrderOwnership({
    state,
    order,
  })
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
          context: {
            symbol,
            operation: "resolve-recovery-sell-cancellation-scope",
          },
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
        context: {
          symbol,
          operation: "verify-recovery-sell-cancellation-scope",
        },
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
