import { createHash } from "node:crypto"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { createStrategyLogger } from "../../../application/logging/create-strategy-logger.js"
import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
} from "../domain/runtime-error.js"
import { createGridSettings } from "../domain/settings.js"
import { resolveGridMarketPrecision } from "../domain/market-readiness.js"
import {
  createGridSettingsError,
  GRID_SETTINGS_ERROR_CODES,
} from "../domain/settings-error.js"
import { createGridRuntime } from "../use-cases/runtime.js"

function isGridTerminalOrder(order) {
  return [
    "FILLED",
    "CANCELED",
    "CANCELLED",
    "REJECTED",
    "EXPIRED",
  ].includes(order?.status)
}

function createGridSettingsId({ symbol, pair, tradingMode }) {
  const fingerprint = [
    symbol,
    pair.broker,
    pair.tradingEnvironment,
    tradingMode,
    pair.minRangePrice,
    pair.maxRangePrice,
    pair.levels,
    pair.investmentLimit,
    pair.pricePrecision,
    pair.quantityPrecision,
    pair.fees?.makerRate,
    pair.fees?.takerRate,
  ].join("|")
  const digest = createHash("sha256")
    .update(fingerprint)
    .digest("hex")
    .slice(0, 16)
  return `grid:${symbol}:${digest}`
}

function getAllGridOwnedOrders({ engine, symbol }) {
  return engine.getOrders()
    .filter((order) => order.market?.symbol === symbol)
    .filter((order) => engine.getOrderOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })?.strategyId === StrategyId.GRID)
}

function getGridOwnedOrders({
    engine,
    symbol,
  }) {
  return getAllGridOwnedOrders({
    engine,
    symbol,
  }).filter((order) => !isGridTerminalOrder(order))
}

function isUnknownGridSubmissionOutcome(error) {
  return error?.outcomeUnknown === true ||
    /UNKNOWN|UNCONFIRMED/.test(error?.code ?? "")
}

function createUnknownGridSubmissionError(error) {
  const unknownError = new Error(error.message, { cause: error })
  unknownError.code = error.code
  unknownError.outcomeUnknown = true
  unknownError.clientOrderId = error.clientOrderId
  unknownError.brokerOrderId = error.brokerOrderId
  unknownError.order = error.order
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

async function reconcileGridOrders({ engine, symbol }) {
  try {
    return await engine.reconcileOwnedOrders({
      symbol,
      strategyId: StrategyId.GRID,
      activeOnly: false,
    })
  } catch (error) {
    return {
      ok: false,
      errors: [error],
    }
  }
}

async function cancelActiveGridOrders({ engine, symbol }) {
  const failedCancellations = []
  for (const order of getGridOwnedOrders({
    engine,
    symbol,
  })) {
    if (!order.brokerOrderId) {
      continue
    }
    try {
      const result = await engine.cancelOwnedOrder({
        order,
        strategyId: StrategyId.GRID,
        reason: "GRID_SHUTDOWN",
      })
      if (result?.ok !== true) {
        failedCancellations.push({
          order,
          error: result?.errors?.[0],
        })
      }
    } catch (error) {
      failedCancellations.push({
        order,
        error,
      })
    }
  }
  return failedCancellations
}

function findReconciledGridSubmission({ engine, symbol, unresolvedSubmissionOrder }) {
  const { clientOrderId, brokerOrderId } = unresolvedSubmissionOrder ?? {}
  const hasClientOrderId = clientOrderId !== undefined && clientOrderId !== null
  const hasBrokerOrderId = brokerOrderId !== undefined && brokerOrderId !== null
  if (!hasClientOrderId && !hasBrokerOrderId) {
    return undefined
  }
  return getAllGridOwnedOrders({
    engine,
    symbol,
  }).find((order) => (
    (!hasClientOrderId || order.clientOrderId === clientOrderId) &&
    (!hasBrokerOrderId || order.brokerOrderId === brokerOrderId)
  ))
}

function getGridCancellationErrors({ failedCancellations, remainingOrders, reconciliation }) {
  const remainingOrderIds = new Set(remainingOrders.map((order) =>
    order.brokerOrderId ?? order.clientOrderId))
  const errors = failedCancellations
    .filter(({ order }) => remainingOrderIds.has(order.brokerOrderId ?? order.clientOrderId))
    .map(({ error }) => error ?? new Error("Grid-owned order cancellation was not acknowledged"))
  if (reconciliation?.ok !== true) {
    errors.push(...(reconciliation?.errors ?? [
      new Error("Grid-owned order and fill reconciliation was not acknowledged"),
    ]))
  }
  if (remainingOrders.length > 0) {
    errors.push(new Error("Grid shutdown left owned orders active"))
  }
  return errors
}

function isGridSubmissionReconciled({
  engine,
  symbol,
  getRuntime,
  unresolvedSubmissionOrder,
  unresolvedSubmission,
  reconciliation,
  unresolvedOrders,
}) {
  if (!unresolvedSubmission) {
    return false
  }
  const reconciledSubmission = findReconciledGridSubmission({
    engine,
    symbol,
    unresolvedSubmissionOrder,
  })
  const confirmed = reconciliation?.ok === true &&
    reconciledSubmission?.brokerOrderId &&
    isGridTerminalOrder(reconciledSubmission) &&
    unresolvedOrders.length === 0
  if (confirmed) {
    getRuntime()?.confirmSubmissionReconciled()
    return false
  }
  return true
}

function getRemainingGridFillReconciliation({
  getRuntime,
  fillReconciliationPending,
  pendingFilledOrders,
}) {
  const runtimeSnapshot = getRuntime()?.getSnapshot()
  return [...new Set([
    ...(runtimeSnapshot?.pendingFillReconciliation ?? fillReconciliationPending),
    ...(runtimeSnapshot?.pendingFilledOrderIds ?? pendingFilledOrders),
  ])]
}

function buildGridCancellationResult({
  engine,
  symbol,
  getRuntime,
  failedCancellations,
  reconciliation,
  unresolvedSubmission,
  unresolvedSubmissionOrder,
  fillReconciliationPending,
  pendingFilledOrders,
}) {
  const remainingOrders = getGridOwnedOrders({
    engine,
    symbol,
  })
  const unresolvedOrders = remainingOrders.filter((order) =>
    !order.brokerOrderId ||
    ["PENDING", "UNKNOWN", "CANCEL_PENDING", "CANCEL_UNKNOWN"].includes(order.status))
  const errors = getGridCancellationErrors({
    failedCancellations,
    remainingOrders,
    reconciliation,
  })
  const unresolvedSubmissionRemaining = isGridSubmissionReconciled({
    engine,
    symbol,
    getRuntime,
    unresolvedSubmissionOrder,
    unresolvedSubmission,
    reconciliation,
    unresolvedOrders,
  })
  if (unresolvedSubmissionRemaining) {
    errors.push(new Error("Grid shutdown cannot prove the unresolved submission reached a terminal broker state"))
  }
  const remainingFillReconciliation = getRemainingGridFillReconciliation({
    getRuntime,
    fillReconciliationPending,
    pendingFilledOrders,
  })
  if (remainingFillReconciliation.length > 0) {
    errors.push(new Error("Grid shutdown cannot complete with unresolved canonical fill evidence"))
  }
  const confirmed = errors.length === 0 && !unresolvedSubmissionRemaining
  return {
    ok: confirmed,
    reconciled: confirmed,
    remainingOrders,
    unresolvedOrders,
    remainingFillReconciliation,
    unresolvedSubmission: unresolvedSubmissionRemaining,
    errors,
  }
}

function createGridCancellationPort({ engine, symbol, getRuntime }) {
  return async function cancelGridOwnedOrders(options = {}) {
    const {
      unresolvedSubmission = false,
      unresolvedSubmissionOrder,
      fillReconciliationPending = [],
      pendingFilledOrders = [],
    } = options
    const initialReconciliation = await reconcileGridOrders({
      engine,
      symbol,
    })
    if (initialReconciliation?.ok !== true) {
      return buildGridCancellationResult({
        engine,
        symbol,
        getRuntime,
        failedCancellations: [],
        reconciliation: initialReconciliation,
        unresolvedSubmission,
        unresolvedSubmissionOrder,
        fillReconciliationPending,
        pendingFilledOrders,
      })
    }
    const failedCancellations = await cancelActiveGridOrders({
      engine,
      symbol,
    })
    const reconciliation = await reconcileGridOrders({
      engine,
      symbol,
    })
    return buildGridCancellationResult({
      engine,
      symbol,
      getRuntime,
      failedCancellations,
      reconciliation,
      unresolvedSubmission,
      unresolvedSubmissionOrder,
      fillReconciliationPending,
      pendingFilledOrders,
    })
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
  if (!pair.fees || typeof pair.fees !== "object" || Array.isArray(pair.fees)) {
    throw createGridSettingsError({
      code: GRID_SETTINGS_ERROR_CODES.INVALID_FEES,
      message: `Grid pair ${symbol} requires explicit makerRate and takerRate fee configuration`,
      context: {
        symbol,
        field: "fees",
      },
    })
  }
  const marketMetadata = engine.getCurrentMarketMetadata({
    symbol,
  })
  const marketPrecision = resolveGridMarketPrecision({
    symbol,
    marketMetadata,
  })
  const effectivePair = {
    ...pair,
    ...marketPrecision,
  }
  const settings = createGridSettings({
    ...effectivePair,
    symbol,
    settingsId: createGridSettingsId({
      symbol,
      pair: effectivePair,
      tradingMode: startup.tradingMode,
    }),
  })
  startup.gridSettingsIds.set(symbol, settings.settingsId)
  const logger = createStrategyLogger({
    logger: startup.logger,
    strategyId: StrategyId.GRID,
  })
  const runtime = createGridRuntime({
    settings,
    submitLimitOrder: createGridSubmissionPort({
      engine,
      settings,
    }),
    cancelOwnedOrders: createGridCancellationPort({
      engine,
      symbol,
      getRuntime: () => startup.gridRuntimes?.get(symbol),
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
  return runtime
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
        throw createGridRuntimeError({
          code: GRID_RUNTIME_ERROR_CODES.SETTINGS_CHANGED_WITH_OWNED_ORDERS,
          message: `Grid settings changed while owned orders remain for ${symbol}; reconcile the previous grid before enabling this configuration`,
          context: { symbol },
        })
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
        throw createGridRuntimeError({
          code: GRID_RUNTIME_ERROR_CODES.STARTUP_RECONCILIATION_INCOMPLETE,
          message: `Grid startup reconciliation is incomplete for ${symbol}`,
          context: { symbol },
        })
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
