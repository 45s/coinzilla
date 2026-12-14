import { toResult } from "@coinzilla/utils"
import { failureResult } from "../../use-cases/recovery-failure.js"
import { normalizeStrategyId } from "../domain/strategy-ids.js"

function createOwnedOrderShutdownError({ code,
  message } = {}) {
  return Object.assign(new Error(message), { code })
}


const TERMINAL_ORDER_STATUSES = new Set(["FILLED", "CANCELED", "EXPIRED", "REJECTED"])
const SHUTDOWN_SELL_CANCELLATION_MAX_ATTEMPTS = 3


function getUnresolvedOwnedSellOrders(options = {}) {
  const { state,
    symbol,
    strategyId,
    positionId,
    cycleId } = options
  return state.registry.orders.filter((order) => {
    if (order.side !== "SELL" ||
        order.market?.symbol !== symbol ||
        TERMINAL_ORDER_STATUSES.has(order.status)) {
      return false
    }
    const ownership = state.registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    if (strategyId !== undefined &&
        (typeof ownership?.strategyId !== "string" ||
          normalizeStrategyId({ strategyId: ownership.strategyId }) !==
            normalizeStrategyId({ strategyId }))) {
      return false
    }
    if (Object.hasOwn(options, "positionId") &&
        ownership?.positionId !== positionId) {
      return false
    }
    if (Object.hasOwn(options, "cycleId") &&
        ownership?.cycleId !== cycleId) {
      return false
    }
    return true
  })
}

function snapshotOwnedSellOrder({ state,
  order,
  symbol } = {}) {
  const ownership = state.registry.getOwnership({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  return Object.freeze({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId ?? null,
    status: order.status,
    side: order.side,
    market: order.market?.symbol ?? symbol,
    strategyId: ownership?.strategyId ?? null,
    positionId: ownership?.positionId ?? null,
    cycleId: ownership?.cycleId ?? null,
  })
}

function createOwnedSellShutdownFailure({ symbol,
  unresolvedOrders,
  attempts } = {}) {
  const report = unresolvedOrders.map((order) => ({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId ?? null,
    status: order.status,
    side: order.side,
    market: order.market?.symbol ?? symbol,
    strategyId: order.strategyId ?? null,
    reason: order.strategyId
      ? "OWNED_ORDER_NOT_TERMINAL"
      : "ORDER_OWNERSHIP_UNPROVEN",
  }))
  const error = createOwnedOrderShutdownError({
    code: "SHUTDOWN_OWNED_SELL_CANCELLATION_UNRESOLVED",
    message: `Harvester-owned SELL terminality could not be authoritatively proven after ${attempts.length} bounded cancellation/reconciliation attempt(s) for ${symbol}: ${JSON.stringify(report)}`,
  })
  error.unresolvedOrders = Object.freeze(report.map((order) => Object.freeze(order)))
  error.cancellationAttempts = Object.freeze([...attempts])
  return error
}

function getOwnedSellCancellationScopes({ state,
  symbol } = {}) {
  const scopes = new Map()
  for (const order of getUnresolvedOwnedSellOrders({ state,
    symbol })) {
    const ownership = state.registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    if (typeof ownership?.strategyId !== "string") {
      continue
    }
    const scope = {
      strategyId: ownership.strategyId,
      positionId: ownership.positionId,
      cycleId: ownership.cycleId,
    }
    const key = JSON.stringify([
      scope.strategyId,
      scope.positionId ?? null,
      scope.cycleId ?? null,
    ])
    if (!scopes.has(key)) {
      scopes.set(key, scope)
    }
  }
  return [...scopes.values()]
}


async function reconcileOwnedSellScope({ reconcileOwnedOrders, symbol, strategyId } = {}) {
  try {
    return await reconcileOwnedOrders({
      symbol,
      strategyId,
      recoveryMode: true,
      activeOnly: true,
    })
  } catch (error) {
    return {
      ok: false,
      errors: [error],
    }
  }
}

async function cancelOwnedSellScopeOrders({
  runTransition,
  cancelAndReconcileRecoverySells,
  symbol,
  marketId,
  scope,
  reconcileOnly = false,
} = {}) {
  try {
    return await runTransition({
      task: () => cancelAndReconcileRecoverySells({
        symbol,
        marketId,
        strategyId: scope.strategyId,
        positionId: scope.positionId,
        cycleId: scope.cycleId,
        reconcileOnly,
      }),
    })
  } catch (error) {
    return {
      ok: false,
      errors: [error],
    }
  }
}

function getSellScopeOrders({ state, symbol, scope } = {}) {
  return getUnresolvedOwnedSellOrders({
    state,
    symbol,
    strategyId: scope.strategyId,
    positionId: scope.positionId,
    cycleId: scope.cycleId,
  })
}


async function reconcileOwnedSellScopeAndRecord({
  state,
  symbol,
  scope,
  reconcileOwnedOrders,
  attempt,
  attempts,
} = {}) {
  const reconciliation = await reconcileOwnedSellScope({
    reconcileOwnedOrders,
    symbol,
    strategyId: scope.strategyId,
  })
  const unresolvedOrders = getSellScopeOrders({
    state,
    symbol,
    scope,
  })
  attempts.push({
    attempt,
    strategyId: scope.strategyId,
    operation: "authoritativeReconciliation",
    ok: reconciliation?.ok === true,
    error: reconciliation?.errors?.[0]?.message ?? null,
  })
  return {
    terminal: reconciliation?.ok === true && unresolvedOrders.length === 0,
    unresolvedOrders,
  }
}

async function cancelOwnedSellScopeAndRecord({
  dependencies,
  symbol,
  marketId,
  scope,
  activeOrders,
  attempt,
  attempts,
} = {}) {
  const cancellation = await cancelOwnedSellScopeOrders({
    runTransition: dependencies.runTransition,
    cancelAndReconcileRecoverySells: dependencies.cancelAndReconcileRecoverySells,
    symbol,
    marketId,
    scope,
  })
  const unresolvedOrders = getSellScopeOrders({
    state: dependencies.state,
    symbol,
    scope,
  })
  attempts.push({
    attempt,
    strategyId: scope.strategyId,
    positionId: scope.positionId ?? null,
    cycleId: scope.cycleId ?? null,
    operation: "cancelAndReconcileRecoverySells",
    ok: cancellation?.ok === true && cancellation.data?.deferred !== true,
    error: cancellation?.errors?.[0]?.message ?? null,
    unresolvedClientOrderIds: activeOrders.map((order) => order.clientOrderId),
  })
  return {
    confirmedTerminal: cancellation?.ok === true &&
      cancellation.data?.deferred !== true &&
      unresolvedOrders.length === 0,
    unresolvedOrders,
  }
}


function recordUnknownOwnedSellReconciliationAttempt({
  attempts,
  attempt,
  scope,
  unresolvedOrders,
  reconciliation,
} = {}) {
  recordUnknownOwnedSellReconciliationAttempt({
    attempts,
    attempt,
    scope,
    unresolvedOrders,
    reconciliation,
  })
}
 
async function cancelReconciledUnknownOwnedSellIfActive({
  dependencies,
  symbol,
  marketId,
  scope,
  currentOrders,
  attempt,
  attempts,
} = {}) {
  if (currentOrders.length === 0) {
    return {
      terminal: true,
      unresolvedOrders: currentOrders,
    }
  }
  const activeOrders = currentOrders.filter((order) =>
    ["OPEN", "NEW", "PARTIALLY_FILLED", "PARTIAL"].includes(order.status))
  if (activeOrders.length === 0) {
    return {
      terminal: false,
      unresolvedOrders: currentOrders,
    }
  }
  const cancellation = await cancelOwnedSellScopeAndRecord({
    dependencies,
    symbol,
    marketId,
    scope,
    activeOrders,
    attempt,
    attempts,
  })
  return {
    terminal: cancellation.confirmedTerminal,
    unresolvedOrders: cancellation.unresolvedOrders,
  }
}

async function reconcileUnknownOwnedSellScopeAndCancelIfActive({
  dependencies,
  symbol,
  marketId,
  scope,
  unresolvedOrders,
  attempt,
  attempts,
} = {}) {
  const reconciliation = await cancelOwnedSellScopeOrders({
    runTransition: dependencies.runTransition,
    cancelAndReconcileRecoverySells: dependencies.cancelAndReconcileRecoverySells,
    symbol,
    marketId,
    scope,
    reconcileOnly: true,
  })
  const currentOrders = getSellScopeOrders({
    state: dependencies.state,
    symbol,
    scope,
  })
  attempts.push({
    attempt,
    strategyId: scope.strategyId,
    operation: "authoritativeUnknownOrderReconciliation",
    ok: reconciliation?.ok === true && reconciliation.data?.deferred !== true,
    error: reconciliation?.errors?.[0]?.message ?? null,
    unresolvedClientOrderIds: unresolvedOrders.map((order) => order.clientOrderId),
  })
  if (reconciliation?.ok !== true || reconciliation.data?.deferred === true) {
    return {
      terminal: false,
      unresolvedOrders: currentOrders,
    }
  }
  return cancelReconciledUnknownOwnedSellIfActive({
    dependencies,
    symbol,
    marketId,
    scope,
    currentOrders,
    attempt,
    attempts,
  })
}

async function cancelActiveOwnedSellScopeAndConfirm({
  dependencies,
  symbol,
  marketId,
  scope,
  activeOrders,
  attempt,
  attempts,
} = {}) {
  const cancellation = await cancelOwnedSellScopeAndRecord({
    dependencies,
    symbol,
    marketId,
    scope,
    activeOrders,
    attempt,
    attempts,
  })
  if (!cancellation.confirmedTerminal) {
    return undefined
  }
  return {
    terminal: true,
    unresolvedOrders: cancellation.unresolvedOrders,
  }
}



async function reconcileSellScopeAfterCancellation({
  dependencies,
  symbol,
  scope,
  attempt,
  attempts,
} = {}) {
  return reconcileOwnedSellScopeAndRecord({
    state: dependencies.state,
    symbol,
    scope,
    reconcileOwnedOrders: dependencies.reconcileOwnedOrders,
    attempt,
    attempts,
  })
}

async function processOwnedSellCancellationAttempt({
  dependencies,
  symbol,
  marketId,
  scope,
  attempt,
  attempts,
} = {}) {
  const { state } = dependencies
  const unresolvedOrders = getSellScopeOrders({
    state,
    symbol,
    scope,
  })
  if (unresolvedOrders.length === 0) {
    return reconcileSellScopeAfterCancellation({
      dependencies,
      symbol,
      scope,
      attempt,
      attempts,
    })
  }
  const activeOrders = unresolvedOrders.filter((order) =>
    ["OPEN", "NEW", "PARTIALLY_FILLED", "PARTIAL"].includes(order.status))
  if (activeOrders.length === 0) {
    const unknownResolution = await reconcileUnknownOwnedSellScopeAndCancelIfActive({
      dependencies,
      symbol,
      marketId,
      scope,
      unresolvedOrders,
      attempt,
      attempts,
    })
    if (unknownResolution.terminal) {
      return unknownResolution
    }
  } else {
    const cancellation = await cancelActiveOwnedSellScopeAndConfirm({
      dependencies,
      symbol,
      marketId,
      scope,
      activeOrders,
      attempt,
      attempts,
    })
    if (cancellation) {
      return cancellation
    }
  }
  return reconcileSellScopeAfterCancellation({
    dependencies,
    symbol,
    scope,
    attempt,
    attempts,
  })
}

async function cancelOwnedSellScope({
  dependencies,
  symbol,
  marketId,
  scope,
  attempts,
} = {}) {
  const { state } = dependencies
  let lastObservedOrders = getSellScopeOrders({
    state,
    symbol,
    scope,
  }).map((order) => snapshotOwnedSellOrder({
    state,
    order,
    symbol,
  }))
  let terminalityProven = false
  for (let attempt = 1; attempt <= SHUTDOWN_SELL_CANCELLATION_MAX_ATTEMPTS; attempt += 1) {
    const result = await processOwnedSellCancellationAttempt({
      dependencies,
      symbol,
      marketId,
      scope,
      attempt,
      attempts,
    })
    if (result.unresolvedOrders.length > 0) {
      lastObservedOrders = result.unresolvedOrders.map((order) =>
        snapshotOwnedSellOrder({
          state,
          order,
          symbol,
        }))
    }
    if (result.terminal) {
      terminalityProven = true
      break
    }
  }
  const unresolvedOrders = getSellScopeOrders({
    state,
    symbol,
    scope,
  })
  return {
    terminalityProven,
    unresolvedOrders: unresolvedOrders.length > 0
      ? unresolvedOrders.map((order) => snapshotOwnedSellOrder({
        state,
        order,
        symbol,
      }))
      : lastObservedOrders,
  }
}


function getUnownedSellOrders({ state, orders } = {}) {
  return orders.filter((order) => {
    const ownership = state.registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    return typeof ownership?.strategyId !== "string"
  })
}

function getOwnedSellShutdownMarketId({
  symbol,
  unresolvedOrders,
  getCurrentMarketMetadata,
  attempts,
} = {}) {
  let metadata
  try {
    metadata = getCurrentMarketMetadata({ symbol })
  } catch (error) {
    attempts.push({
      operation: "getCurrentMarketMetadata",
      error: error?.message ?? String(error),
    })
  }
  return unresolvedOrders.find((order) =>
    typeof order.market?.id === "string" && order.market.id.trim())?.market.id ??
    metadata?.market?.id
}

function prepareOwnedSellShutdown({ dependencies, symbol, attempts } = {}) {
  const { state, getCurrentMarketMetadata } = dependencies
  const unresolvedOrders = getUnresolvedOwnedSellOrders({
    state,
    symbol,
  })
  if (unresolvedOrders.length === 0) {
    return {
      result: {
        ok: true,
        data: {
          symbol,
          processedOrders: 0,
          attempts,
        },
      },
    }
  }
  const marketId = getOwnedSellShutdownMarketId({
    symbol,
    unresolvedOrders,
    getCurrentMarketMetadata,
    attempts,
  })
  const unownedOrders = getUnownedSellOrders({
    state,
    orders: unresolvedOrders,
  })
  return {
    unresolvedOrders,
    marketId,
    unownedOrders,
  }
}

async function cancelOwnedSellScopes({ dependencies, symbol, marketId, attempts } = {}) {
  const { state } = dependencies
  const failures = []
  let processedOrders = 0
  const scopes = getOwnedSellCancellationScopes({
    state,
    symbol,
  })
  for (const scope of scopes) {
    const initialScopeOrders = getSellScopeOrders({
      state,
      symbol,
      scope,
    })
    const scopeResult = await cancelOwnedSellScope({
      dependencies,
      symbol,
      marketId,
      scope,
      attempts,
    })
    if (scopeResult.terminalityProven) {
      processedOrders += initialScopeOrders.length
    } else {
      failures.push(createOwnedSellShutdownFailure({
        symbol,
        unresolvedOrders: scopeResult.unresolvedOrders,
        attempts,
      }))
    }
  }
  return {
    failures,
    processedOrders,
  }
}


function createOwnedSellSetupFailure({ state, symbol, unresolvedOrders, attempts, missingPort } = {}) {
  return createOwnedSellShutdownFailure({
    symbol,
    unresolvedOrders: unresolvedOrders.map((order) =>
      snapshotOwnedSellOrder({
        state,
        order,
        symbol,
      })),
    attempts: [
      ...attempts,
      {
        operation: missingPort ? "cancellationPortsUnavailable" : "marketMetadataUnavailable",
        reason: missingPort
          ? "OWNED_SELL_CANCELLATION_UNAVAILABLE"
          : "OWNED_SELL_MARKET_METADATA_UNAVAILABLE",
      },
    ],
  })
}

function createUnownedSellFailure({ state, symbol, unownedOrders } = {}) {
  return createOwnedSellShutdownFailure({
    symbol,
    unresolvedOrders: unownedOrders.map((order) =>
      snapshotOwnedSellOrder({
        state,
        order,
        symbol,
      })),
    attempts: [{
      operation: "ownershipResolution",
      reason: "ORDER_OWNERSHIP_UNPROVEN",
    }],
  })
}

function createRemainingSellFailure({ state, symbol, remaining, attempts } = {}) {
  return createOwnedSellShutdownFailure({
    symbol,
    unresolvedOrders: remaining.map((order) =>
      snapshotOwnedSellOrder({
        state,
        order,
        symbol,
      })),
    attempts,
  })
}

async function completeOwnedSellShutdown({ dependencies, symbol, marketId, attempts, unownedOrders } = {}) {
  const { state } = dependencies
  const failures = unownedOrders.length > 0
    ? [createUnownedSellFailure({
      state,
      symbol,
      unownedOrders,
    })]
    : []
  const scopeResult = await cancelOwnedSellScopes({
    dependencies,
    symbol,
    marketId,
    attempts,
  })
  failures.push(...scopeResult.failures)
  const remaining = getUnresolvedOwnedSellOrders({
    state,
    symbol,
  })
  if (remaining.length > 0 && failures.length === 0) {
    failures.push(createRemainingSellFailure({
      state,
      symbol,
      remaining,
      attempts,
    }))
  }
  if (failures.length > 0) {
    return {
      ok: false,
      error: failures[0],
    }
  }
  return {
    ok: true,
    data: {
      symbol,
      processedOrders: scopeResult.processedOrders,
      attempts,
    },
  }
}

async function cancelOwnedRecoverySellsForShutdownSymbol({ dependencies, symbol } = {}) {
  const {
    state,
    cancelAndReconcileRecoverySells,
    reconcileOwnedOrders,
    runTransition,
  } = dependencies
  const attempts = []
  const setup = prepareOwnedSellShutdown({
    dependencies,
    symbol,
    attempts,
  })
  if (setup.result) {
    return setup.result
  }
  const { unresolvedOrders, marketId, unownedOrders } = setup
  const missingPort = typeof cancelAndReconcileRecoverySells !== "function" ||
    typeof reconcileOwnedOrders !== "function" ||
    typeof runTransition !== "function"
  if (!marketId || missingPort) {
    return {
      ok: false,
      error: createOwnedSellSetupFailure({
        state,
        symbol,
        unresolvedOrders,
        attempts,
        missingPort,
      }),
    }
  }
  return completeOwnedSellShutdown({
    dependencies,
    symbol,
    marketId,
    attempts,
    unownedOrders,
  })
}

async function cancelOwnedSellsForShutdown({ dependencies,
  symbols: requestedSymbols } = {}) {
  const { pairs,
    state,
    isStopping } = dependencies
  if (isStopping?.() !== true) {
    return toResult({ error: createOwnedOrderShutdownError({
      code: "SHUTDOWN_OWNED_SELL_CANCELLATION_REQUIRES_STOPPING_STATE",
      message: "Owned SELL cancellation requires the stopping state",
    }) })
  }
  const registeredSymbols = state.registry.orders
    .filter((order) =>
      order.side === "SELL" &&
      !TERMINAL_ORDER_STATUSES.has(order.status) &&
      typeof order.market?.symbol === "string")
    .map((order) => order.market.symbol)
  const configuredSymbols = Object.entries(pairs)
    .filter(([, config]) => config.enabled === true)
    .map(([symbol]) => symbol)
  const symbols = Array.isArray(requestedSymbols)
    ? [...new Set(requestedSymbols)]
    : [...new Set([...configuredSymbols, ...registeredSymbols])]
  const results = []
  const failures = []
  for (const symbol of symbols) {
    const result = await cancelOwnedRecoverySellsForShutdownSymbol({
      dependencies,
      symbol,
    })
    results.push(result)
    if (result?.ok !== true) {
      failures.push(result.error ?? result.errors?.[0] ?? new Error(`Owned SELL cancellation failed for ${symbol}`))
    }
  }
  if (failures.length > 0) {
    return failureResult({
      errors: failures,
      category: "ORDER_TRANSITION",
      stage: "SHUTDOWN_OWNED_SELL_CANCELLATION",
      retryable: true,
    })
  }
  return toResult({
    data: {
      canceledMarkets: results.filter((result) => result.data?.processedOrders > 0).map((result) => result.data.symbol),
      results,
    },
  })
}

async function auditOwnedSellTerminality({ dependencies,
  symbols: requestedSymbols } = {}) {
  const { pairs,
    state,
    runTransition } = dependencies
  const symbols = Array.isArray(requestedSymbols)
    ? requestedSymbols
    : Object.entries(pairs).filter(([, config]) => config.enabled === true).map(([symbol]) => symbol)
  return runTransition({
    task: async () => {
      const findings = []
      for (const symbol of symbols) {
        for (const order of getUnresolvedOwnedSellOrders({ state,
          symbol })) {
          const ownership = state.registry.getOwnership({
            clientOrderId: order.clientOrderId,
            brokerOrderId: order.brokerOrderId,
          })
          findings.push(Object.freeze({
            symbol,
            strategyId: ownership?.strategyId ?? null,
            clientOrderId: order.clientOrderId,
            brokerOrderId: order.brokerOrderId ?? null,
            side: order.side,
            status: order.status,
            reason: typeof ownership?.strategyId === "string"
              ? "OWNED_SELL_ORDER_NOT_TERMINAL"
              : "ORDER_OWNERSHIP_UNPROVEN",
          }))
        }
      }
      return toResult({
        data: Object.freeze({
          terminal: findings.length === 0,
          covered: findings.length === 0,
          findings: Object.freeze(findings),
          symbols: Object.freeze([...symbols]),
        }),
      })
    },
  })
}



export function createOwnedSellShutdownWorkflow(dependencies = {}) {
  return Object.freeze({
    cancelOwnedSellsForShutdown: (options = {}) => cancelOwnedSellsForShutdown({
      ...options,
      dependencies,
    }),
    auditOwnedSellTerminality: (options = {}) => auditOwnedSellTerminality({
      ...options,
      dependencies,
    }),
  })
}
