import { createHash } from "node:crypto"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { createStrategyLogger } from "../../../application/logging/create-strategy-logger.js"
import { createGridOrderTraceLogger } from "../application/logging/create-order-trace-logger.js"
import { traceGridOrder } from "../use-cases/trace-order.js"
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
import { resolveGridSubmissionResult } from "../use-cases/resolve-submission-result.js"

function isGridTerminalOrder(order) {
  return [
    "FILLED",
    "CANCELED",
    "CANCELLED",
    "REJECTED",
    "EXPIRED",
  ].includes(order?.status)
}

function createGridSettingsId({ symbol,
  pair,
  tradingMode }) {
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

function getAllGridOwnedOrders({ engine,
  symbol }) {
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

import { createGridCancellationPort, createGridSubmissionPort } from "./grid-runtime-ports.js"

function isGridTradingReady({ startup,
  resources,
  engine,
  symbol }) {
  const userDataState = resources.userDataState
  const marketPaused = (engine.getPausedMarkets?.() ?? []).includes(symbol)
  const ready = startup.tradingEnabled === true &&
    userDataState.ready === true &&
    userDataState.stopped !== true &&
    userDataState.shutdownRequested !== true &&
    userDataState.marketIntakeStopped !== true &&
    !marketPaused
  const reasonCode = ready ? "GRID_TRADING_READY" :
    startup.tradingEnabled !== true ? "GRID_TRADING_DISABLED" :
      userDataState.ready !== true ? "GRID_USER_DATA_NOT_READY" :
        userDataState.stopped === true ? "GRID_USER_DATA_STOPPED" :
          userDataState.shutdownRequested === true ? "GRID_SHUTDOWN_REQUESTED" :
            userDataState.marketIntakeStopped === true ? "GRID_MARKET_INTAKE_STOPPED" :
              "GRID_MARKET_PAUSED"
  traceGridOrder({
    logger: startup.gridOrderTraceLogger,
    stage: "readiness.evaluation",
    details: {
      symbol,
      tradingEnabled: startup.tradingEnabled === true,
      userDataReady: userDataState.ready === true,
      userDataStopped: userDataState.stopped === true,
      shutdownRequested: userDataState.shutdownRequested === true,
      marketIntakeStopped: userDataState.marketIntakeStopped === true,
      marketPaused,
      ready,
      outcome: ready ? "READY" : "WAIT",
      reasonCode,
      reason: ready
        ? "REASON: All Grid process, account user-data and market pause readiness predicates are satisfied."
        : `REASON: Grid readiness is closed because ${reasonCode}; no order submission is authorized.`,
    },
  })
  return ready
}

function createGridRuntimeForMarket({ startup,
  resources,
  engine,
  symbol,
  pair,
  logger }) {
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
  const runtime = createGridRuntime({
    settings,
    submitLimitOrder: createGridSubmissionPort({
      engine,
      settings,
      logger,
      now: startup.now,
    }),
    cancelOwnedOrders: createGridCancellationPort({
      engine,
      symbol,
      logger,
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

function createGridRuntimes({ startup,
  resources,
  engine }) {
  const runtimes = startup.gridRuntimes ?? new Map()
  startup.gridSettingsIds = new Map()
  const enabled = startup.env?.DEBUG_GRID_ORDER === "enabled"
  const logger = createGridOrderTraceLogger({
    logger: createStrategyLogger({
      logger: startup.logger,
      strategyId: StrategyId.GRID,
    }),
    enabled,
    now: startup.now,
  })
  startup.gridOrderTraceLogger = logger
  if (enabled) {
    logger.debug({
      message: "GRID_ORDER_TRACE diagnostics.configuration",
      outcome: "ENABLED",
    })
  }
  for (const [symbol, pair] of Object.entries(startup.gridPairs ?? {})) {
    runtimes.set(symbol, createGridRuntimeForMarket({
      startup,
      resources,
      engine,
      symbol,
      pair,
      logger,
    }))
  }
  startup.gridRuntimes = runtimes
}

function restoreGridOwnedOrders({ startup,
  engine }) {
  for (const [symbol, runtime] of startup.gridRuntimes ?? []) {
    const settingsId = startup.gridSettingsIds.get(symbol)
    traceGridOrder({
      logger: startup.gridOrderTraceLogger,
      stage: "restore.input",
      details: { symbol,
        settingsId,
        outcome: "STARTED" },
    })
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
      const settingsMatch = ownership?.positionId === settingsId
      traceGridOrder({
        logger: startup.gridOrderTraceLogger,
        stage: "restore.ownership_check",
        details: {
          symbol,
          settingsId,
          orderId: order.brokerOrderId ?? order.orderId ?? order.id,
          clientOrderId: order.clientOrderId,
          brokerOrderId: order.brokerOrderId,
          status: order.status,
          outcome: settingsMatch ? "OWNERSHIP_CONFIRMED" : "BLOCKED",
          reasonCode: settingsMatch
            ? "GRID_RESTORED_ORDER_SETTINGS_MATCH"
            : GRID_RUNTIME_ERROR_CODES.SETTINGS_CHANGED_WITH_OWNED_ORDERS,
          reason: settingsMatch
            ? "REASON: The restored Grid order is owned by the exact current settings fingerprint."
            : "REASON: The restored Grid order belongs to a different settings fingerprint; the previous Grid must be reconciled before enabling this configuration.",
        },
      })
      if (!settingsMatch) {
        throw createGridRuntimeError({
          code: GRID_RUNTIME_ERROR_CODES.SETTINGS_CHANGED_WITH_OWNED_ORDERS,
          message: `Grid settings changed while owned orders remain for ${symbol}; reconcile the previous grid before enabling this configuration`,
          context: { symbol },
        })
      }
    }
    const restorableOrders = ownedOrders.filter((order) =>
      !["CANCELED", "CANCELLED", "REJECTED", "EXPIRED"].includes(order.status))
    try {
      runtime.restoreOwnedOrders(restorableOrders)
    } catch (error) {
      traceGridOrder({
        logger: startup.gridOrderTraceLogger,
        stage: "restore.failure",
        details: {
          symbol,
          settingsId,
          outcome: "FAILED",
          errorCode: error?.code,
          errorName: error?.name,
          errorMessage: error?.message,
          error,
        },
      })
      throw error
    }
    traceGridOrder({
      logger: startup.gridOrderTraceLogger,
      stage: "restore.output",
      details: {
        symbol,
        settingsId,
        outcome: "RESTORED",
        submittedOrderCount: restorableOrders.length,
        activeOrderCount: restorableOrders.length,
      },
    })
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
      traceGridOrder({
        logger: startup.gridOrderTraceLogger,
        stage: "restore_reconciliation.input",
        details: { symbol,
          outcome: "STARTED" },
      })
      const result = await engine.reconcileOwnedOrders({
        symbol,
        strategyId: StrategyId.GRID,
        activeOnly: false,
      })
      traceGridOrder({
        logger: startup.gridOrderTraceLogger,
        stage: "restore_reconciliation.engine_result",
        details: {
          symbol,
          brokerResultOk: result?.ok === true,
          error: result?.errors?.[0],
        },
      })
      if (result?.ok !== true) {
        throw result?.errors?.[0] ?? createGridRuntimeError({
          code: GRID_RUNTIME_ERROR_CODES.RECONCILIATION_NOT_ACKNOWLEDGED,
          message: `Grid owned-order restoration was not acknowledged for ${symbol}`,
          context: { symbol },
        })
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
      traceGridOrder({
        logger: startup.gridOrderTraceLogger,
        stage: "restore_reconciliation.evidence",
        details: {
          symbol,
          activeOrderCount: getGridOwnedOrders({ engine,
            symbol }).length,
          unresolvedOrderCount: unresolvedOrders.length,
          pendingFilledOrderCount: unprocessedFilledOrders.length,
          pendingFillReconciliationCount: snapshot.fillReconciliationPendingCount,
          outcome: unresolvedOrders.length > 0 || unprocessedFilledOrders.length > 0 ||
            snapshot.fillReconciliationPendingCount > 0 ? "INCOMPLETE" : "COMPLETE",
          reasonCode: "GRID_STARTUP_RECONCILIATION_EVIDENCE",
          reason: "Canonical broker order identity, terminal status, unprocessed FILLED orders and pending commission/fill evidence are checked before Grid can start.",
        },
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
      traceGridOrder({
        logger: startup.gridOrderTraceLogger,
        stage: "restore_reconciliation.output",
        details: {
          symbol,
          outcome: "RECONCILED",
          activeOrderCount: getGridOwnedOrders({ engine,
            symbol }).length,
          pendingFillReconciliationCount: snapshot.fillReconciliationPendingCount,
        },
      })
    } catch (error) {
      traceGridOrder({
        logger: startup.gridOrderTraceLogger,
        stage: "restore_reconciliation.failure",
        details: {
          symbol,
          outcome: "FAILED",
          errorCode: error?.code,
          errorName: error?.name,
          errorMessage: error?.message,
          error,
        },
      })
      throw error
    } finally {
      runtime.setRestoring(false)
    }
  }
}


export function createGridRuntimeComposition({ startup,
  resources,
  engine } = {}) {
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
