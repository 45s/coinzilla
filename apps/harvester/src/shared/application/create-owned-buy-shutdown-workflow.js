import { toResult } from "@coinzilla/utils"
import { failureResult } from "../../use-cases/recovery-failure.js"

function createOwnedOrderShutdownError({ code,
  message } = {}) {
  return Object.assign(new Error(message), { code })
}

const TERMINAL_BUY_ORDER_STATUSES = new Set(["FILLED", "CANCELED", "EXPIRED", "REJECTED"])
const OWNED_BUY_SHUTDOWN_MAX_ATTEMPTS = 3

function getOwnedStrategyIdsForShutdown({ state,
  symbol,
  side } = {}) {
  const strategyIds = new Set()
  for (const order of state.registry.orders) {
    if ((side !== undefined && order.side !== side) ||
        (symbol !== undefined && order.market?.symbol !== symbol) ||
        TERMINAL_BUY_ORDER_STATUSES.has(order.status)) {
      continue
    }
    const ownership = state.registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    if (typeof ownership?.strategyId === "string") {
      strategyIds.add(ownership.strategyId)
    }
  }
  return [...strategyIds].sort()
}

function getUnresolvedOwnedBuysForShutdown({ state,
  symbol,
  strategyId } = {}) {
  return state.registry.orders.filter((order) => {
    if (order.side !== "BUY" ||
        (symbol !== undefined && order.market?.symbol !== symbol) ||
        TERMINAL_BUY_ORDER_STATUSES.has(order.status)) {
      return false
    }
    const ownership = state.registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    return ownership?.strategyId === strategyId
  })
}

function createOwnedBuyShutdownFailure({ symbol,
  strategyId,
  unresolvedOrders,
  attempts } = {}) {
  const report = unresolvedOrders.map((order) => ({
    strategyId,
    market: typeof order.market === "string" ? order.market : order.market?.symbol ?? symbol ?? null,
    side: order.side,
    clientOrderId: order.clientOrderId ?? null,
    brokerOrderId: order.brokerOrderId ?? null,
    status: order.status ?? null,
  }))
  const error = createOwnedOrderShutdownError({
    code: "SHUTDOWN_OWNED_BUY_CANCELLATION_UNRESOLVED",
    message: `Owned BUY orders for strategy ${strategyId} did not reach an authoritative terminal state during shutdown: ${JSON.stringify(report)}; attempts=${JSON.stringify(attempts)}`,
  })
  error.unresolvedOrders = Object.freeze(report.map((order) => Object.freeze(order)))
  error.cancellationAttempts = Object.freeze([...attempts])
  return error
}

async function reconcileOwnedOrdersForShutdown({ dependencies,
  symbol } = {}) {
  const { state,
    reconcileOwnedOrders,
    isStopping } = dependencies
  if (isStopping?.() !== true) {
    return toResult({ error: createOwnedOrderShutdownError({
      code: "SHUTDOWN_ORDER_RECONCILIATION_REQUIRES_STOPPING_STATE",
      message: "Owned-order reconciliation requires the stopping state",
    }) })
  }
  // Reconcile only orders that remain non-terminal after cancellation. Terminal
  // orders have already passed their owner's cancellation/fill-accounting path;
  // replaying every historical terminal order here can re-apply unrelated LPR
  // accounting and turn a completed shutdown into a false failure.
  const strategyIds = getOwnedStrategyIdsForShutdown({
    state,
    symbol,
  })
  const failures = []
  for (const strategyId of strategyIds) {
    let result
    try {
      result = await reconcileOwnedOrders({
        ...(symbol === undefined ? {} : { symbol }),
        strategyId,
        activeOnly: true,
      })
    } catch (error) {
      result = { ok: false,
        errors: [error] }
    }
    if (result?.ok !== true) {
      failures.push(...(result?.errors ?? [new Error(`Owned-order reconciliation failed for ${strategyId}`)]))
    }
  }
  if (failures.length > 0) {
    return failureResult({
      errors: failures,
      category: "ACCOUNTING_INTEGRITY",
      stage: "SHUTDOWN_OWNED_ORDER_RECONCILIATION",
      retryable: true,
    })
  }
  return toResult({ data: { reconciledStrategyIds: strategyIds } })
}


function snapshotOwnedBuyOrders({ orders, strategyId, symbol } = {}) {
  return orders.map((order) => ({
    strategyId,
    market: order.market?.symbol ?? symbol ?? null,
    side: order.side,
    clientOrderId: order.clientOrderId ?? null,
    brokerOrderId: order.brokerOrderId ?? null,
    status: order.status ?? null,
  }))
}


async function invokeOwnedBuyShutdownOperation({ operation, input } = {}) {
  try {
    return await operation(input)
  } catch (error) {
    return {
      ok: false,
      errors: [error],
    }
  }
}

function createOwnedBuyCancellationAttemptRecord({ attempt, strategyId, unresolvedOrders, cancellation } = {}) {
  return {
    attempt,
    strategyId,
    operation: "cancelOwnedBuyOrdersForShutdown",
    ok: cancellation?.ok === true,
    error: cancellation?.errors?.[0]?.message ?? null,
    errorCode: cancellation?.errors?.[0]?.code ?? null,
    unresolvedClientOrderIds: unresolvedOrders.map((order) => order.clientOrderId),
  }
}


function hasTerminalOwnedBuyCancellation({ cancellation, unresolvedOrders } = {}) {
  return cancellation?.ok === true && unresolvedOrders.length === 0
}

function recordOwnedBuyReconciliation({ attempts, reconciliation } = {}) {
  recordOwnedBuyReconciliation({
    attempts,
    reconciliation,
  })
}

async function runOwnedBuyCancellationAttempt({
  state,
  symbol,
  strategyId,
  attempt,
  cancelOwnedBuyOrdersForShutdown,
  reconcileOwnedOrders,
  attempts,
} = {}) {
  const cancellationInput = {
    ...(symbol === undefined ? {} : { symbol }),
    strategyId,
  }
  const initialOrders = getUnresolvedOwnedBuysForShutdown({
    state,
    symbol,
    strategyId,
  })
  const cancellation = await invokeOwnedBuyShutdownOperation({
    operation: cancelOwnedBuyOrdersForShutdown,
    input: cancellationInput,
  })
  attempts.push(createOwnedBuyCancellationAttemptRecord({
    attempt,
    strategyId,
    unresolvedOrders: initialOrders,
    cancellation,
  }))
  let unresolvedOrders = getUnresolvedOwnedBuysForShutdown({
    state,
    symbol,
    strategyId,
  })
  if (hasTerminalOwnedBuyCancellation({ cancellation, unresolvedOrders })) {
    return {
      terminal: true,
      unresolvedOrders,
    }
  }

  const reconciliation = await invokeOwnedBuyShutdownOperation({
    operation: reconcileOwnedOrders,
    input: {
      ...cancellationInput,
      activeOnly: true,
    },
  })
  const lastAttempt = attempts[attempts.length - 1]
  lastAttempt.reconciliationOk = reconciliation?.ok === true
  lastAttempt.reconciliationError = reconciliation?.errors?.[0]?.message ?? null
  lastAttempt.reconciliationErrorCode = reconciliation?.errors?.[0]?.code ?? null
  unresolvedOrders = getUnresolvedOwnedBuysForShutdown({
    state,
    symbol,
    strategyId,
  })
  return {
    terminal: reconciliation?.ok === true && unresolvedOrders.length === 0,
    unresolvedOrders,
  }
}


async function cancelOwnedBuysForStrategy({
  state,
  symbol,
  strategyId,
  cancelOwnedBuyOrdersForShutdown,
  reconcileOwnedOrders,
} = {}) {
  const attempts = []
  let unresolvedOrders = getUnresolvedOwnedBuysForShutdown({
    state,
    symbol,
    strategyId,
  })
  let lastObservedOrders = snapshotOwnedBuyOrders({
    orders: unresolvedOrders,
    strategyId,
    symbol,
  })
  for (let attempt = 1; attempt <= OWNED_BUY_SHUTDOWN_MAX_ATTEMPTS; attempt += 1) {
    const result = await runOwnedBuyCancellationAttempt({
      state,
      symbol,
      strategyId,
      attempt,
      cancelOwnedBuyOrdersForShutdown,
      reconcileOwnedOrders,
      attempts,
    })
    unresolvedOrders = result.unresolvedOrders
    if (unresolvedOrders.length > 0) {
      lastObservedOrders = snapshotOwnedBuyOrders({
        orders: unresolvedOrders,
        strategyId,
        symbol,
      })
    }
    if (result.terminal) {
      return undefined
    }
  }
  return createOwnedBuyShutdownFailure({
    symbol,
    strategyId,
    unresolvedOrders: unresolvedOrders.length > 0
      ? unresolvedOrders
      : lastObservedOrders,
    attempts,
  })
}

async function cancelOwnedBuysForShutdown({ dependencies, symbol } = {}) {
  const {
    state,
    cancelOwnedBuyOrdersForShutdown,
    reconcileOwnedOrders,
    isStopping,
  } = dependencies
  if (isStopping?.() !== true) {
    return toResult({
      error: createOwnedOrderShutdownError({
        code: "SHUTDOWN_OWNED_BUY_CANCELLATION_REQUIRES_STOPPING_STATE",
        message: "Owned BUY cancellation requires the stopping state",
      }),
    })
  }
  const strategyIds = getOwnedStrategyIdsForShutdown({
    state,
    symbol,
    side: "BUY",
  })
  const failures = []
  for (const strategyId of strategyIds) {
    const failure = await cancelOwnedBuysForStrategy({
      state,
      symbol,
      strategyId,
      cancelOwnedBuyOrdersForShutdown,
      reconcileOwnedOrders,
    })
    if (failure) {
      failures.push(failure)
    }
  }
  if (failures.length > 0) {
    return failureResult({
      errors: failures,
      category: "ORDER_TRANSITION",
      stage: "SHUTDOWN_OWNED_BUY_CANCELLATION",
      retryable: true,
    })
  }
  return toResult({
    data: {
      canceledStrategyIds: strategyIds,
    },
  })
}


export function createOwnedBuyShutdownWorkflow(dependencies = {}) {
  return Object.freeze({
    cancelOwnedBuysForShutdown: (options = {}) => cancelOwnedBuysForShutdown({
      ...options,
      dependencies,
    }),
    reconcileOwnedOrdersForShutdown: (options = {}) => reconcileOwnedOrdersForShutdown({
      ...options,
      dependencies,
    }),
  })
}
