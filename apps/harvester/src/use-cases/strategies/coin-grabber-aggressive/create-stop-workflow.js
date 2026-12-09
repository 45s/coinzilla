import { compareDecimal, toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../domain/strategies/strategy-ids.js"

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

function getActiveInventoryLots({
  inventoryBasisLedger,
  marketId,
} = {}) {
  if (!inventoryBasisLedger) {
    return []
  }
  if (!inventoryBasisLedger.marketId ||
      inventoryBasisLedger.marketId !== marketId) {
    throw new Error("GC inventory basis ledger market identity does not match the STOP market")
  }
  for (const lot of inventoryBasisLedger.lots) {
    if (lot.marketId !== inventoryBasisLedger.marketId) {
      throw new Error("GC inventory basis lot has an invalid market identity")
    }
    if (compareDecimal({
      left: lot.remainingBaseQuantity,
      right: "0",
    }) < 0) {
      throw new Error("GC inventory basis lot has a negative remaining quantity")
    }
  }
  return inventoryBasisLedger.lots.filter((lot) =>
    compareDecimal({
      left: lot.remainingBaseQuantity,
      right: "0",
    }) > 0)
}

function validateAggressiveGridStateForStop({ gridState, inventoryLots } = {}) {
  if (!gridState && inventoryLots.length > 0) {
    throw new Error("GC STOP cannot prove inventory coverage without reconciled grid state")
  }
  if (!gridState) {
    return
  }
  if (gridState.mode !== "GRID" && inventoryLots.length > 0) {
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

function assertAggressiveSellCoverageSnapshot({ lot, order, coverage } = {}) {
  if (coverage.lotRemainingBaseQuantity !== lot.remainingBaseQuantity ||
      coverage.orderRemainingQuantity !== order.remainingQuantity?.amount ||
      coverage.orderLimitPrice !== order.limitPrice?.amount ||
      coverage.requiredQuantity !== coverage.orderRemainingQuantity ||
      compareDecimal({
        left: coverage.orderLimitPrice,
        right: coverage.requiredPrice,
      }) < 0) {
    throw new Error("GC STOP invalidates SELL coverage when the lot or canonical order changes after evaluation")
  }
}

function assertAggressiveSellPlanMatchesOrder({ order, plan } = {}) {
  if (!plan ||
      order.remainingQuantity?.amount !== plan.quantity ||
      order.limitPrice?.amount !== plan.price) {
    throw new Error("GC STOP requires canonical SELL orders to match the latest production lot plan")
  }
}

function createAggressiveSellEvidenceByLot({ sellCoverage, sellPlans } = {}) {
  const coverageByLotId = new Map(sellCoverage.map((item) => [item.buyFillId, item]))
  const plansByLotId = new Map(sellPlans.map((item) => [item.buyFillId, item]))
  const hasOverlappingLotEvidence = [...coverageByLotId.keys()].some((lotId) =>
    plansByLotId.has(lotId))
  if (coverageByLotId.size !== sellCoverage.length ||
      plansByLotId.size !== sellPlans.length ||
      hasOverlappingLotEvidence) {
    throw new Error("GC STOP rejects duplicate per-lot SELL coverage evidence")
  }
  return {
    coverageByLotId,
    plansByLotId,
  }
}

function validateAggressiveSellEvaluationCoverage({
  evaluation,
  inventoryLots,
  activeSells,
} = {}) {
  const decision = evaluation?.decision
  const evaluationBlockers = decision?.blockers
  if (!Array.isArray(evaluationBlockers)) {
    throw new Error("GC STOP requires the latest production evaluation's explicit safety blockers")
  }
  const ignoredBlockers = new Set([
    "AGGRESSIVE_BUY_EXECUTION_NOT_IMPLEMENTED",
    "AGGRESSIVE_SELL_EXECUTION_NOT_IMPLEMENTED",
    "AGGRESSIVE_SHUTDOWN_BUY_ADMISSION_CLOSED",
    "AGGRESSIVE_OPERATOR_BUY_ADMISSION_CLOSED",
    "AGGRESSIVE_STOP_BUY_ADMISSION_CLOSED",
    ...(inventoryLots.length === 0 ? ["AGGRESSIVE_RECOVERY_INVENTORY_EMPTY"] : []),
  ])
  if (evaluationBlockers.some((blocker) => !ignoredBlockers.has(blocker))) {
    throw new Error(
      `GC STOP cannot prove per-lot SELL coverage while production evaluation reports: ${evaluationBlockers.join(", ")}`,
    )
  }
  const sellCoverage = decision.sellCoverage ?? []
  const sellPlans = decision.sellPlans ?? []
  if (!Array.isArray(sellCoverage) || !Array.isArray(sellPlans)) {
    throw new Error("GC STOP requires explicit per-lot SELL coverage and plan evidence")
  }
  const { coverageByLotId, plansByLotId } = createAggressiveSellEvidenceByLot({
    sellCoverage,
    sellPlans,
  })
  if (coverageByLotId.size + plansByLotId.size !== inventoryLots.length) {
    throw new Error("GC STOP requires exactly one evaluation coverage or plan record per remaining inventory lot")
  }
  for (const lot of inventoryLots) {
    const activeSell = activeSells.find(({ ownership }) =>
      ownership.inventoryLotId === lot.buyFillId)
    if (!activeSell) {
      throw new Error("GC STOP requires an active SELL for every remaining inventory lot")
    }
    const coverage = coverageByLotId.get(lot.buyFillId)
    if (coverage) {
      assertAggressiveSellCoverageSnapshot({
        lot,
        order: activeSell.order,
        coverage,
      })
      continue
    }
    assertAggressiveSellPlanMatchesOrder({
      order: activeSell.order,
      plan: plansByLotId.get(lot.buyFillId),
    })
  }
}

function auditAggressiveSellCoverage({
  marketId,
  gridState,
  inventoryBasisLedger,
  ownedOrders,
  evaluation,
} = {}) {
  const inventoryLots = getActiveInventoryLots({
    inventoryBasisLedger,
    marketId,
  })
  validateAggressiveGridStateForStop({
    gridState,
    inventoryLots,
  })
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
  validateAggressiveSellEvaluationCoverage({
    evaluation,
    inventoryLots,
    activeSells,
  })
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
    safeToShutdown: inventoryLots.length === 0 && activeSells.length === 0,
  })
}

function assertAggressiveMarketResumable({
  marketId,
  gridState,
  inventoryBasisLedger,
  ownedOrders,
} = {}) {
  const inventoryLots = getActiveInventoryLots({
    inventoryBasisLedger,
    marketId,
  })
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
  evaluation,
} = {}) {
  const ownedOrders = getOwnedAggressiveOrders({
    orders: getOrders(),
    marketId,
    getOwnership,
  })
  return auditAggressiveSellCoverage({
    marketId,
    gridState: getAggressiveGridState({ marketId }),
    inventoryBasisLedger: getAggressiveInventoryBasisLedger({ marketId }),
    ownedOrders,
    evaluation,
  })
}

async function drainAggressiveStopEvents({ drainUserDataEvents } = {}) {
  const result = await drainUserDataEvents()
  return result?.ok === false ? result : undefined
}

async function runAggressiveStopOrderReconciliation({
  dependencies,
  symbol,
  shutdownRecoveryOnly,
  drainUserDataEvents,
} = {}) {
  const cancellation = await dependencies.cancelOwnedBuyOrdersForShutdown({
    symbol,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    reason: shutdownRecoveryOnly ? "PROCESS_SHUTDOWN" : "AGGRESSIVE_STOP",
    pauseOnFailure: false,
  })
  if (!cancellation?.ok) {
    return cancellation
  }
  const firstDrain = await drainAggressiveStopEvents({ drainUserDataEvents })
  if (firstDrain) {
    return firstDrain
  }
  const reconciliation = await dependencies.reconcileOwnedOrders({
    symbol,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    recoveryMode: true,
  })
  if (!reconciliation?.ok) {
    return reconciliation
  }
  const evaluationDrain = await drainAggressiveStopEvents({ drainUserDataEvents })
  if (evaluationDrain) {
    return evaluationDrain
  }
  const evaluation = await dependencies.evaluateLatest({
    symbol,
    shutdownRecoveryOnly,
  })
  if (!evaluation?.ok) {
    return evaluation
  }
  const finalDrain = await drainAggressiveStopEvents({ drainUserDataEvents })
  if (finalDrain) {
    return finalDrain
  }
  const finalReconciliation = await dependencies.reconcileOwnedOrders({
    symbol,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    recoveryMode: true,
  })
  if (!finalReconciliation?.ok) {
    return finalReconciliation
  }
  return toResult({
    data: {
      cancellation: cancellation.data,
      evaluation: evaluation.data,
      reconciliation: finalReconciliation.data,
    },
  })
}

async function reconcileAggressiveStopCoverage({ dependencies, marketId, evaluation } = {}) {
  return dependencies.runTransition({
    task: async () => {
      try {
        return toResult({
          data: readAggressiveStopAudit({
            marketId,
            getOrders: dependencies.getOrders,
            getOwnership: dependencies.getOwnership,
            getAggressiveGridState: dependencies.getAggressiveGridState,
            getAggressiveInventoryBasisLedger: dependencies.getAggressiveInventoryBasisLedger,
            evaluation,
          }),
        })
      } catch (error) {
        return toResult({ error })
      }
    },
  })
}

async function stopAggressiveMarket({
  dependencies,
  symbol,
  shutdownRecoveryOnly = false,
  drainUserDataEvents = async () => {},
} = {}) {
  const metadata = getAggressiveStopMarket({
    aggressivePairs: dependencies.aggressivePairs,
    getCurrentMarketMetadata: dependencies.getCurrentMarketMetadata,
    symbol,
  })
  const marketId = metadata.market.id
  const latch = await dependencies.runTransition({
    task: async () => {
      dependencies.stoppedMarkets.add(marketId)
      return toResult({
        data: {
          marketId,
          stopped: true,
        },
      })
    },
  })
  if (!latch?.ok) {
    return latch
  }
  const operations = await runAggressiveStopOrderReconciliation({
    dependencies,
    symbol,
    shutdownRecoveryOnly,
    drainUserDataEvents,
  })
  if (!operations?.ok) {
    return operations
  }
  const coverage = await reconcileAggressiveStopCoverage({
    dependencies,
    marketId,
    evaluation: operations.data.evaluation,
  })
  if (!coverage?.ok) {
    return coverage
  }
  return toResult({
    data: {
      symbol,
      marketId,
      stopped: true,
      safeToShutdown: coverage.data.safeToShutdown,
      canceledBuyOrders: operations.data.cancellation,
      reconciledOrders: operations.data.reconciliation,
      evaluation: operations.data.evaluation,
      sellCoverage: coverage.data,
    },
  })
}

async function resumeAggressiveMarket({ dependencies, symbol } = {}) {
  const metadata = getAggressiveStopMarket({
    aggressivePairs: dependencies.aggressivePairs,
    getCurrentMarketMetadata: dependencies.getCurrentMarketMetadata,
    symbol,
  })
  const marketId = metadata.market.id
  return dependencies.runTransition({
    task: async () => {
      try {
        const ownedOrders = getOwnedAggressiveOrders({
          orders: dependencies.getOrders(),
          marketId,
          getOwnership: dependencies.getOwnership,
        })
        assertAggressiveMarketResumable({
          marketId,
          gridState: dependencies.getAggressiveGridState({ marketId }),
          inventoryBasisLedger: dependencies.getAggressiveInventoryBasisLedger({ marketId }),
          ownedOrders,
        })
        dependencies.stoppedMarkets.delete(marketId)
        return toResult({
          data: {
            symbol,
            marketId,
            stopped: false,
          },
        })
      } catch (error) {
        return toResult({ error })
      }
    },
  })
}

export function createAggressiveStopWorkflow(dependencies = {}) {
  validateStopWorkflowDependencies(dependencies)
  return Object.freeze({
    stopAggressiveMarket: async (options = {}) => {
      try {
        return await stopAggressiveMarket({
          dependencies,
          ...options,
        })
      } catch (error) {
        return toResult({ error })
      }
    },
    resumeAggressiveMarket: async (options = {}) => {
      try {
        return await resumeAggressiveMarket({
          dependencies,
          ...options,
        })
      } catch (error) {
        return toResult({ error })
      }
    },
    isAggressiveMarketStopped: ({ marketId } = {}) =>
      dependencies.stoppedMarkets.has(marketId),
  })
}

