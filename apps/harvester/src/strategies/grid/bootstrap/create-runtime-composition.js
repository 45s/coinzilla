import { createHash } from "node:crypto"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { createStrategyLogger } from "../../../application/logging/create-strategy-logger.js"
import { createGridSettings } from "../domain/settings.js"
import { createGridRuntime } from "../use-cases/runtime.js"

function isGridTerminalOrder(order) {
  return ["FILLED",
  "CANCELED",
  "CANCELLED",
  "REJECTED",
  "EXPIRED"].includes(order?.status)
}

function createGridSettingsId({ symbol, pair }) {
  const fingerprint = [
    symbol,
    pair.broker,
    pair.tradingEnvironment,
    pair.minRangePrice,
    pair.maxRangePrice,
    pair.levels,
    pair.amount,
    pair.makerFee,
    pair.takerFee,
    pair.precision,
    pair.quantityPrecision,
  ].join("|")
  const digest = createHash("sha256").update(fingerprint).digest("hex").slice(0,
  16)
  return `grid:${symbol}:${digest}`
}

function getGridOwnedOrders({ engine, symbol }) {
  return engine.getOrders()
    .filter((order) => order.market?.symbol === symbol)
    .filter((order) => engine.getOrderOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })?.strategyId === StrategyId.GRID)
    .filter((order) => !isGridTerminalOrder(order))
}

function isUnknownGridSubmissionOutcome(error) {
  return error?.outcomeUnknown === true ||
    /UNKNOWN|UNCONFIRMED/.test(error?.code ?? "")
}

function createUnknownGridSubmissionError(error) {
  const unknownError = new Error(error.message, { cause: error })
  unknownError.code = error.code
  unknownError.outcomeUnknown = true
  return unknownError
}

function resolveGridSubmissionResult(result) {
  if (result?.ok !== true) {
    const error = result?.errors?.[0] ?? new Error("Grid order submission was not acknowledged")
    if (isUnknownGridSubmissionOutcome(error)) {
      throw createUnknownGridSubmissionError(error)
    }
    return {
      rejected: true,
      error,
    }
  }
  if (result.data?.deferred === true) {
    return { deferred: true }
  }
  const submittedOrder = result.data?.submittedOrders?.[0]
  if (submittedOrder) {
    return submittedOrder
  }
  const error = new Error(result.data?.explanation ??
    "Grid order submission returned no acknowledged order")
  error.outcomeUnknown = true
  throw error
}

function createGridSubmissionPort({
  engine,
  settings,
}) {
  return async function submitGridOrder(order) {
    const marketMetadata = engine.getCurrentMarketMetadata({
      symbol: settings.symbol,
    })
    const result = await engine.submitStrategyDecision({
      decision: {
        actions: [{
          side: order.side,
          type: order.type,
          quantity: order.quantity,
          price: order.price,
          strategyId: StrategyId.GRID,
          positionId: settings.settingsId,
          purpose: order.side === "BUY" ? "GRID_BUY" : "GRID_SELL",
        }],
      },
      marketMetadata,
    })
    return resolveGridSubmissionResult(result)
  }
}

function createGridCancellationPort({ engine, symbol }) {
  return async function cancelGridOwnedOrders({
    unresolvedSubmission = false,
    fillReconciliationPending = [],
  } = {}) {
    const errors = []
    const orders = getGridOwnedOrders({
      engine,
      symbol,
    })
    for (const order of orders) {
      const result = await engine.cancelOwnedOrder({
        order,
        strategyId: StrategyId.GRID,
        reason: "GRID_SHUTDOWN",
      })
      if (result?.ok !== true) {
        errors.push(...(result?.errors ?? [new Error("Grid-owned order cancellation was not acknowledged")]))
      }
    }
    const reconciliation = await engine.reconcileOwnedOrders({
      symbol,
      strategyId: StrategyId.GRID,
      activeOnly: true,
    })
    if (reconciliation?.ok !== true) {
      errors.push(...(reconciliation?.errors ?? [new Error("Grid-owned order reconciliation was not acknowledged")]))
    }
    if (unresolvedSubmission) {
      errors.push(new Error("Grid shutdown cannot confirm an unresolved submission outcome"))
    }
    if (fillReconciliationPending.length > 0) {
      errors.push(new Error("Grid shutdown cannot complete with pending fill reconciliation"))
    }
    const remainingOrders = getGridOwnedOrders({
      engine,
      symbol,
    })
    const unresolvedOrders = remainingOrders.filter((order) =>
      !order.brokerOrderId || ["PENDING", "UNKNOWN", "CANCEL_PENDING", "CANCEL_UNKNOWN"].includes(order.status))
    return {
      ok: errors.length === 0,
      reconciled: errors.length === 0,
      remainingOrders,
      unresolvedOrders,
      errors,
    }
  }
}

function isGridTradingReady({ startup, resources, engine, symbol }) {
  if (startup.tradingEnabled !== true || resources.userDataState.ready !== true ||
      resources.userDataState.stopped === true ||
      resources.userDataState.shutdownRequested === true ||
      resources.userDataState.marketIntakeStopped === true) {
    return false
  }
  return !(engine.getPausedMarkets?.() ?? []).includes(symbol)
}

function createGridRuntimeForMarket({ startup, resources, engine, symbol, pair }) {
  const settings = createGridSettings({
    ...pair,
    quantityPrecision: pair.quantityPrecision,
    symbol,
    settingsId: createGridSettingsId({
      symbol,
      pair,
    }),
  })
  startup.gridSettingsIds.set(symbol, settings.settingsId)
  const logger = createStrategyLogger({
    logger: startup.logger,
    strategyId: StrategyId.GRID,
  })
  return createGridRuntime({
    settings,
    submitLimitOrder: createGridSubmissionPort({
      engine,
      settings,
    }),
    cancelOwnedOrders: createGridCancellationPort({
      engine,
      symbol,
    }),
    isTradingReady: () => isGridTradingReady({
      startup,
      resources,
      engine,
      symbol,
    }),
    now: startup.now,
    logger,
  })
}

function createGridRuntimes({ startup, resources, engine }) {
  const runtimes = startup.gridRuntimes ?? new Map()
  startup.gridSettingsIds = new Map()
  for (const [symbol, pair] of Object.entries(startup.gridPairs ?? {})) {
    runtimes.set(symbol, createGridRuntimeForMarket({
      startup,
      resources,
      engine,
      symbol,
      pair,
    }))
  }
  startup.gridRuntimes = runtimes
}

function restoreGridOwnedOrders({ startup, engine }) {
  for (const [symbol, runtime] of startup.gridRuntimes ?? []) {
    const settingsId = startup.gridSettingsIds.get(symbol)
    const ownedOrders = engine.getOrders().filter((order) => {
      if (order.market?.symbol !== symbol) {
        return false
      }
      return engine.getOrderOwnership({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      })?.strategyId === StrategyId.GRID
    })
    for (const order of ownedOrders) {
      const ownership = engine.getOrderOwnership({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      })
      if (ownership?.positionId !== settingsId) {
        throw new Error(`Grid settings changed while owned orders remain for ${symbol}; reconcile the previous grid before enabling this configuration`)
      }
    }
    runtime.restoreOwnedOrders(ownedOrders.filter((order) =>
      !["CANCELED",
      "CANCELLED",
      "REJECTED",
      "EXPIRED"].includes(order.status)))
  }
}

function getUnprocessedFilledGridOrders({
  engine,
  symbol,
  runtime,
}) {
  const restoredOrders = [...runtime.getSnapshot().levels.values()]
    .flatMap((level) => level.orders)
  return engine.getOrders().filter((order) => {
    if (order.market?.symbol !== symbol || order.status !== "FILLED") {
      return false
    }
    const ownership = engine.getOrderOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    if (ownership?.strategyId !== StrategyId.GRID) {
      return false
    }
    return restoredOrders.some((restored) =>
      restored.id === order.brokerOrderId ||
      (order.clientOrderId && restored.clientOrderId === order.clientOrderId))
  })
}

async function reconcileRestoredGridOrders({
  startup,
  engine,
}) {
  for (const symbol of startup.gridRuntimes?.keys() ?? []) {
    const runtime = startup.gridRuntimes.get(symbol)
    runtime.setRestoring(true)
    try {
      const result = await engine.reconcileOwnedOrders({
        symbol,
        strategyId: StrategyId.GRID,
        activeOnly: false,
      })
      if (result?.ok !== true) {
        throw result?.errors?.[0] ?? new Error(`Grid owned-order restoration failed for ${symbol}`)
      }
      const snapshot = runtime.getSnapshot()
      const unresolvedOrders = getGridOwnedOrders({
        engine,
        symbol,
      }).filter((order) =>
        !order.brokerOrderId || ["PENDING", "UNKNOWN", "CANCEL_PENDING", "CANCEL_UNKNOWN"].includes(order.status))
      const unprocessedFilledOrders = getUnprocessedFilledGridOrders({
        engine,
        symbol,
        runtime,
      })
      if (unresolvedOrders.length > 0 || unprocessedFilledOrders.length > 0 ||
          snapshot.fillReconciliationPendingCount > 0) {
        throw new Error(`Grid startup reconciliation is incomplete for ${symbol}`)
      }
      runtime.confirmSubmissionReconciled()
    } finally {
      runtime.setRestoring(false)
    }
  }
}


export function createGridRuntimeComposition({ startup, resources, engine } = {}) {
  createGridRuntimes({
    startup,
    resources,
    engine,
  })
  return Object.freeze({
    restoreOwnedOrders: () => restoreGridOwnedOrders({
      startup,
      engine,
    }),
    reconcileRestoredOrders: () => reconcileRestoredGridOrders({
      startup,
      engine,
    }),
  })
}
