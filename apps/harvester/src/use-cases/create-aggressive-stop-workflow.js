import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../domain/strategies/strategy-ids.js"

const ACTIVE_ORDER_STATUSES = new Set(["OPEN", "PARTIALLY_FILLED"])
const UNRESOLVED_ORDER_STATUSES = new Set([
  "PENDING_SUBMISSION",
  "SUBMISSION_UNKNOWN",
  "CANCEL_PENDING",
  "CANCEL_UNKNOWN",
  "UNKNOWN",
])

function getOwnedAggressiveOrders({
  orders,
  marketId,
  getOwnership,
} = {}) {
  return orders
    .filter((order) => order.market?.id === marketId)
    .map((order) => ({
      order,
      ownership: getOwnership({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      }),
    }))
    .filter(({ ownership }) =>
      ownership?.strategyId === StrategyId.COIN_GRABBER_AGGRESSIVE)
}

function getActiveInventoryLots({ inventoryBasisLedger } = {}) {
  return (inventoryBasisLedger?.lots ?? []).filter((lot) =>
    lot.marketId && lot.remainingBaseQuantity !== "0")
}

function validateAggressiveGridStateForStop({ gridState, inventoryLots } = {}) {
  if (!gridState && inventoryLots.length > 0) {
    throw new Error("GC STOP cannot prove inventory coverage without reconciled grid state")
  }
  if (!gridState) {
    return
  }
  if (gridState.mode !== "GRID") {
    throw new Error("GC STOP cannot complete while sticky RECOVERY requires consolidated recovery SELL execution")
  }
  if (gridState.buyReservations.length > 0) {
    throw new Error("GC STOP cannot complete while BUY reservations remain unresolved")
  }
  const gridLotIds = new Set(gridState.activeLots.map((lot) => lot.lotId))
  if (gridLotIds.size !== inventoryLots.length ||
      inventoryLots.some((lot) => !gridLotIds.has(lot.buyFillId))) {
    throw new Error("GC STOP requires exact parity between active grid lots and inventory basis lots")
  }
}

function auditAggressiveSellCoverage({
  gridState,
  inventoryBasisLedger,
  ownedOrders,
} = {}) {
  const inventoryLots = getActiveInventoryLots({ inventoryBasisLedger })
  validateAggressiveGridStateForStop({ gridState, inventoryLots })
  const unresolved = ownedOrders.filter(({ order }) =>
    UNRESOLVED_ORDER_STATUSES.has(order.status))
  if (unresolved.length > 0) {
    throw new Error("GC STOP cannot complete while owned order outcomes remain unknown")
  }
  const activeOrders = ownedOrders.filter(({ order }) =>
    ACTIVE_ORDER_STATUSES.has(order.status))
  if (activeOrders.some(({ order }) => order.side === "BUY")) {
    throw new Error("GC STOP cannot complete while strategy-owned BUY orders remain active")
  }
  const activeSells = activeOrders.filter(({ order, ownership }) =>
    order.side === "SELL" && ownership.purpose === "GRID_SELL")
  for (const lot of inventoryLots) {
    const coverage = activeSells.filter(({ ownership }) =>
      ownership.inventoryLotId === lot.buyFillId)
    if (coverage.length !== 1) {
      throw new Error("GC STOP requires exactly one active originating-lot SELL for every remaining inventory lot")
    }
  }
  if (activeSells.length !== inventoryLots.length) {
    throw new Error("GC STOP found orphaned or duplicate originating-lot SELL coverage")
  }
  return Object.freeze({
    activeLotCount: inventoryLots.length,
    activeSellOrderCount: activeSells.length,
  })
}

function assertAggressiveMarketResumable({
  gridState,
  inventoryBasisLedger,
  ownedOrders,
} = {}) {
  const inventoryLots = getActiveInventoryLots({ inventoryBasisLedger })
  if (gridState?.mode === "RECOVERY" ||
      gridState?.activeLots.length > 0 ||
      gridState?.buyReservations.length > 0 ||
      inventoryLots.length > 0 ||
      ownedOrders.some(({ order }) =>
        ACTIVE_ORDER_STATUSES.has(order.status) ||
        UNRESOLVED_ORDER_STATUSES.has(order.status))) {
    throw new Error("GC cannot resume BUY admission while recovery, inventory, reservations or owned orders remain")
  }
}

function validateStopWorkflowDependencies({
  aggressivePairs,
  stoppedMarkets,
  getCurrentMarketMetadata,
  getOrders,
  getOwnership,
  getAggressiveGridState,
  getAggressiveInventoryBasisLedger,
  runTransition,
  cancelOwnedBuyOrdersForShutdown,
  reconcileOwnedOrders,
  evaluateLatest,
} = {}) {
  if (!aggressivePairs || typeof aggressivePairs !== "object" ||
      !(stoppedMarkets instanceof Set) ||
      typeof getCurrentMarketMetadata !== "function" ||
      typeof getOrders !== "function" ||
      typeof getOwnership !== "function" ||
      typeof getAggressiveGridState !== "function" ||
      typeof getAggressiveInventoryBasisLedger !== "function" ||
      typeof runTransition !== "function" ||
      typeof cancelOwnedBuyOrdersForShutdown !== "function" ||
      typeof reconcileOwnedOrders !== "function" ||
      typeof evaluateLatest !== "function") {
    throw new TypeError("GC STOP workflow requires complete strategy-scoped runtime dependencies")
  }
}

function getAggressiveStopMarket({ aggressivePairs, getCurrentMarketMetadata, symbol } = {}) {
  if (typeof symbol !== "string" || !Object.hasOwn(aggressivePairs, symbol)) {
    throw new TypeError("GC STOP requires a configured aggressive market symbol")
  }
  const metadata = getCurrentMarketMetadata({ symbol })
  if (!metadata?.market?.id) {
    throw new Error("GC STOP requires authoritative market metadata")
  }
  return metadata
}

function readAggressiveStopAudit({
  marketId,
  getOrders,
  getOwnership,
  getAggressiveGridState,
  getAggressiveInventoryBasisLedger,
} = {}) {
  const ownedOrders = getOwnedAggressiveOrders({
    orders: getOrders(),
    marketId,
    getOwnership,
  })
  return auditAggressiveSellCoverage({
    gridState: getAggressiveGridState({ marketId }),
    inventoryBasisLedger: getAggressiveInventoryBasisLedger({ marketId }),
    ownedOrders,
  })
}

export function createAggressiveStopWorkflow(dependencies = {}) {
  validateStopWorkflowDependencies(dependencies)
  const {
    aggressivePairs,
    stoppedMarkets,
    getCurrentMarketMetadata,
    getOrders,
    getOwnership,
    getAggressiveGridState,
    getAggressiveInventoryBasisLedger,
    runTransition,
    cancelOwnedBuyOrdersForShutdown,
    reconcileOwnedOrders,
    evaluateLatest,
  } = dependencies
  const readMarket = (symbol) => getAggressiveStopMarket({
    aggressivePairs,
    getCurrentMarketMetadata,
    symbol,
  })
  const isAggressiveMarketStopped = ({ marketId } = {}) =>
    stoppedMarkets.has(marketId)

  const stopAggressiveMarket = async ({
    symbol,
    shutdownRecoveryOnly = false,
    drainUserDataEvents = async () => {},
  } = {}) => {
    const metadata = readMarket(symbol)
    const marketId = metadata.market.id
    await runTransition({
      task: async () => {
        stoppedMarkets.add(marketId)
        return toResult({ data: { marketId, stopped: true } })
      },
    })
    const cancellation = await cancelOwnedBuyOrdersForShutdown({
      symbol,
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      reason: shutdownRecoveryOnly ? "PROCESS_SHUTDOWN" : "AGGRESSIVE_STOP",
    })
    if (!cancellation?.ok) {
      return cancellation
    }
    await drainUserDataEvents()
    const reconciliation = await reconcileOwnedOrders({
      symbol,
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      recoveryMode: true,
    })
    if (!reconciliation?.ok) {
      return reconciliation
    }
    await drainUserDataEvents()
    const evaluation = await evaluateLatest({
      symbol,
      shutdownRecoveryOnly,
    })
    if (!evaluation?.ok) {
      return evaluation
    }
    await drainUserDataEvents()
    const finalReconciliation = await reconcileOwnedOrders({
      symbol,
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      recoveryMode: true,
    })
    if (!finalReconciliation?.ok) {
      return finalReconciliation
    }
    const coverage = readAggressiveStopAudit({
      marketId,
      getOrders,
      getOwnership,
      getAggressiveGridState,
      getAggressiveInventoryBasisLedger,
    })
    return toResult({
      data: {
        symbol,
        marketId,
        stopped: true,
        canceledBuyOrders: cancellation.data,
        reconciledOrders: finalReconciliation.data,
        evaluation: evaluation.data,
        sellCoverage: coverage,
      },
    })
  }

  const resumeAggressiveMarket = async ({ symbol } = {}) => {
    const metadata = readMarket(symbol)
    const marketId = metadata.market.id
    const ownedOrders = getOwnedAggressiveOrders({
      orders: getOrders(),
      marketId,
      getOwnership,
    })
    try {
      assertAggressiveMarketResumable({
        gridState: getAggressiveGridState({ marketId }),
        inventoryBasisLedger: getAggressiveInventoryBasisLedger({ marketId }),
        ownedOrders,
      })
    } catch (error) {
      return toResult({ error })
    }
    return runTransition({
      task: async () => {
        stoppedMarkets.delete(marketId)
        return toResult({
          data: {
            symbol,
            marketId,
            stopped: false,
          },
        })
      },
    })
  }

  return Object.freeze({
    stopAggressiveMarket,
    resumeAggressiveMarket,
    isAggressiveMarketStopped,
  })
}
