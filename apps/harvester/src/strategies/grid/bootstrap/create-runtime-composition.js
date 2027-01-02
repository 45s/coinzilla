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

function createGridSubmissionPort({
  engine,
  settings,
  logger,
  now = Date.now,
}) {
  return async function submitGridOrder(order) {
    const startedAt = now()
    traceGridOrder({
      logger,
      stage: "broker_submission.input",
      details: {
        symbol: settings.symbol,
        settingsId: settings.settingsId,
        side: order.side,
        type: order.type,
        timeInForce: order.timeInForce,
        price: order.price,
        quantity: order.quantity,
        startedAt,
      },
    })
    try {
      const marketMetadata = engine.getCurrentMarketMetadata({
        symbol: settings.symbol,
      })
      traceGridOrder({
        logger,
        stage: "broker_submission.market_metadata",
        details: {
          symbol: settings.symbol,
          marketMetadataAvailable: marketMetadata !== undefined && marketMetadata !== null,
          supportedOrderTypeCount: marketMetadata?.supportedOrderTypes?.length ?? 0,
        },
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
      traceGridOrder({
        logger,
        stage: "broker_submission.engine_result",
        details: {
          symbol: settings.symbol,
          side: order.side,
          price: order.price,
          quantity: order.quantity,
          brokerResultOk: result?.ok === true,
          deferred: result?.data?.deferred === true,
          rejected: result?.data?.rejected === true,
          reasonCode: result?.data?.reasonCode ?? result?.data?.reason,
          reason: result?.data?.explanation ?? result?.data?.reason,
          submittedOrderCount: result?.data?.submittedOrders?.length ?? 0,
          error: result?.errors?.[0],
          durationMs: Math.max(0, now() - startedAt),
        },
      })
      const resolved = resolveGridSubmissionResult(result)
      traceGridOrder({
        logger,
        stage: "broker_submission.resolved",
        details: {
          symbol: settings.symbol,
          side: order.side,
          price: order.price,
          quantity: order.quantity,
          outcome: resolved?.unknown === true ? "UNKNOWN" :
            resolved?.rejected === true ? "REJECTED" :
              resolved?.deferred === true ? "DEFERRED" : "ACKNOWLEDGED",
          reasonCode: resolved?.reasonCode ?? resolved?.error?.code,
          reason: resolved?.reason ?? resolved?.error?.message,
          clientOrderId: resolved?.clientOrderId,
          brokerOrderId: resolved?.brokerOrderId ?? resolved?.brokerOrderId,
          orderId: resolved?.brokerOrderId ?? resolved?.orderId ?? resolved?.id,
          error: resolved?.error,
          durationMs: Math.max(0, now() - startedAt),
        },
      })
      return resolved
    } catch (error) {
      traceGridOrder({
        logger,
        stage: "broker_submission.failure",
        details: {
          symbol: settings.symbol,
          side: order.side,
          price: order.price,
          quantity: order.quantity,
          outcome: "FAILED",
          errorCode: error?.code,
          errorName: error?.name,
          errorMessage: error?.message,
          error,
          durationMs: Math.max(0, now() - startedAt),
        },
      })
      throw error
    }
  }
}

async function reconcileGridOrders({ engine,
  symbol,
  logger,
  phase }) {
  traceGridOrder({
    logger,
    stage: "reconciliation.input",
    details: {
      symbol,
      outcome: "REQUESTED",
      reasonCode: "GRID_OWNED_ORDER_RECONCILIATION_REQUESTED",
      reason: `Grid requested canonical owned-order and fill reconciliation (${phase ?? "unspecified phase"}).`,
    },
  })
  try {
    const result = await engine.reconcileOwnedOrders({
      symbol,
      strategyId: StrategyId.GRID,
      activeOnly: false,
    })
    traceGridOrder({
      logger,
      stage: "reconciliation.output",
      details: {
        symbol,
        brokerResultOk: result?.ok === true,
        outcome: result?.ok === true ? "RECONCILED" : "FAILED",
        reasonCode: result?.reasonCode ?? result?.errors?.[0]?.code,
        error: result?.errors?.[0],
      },
    })
    return result
  } catch (error) {
    traceGridOrder({
      logger,
      stage: "reconciliation.failure",
      details: {
        symbol,
        outcome: "FAILED",
        errorCode: error?.code,
        errorName: error?.name,
        errorMessage: error?.message,
        error,
      },
    })
    return {
      ok: false,
      errors: [error],
    }
  }
}

async function cancelActiveGridOrders({ engine,
  symbol,
  logger }) {
  const failedCancellations = []
  for (const order of getGridOwnedOrders({ engine,
    symbol })) {
    const orderIdentity = {
      symbol,
      orderId: order.brokerOrderId ?? order.orderId ?? order.id,
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
      side: order.side,
      price: order.price?.amount ?? order.price,
      quantity: order.quantity?.amount ?? order.quantity,
      status: order.status,
    }
    traceGridOrder({
      logger,
      stage: "cancellation.order.input",
      details: {
        ...orderIdentity,
        outcome: "REQUESTED",
        reason: "Grid shutdown requested cancellation of this exact strategy-owned broker order.",
      },
    })
    if (!order.brokerOrderId) {
      const error = createGridRuntimeError({
        code: GRID_RUNTIME_ERROR_CODES.CANCELLATION_NOT_ACKNOWLEDGED,
        message: "Grid-owned order has no broker identity and cannot be safely cancelled.",
        context: {
          symbol,
          clientOrderId: order.clientOrderId ?? null,
        },
      })
      failedCancellations.push({ order,
        error })
      traceGridOrder({
        logger,
        stage: "cancellation.order.output",
        details: {
          ...orderIdentity,
          outcome: "BLOCKED",
          reasonCode: error.code,
          reason: "REASON: Grid cannot cancel an order without its canonical broker order identity.",
          error,
        },
      })
      continue
    }
    try {
      const result = await engine.cancelOwnedOrder({
        order,
        strategyId: StrategyId.GRID,
        reason: "GRID_SHUTDOWN",
      })
      traceGridOrder({
        logger,
        stage: "cancellation.order.output",
        details: {
          ...orderIdentity,
          outcome: result?.ok === true ? "ACKNOWLEDGED" : "NOT_ACKNOWLEDGED",
          brokerResultOk: result?.ok === true,
          reasonCode: result?.reasonCode ?? result?.errors?.[0]?.code,
          error: result?.errors?.[0],
        },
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
      traceGridOrder({
        logger,
        stage: "cancellation.order.failure",
        details: {
          ...orderIdentity,
          outcome: "FAILED",
          errorCode: error?.code,
          errorName: error?.name,
          errorMessage: error?.message,
          error,
        },
      })
    }
  }
  return failedCancellations
}

function findReconciledGridSubmission({ engine,
  symbol,
  unresolvedSubmissionOrder }) {
  const { clientOrderId,
    brokerOrderId } = unresolvedSubmissionOrder ?? {}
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

function getGridCancellationErrors({
  symbol,
  failedCancellations,
  remainingOrders,
  reconciliation,
}) {
  const remainingOrderIds = new Set(remainingOrders.map((order) =>
    order.brokerOrderId ?? order.clientOrderId))
  const errors = failedCancellations
    .filter(({ order }) => remainingOrderIds.has(order.brokerOrderId ?? order.clientOrderId))
    .map(({ error }) => error ?? createGridRuntimeError({
      code: GRID_RUNTIME_ERROR_CODES.CANCELLATION_NOT_ACKNOWLEDGED,
      message: "Grid-owned order cancellation was not acknowledged.",
      context: { symbol },
    }))
  if (reconciliation?.ok !== true) {
    errors.push(...(reconciliation?.errors ?? [
      createGridRuntimeError({
        code: GRID_RUNTIME_ERROR_CODES.RECONCILIATION_NOT_ACKNOWLEDGED,
        message: "Grid-owned order and fill reconciliation was not acknowledged.",
        context: { symbol },
      }),
    ]))
  }
  if (remainingOrders.length > 0) {
    errors.push(createGridRuntimeError({
      code: GRID_RUNTIME_ERROR_CODES.SHUTDOWN_NOT_TERMINAL,
      message: "Grid shutdown left owned orders active.",
      context: { symbol,
        remainingOrderCount: remainingOrders.length },
    }))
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
    symbol,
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
    errors.push(createGridRuntimeError({
      code: GRID_RUNTIME_ERROR_CODES.ORDER_SUBMISSION_OUTCOME_UNKNOWN,
      message: "Grid shutdown cannot prove the unresolved submission reached a terminal broker state.",
      context: { symbol },
    }))
  }
  const remainingFillReconciliation = getRemainingGridFillReconciliation({
    getRuntime,
    fillReconciliationPending,
    pendingFilledOrders,
  })
  if (remainingFillReconciliation.length > 0) {
    errors.push(createGridRuntimeError({
      code: GRID_RUNTIME_ERROR_CODES.FILL_RECONCILIATION_INCOMPLETE,
      message: "Grid shutdown cannot complete with unresolved canonical fill evidence.",
      context: { symbol,
        pendingFillReconciliationCount: remainingFillReconciliation.length },
    }))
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

function createGridCancellationPort({ engine,
  symbol,
  getRuntime,
  logger }) {
  return async function cancelGridOwnedOrders(options = {}) {
    const {
      unresolvedSubmission = false,
      unresolvedSubmissionOrder,
      fillReconciliationPending = [],
      pendingFilledOrders = [],
    } = options
    traceGridOrder({
      logger,
      stage: "cancellation.input",
      details: {
        symbol,
        outcome: "STARTED",
        unresolvedOrderCount: unresolvedSubmission ? 1 : 0,
        activeOrderCount: options.orders?.length ?? 0,
        pendingFilledOrderCount: pendingFilledOrders.length,
        pendingFillReconciliationCount: fillReconciliationPending.length,
      },
    })
    const initialReconciliation = await reconcileGridOrders({
      engine,
      symbol,
      logger,
      phase: "before_cancellation",
    })
    traceGridOrder({
      logger,
      stage: "cancellation.initial_reconciliation.output",
      details: {
        symbol,
        brokerResultOk: initialReconciliation?.ok === true,
        error: initialReconciliation?.errors?.[0],
      },
    })
    if (initialReconciliation?.ok !== true) {
      const blocked = buildGridCancellationResult({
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
      traceGridOrder({
        logger,
        stage: "cancellation.output",
        details: {
          symbol,
          outcome: "BLOCKED",
          remainingOrderCount: blocked.remainingOrders.length,
          unresolvedOrderCount: blocked.unresolvedOrders.length,
          error: blocked.errors[0],
        },
      })
      return blocked
    }
    const failedCancellations = await cancelActiveGridOrders({
      engine,
      symbol,
      logger,
    })
    const reconciliation = await reconcileGridOrders({
      engine,
      symbol,
      logger,
      phase: "after_cancellation",
    })
    const result = buildGridCancellationResult({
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
    traceGridOrder({
      logger,
      stage: "cancellation.output",
      details: {
        symbol,
        outcome: result.ok ? "CONFIRMED" : "BLOCKED",
        reconciled: result.reconciled,
        remainingOrderCount: result.remainingOrders.length,
        unresolvedOrderCount: result.unresolvedOrders.length,
        pendingFillReconciliationCount: result.remainingFillReconciliation.length,
        error: result.errors[0],
      },
    })
    return result
  }
}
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
