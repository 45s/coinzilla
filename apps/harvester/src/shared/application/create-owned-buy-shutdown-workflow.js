import { toResult } from "@coinzilla/utils"
import { failureResult } from "../../use-cases/recovery-failure.js"
import { normalizeStrategyId } from "../domain/strategy-ids.js"

function createOwnedOrderShutdownError({ code,
  message } = {}) {
  return Object.assign(new Error(message), { code })
}

const TERMINAL_BUY_ORDER_STATUSES = new Set(["FILLED", "CANCELED", "EXPIRED", "REJECTED"])
const OWNED_BUY_SHUTDOWN_MAX_ATTEMPTS = 3

function getOwnedStrategyIdsForShutdown({ state,
  symbol,
  side,
  strategyId } = {}) {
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
    if (typeof ownership?.strategyId !== "string") {
      continue
    }
    if (strategyId !== undefined &&
        normalizeStrategyId({ strategyId: ownership.strategyId }) !==
          normalizeStrategyId({ strategyId })) {
      continue
    }
    strategyIds.add(ownership.strategyId)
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
    return typeof ownership?.strategyId === "string" &&
      normalizeStrategyId({ strategyId: ownership.strategyId }) ===
        normalizeStrategyId({ strategyId })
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


const OWNED_ORDER_SHUTDOWN_RECONCILIATION_MAX_ATTEMPTS = 3

function getUnresolvedOrdersForStrategy({ state, strategyId, symbol } = {}) {
  return state.registry.orders.filter((order) => {
    if (order.side !== "BUY" ||
        TERMINAL_BUY_ORDER_STATUSES.has(order.status) ||
        (symbol !== undefined && order.market?.symbol !== symbol)) {
      return false
    }
    return state.registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })?.strategyId === strategyId
  })
}

function snapshotUnresolvedOrdersForStrategy({ orders, strategyId, symbol } = {}) {
  return snapshotOwnedBuyOrders({
    orders,
    strategyId,
    symbol,
  })
}

function createOwnedOrderReconciliationFailure({ strategyId, unresolvedOrders, attempts } = {}) {
  const error = createOwnedOrderShutdownError({
    code: "SHUTDOWN_OWNED_ORDER_RECONCILIATION_UNRESOLVED",
    message: `Owned BUY orders for strategy ${strategyId} remained unresolved after ${attempts.length} bounded reconciliation attempt(s): ${JSON.stringify(unresolvedOrders)}; canonical reconciliation attempts: ${JSON.stringify(attempts)}`,
  })
  error.unresolvedOrders = Object.freeze(unresolvedOrders)
  error.reconciliationAttempts = Object.freeze(attempts)
  return error
}

function recordOwnedOrderReconciliationAttempt({ attempts, attempt, result, unresolvedOrders } = {}) {
  attempts.push({
    attempt,
    ok: result?.ok === true,
    error: result?.errors?.[0]?.message ?? null,
    errorCode: result?.errors?.[0]?.code ?? null,
    unresolvedClientOrderIds: unresolvedOrders.map((order) => order.clientOrderId),
  })
}

function isOwnedStrategyReconciled({
  result,
  unresolvedOrders,
} = {}) {
  return result?.ok === true && unresolvedOrders.length === 0
}

async function reconcileOwnedStrategyForShutdown({
  state,
  reconcileOwnedOrders,
  strategyId,
  symbol,
} = {}) {
  const attempts = []
  let unresolvedOrders = getUnresolvedOrdersForStrategy({
    state,
    strategyId,
    symbol,
  })
  for (let attempt = 1; attempt <= OWNED_ORDER_SHUTDOWN_RECONCILIATION_MAX_ATTEMPTS; attempt += 1) {
    const result = await invokeOwnedBuyShutdownOperation({
      operation: reconcileOwnedOrders,
      input: {
        ...(symbol === undefined ? {} : { symbol }),
        strategyId,
        activeOnly: true,
        recoveryMode: true,
      },
    })
    unresolvedOrders = getUnresolvedOrdersForStrategy({
      state,
      strategyId,
      symbol,
    })
    recordOwnedOrderReconciliationAttempt({
      attempts,
      attempt,
      result,
      unresolvedOrders,
    })
    if (isOwnedStrategyReconciled({
      result,
      unresolvedOrders,
    })) {
      return undefined
    }
  }
  return createOwnedOrderReconciliationFailure({
    strategyId,
    unresolvedOrders: snapshotUnresolvedOrdersForStrategy({
      orders: unresolvedOrders,
      strategyId,
      symbol,
    }),
    attempts,
  })
}

async function reconcileOwnedOrdersForShutdown({ dependencies, symbol, strategyId } = {}) {
  const { state, reconcileOwnedOrders, isStopping } = dependencies
  if (isStopping?.() !== true) {
    return toResult({
      error: createOwnedOrderShutdownError({
        code: "SHUTDOWN_ORDER_RECONCILIATION_REQUIRES_STOPPING_STATE",
        message: "Owned-order reconciliation requires the stopping state",
      }),
    })
  }
  // Reconcile non-terminal BUY owners only. Recovery SELL state is reconciled
  // and proven by its owning strategy participant; terminal history is never replayed.
  const strategyIds = getOwnedStrategyIdsForShutdown({
    state,
    symbol,
    side: "BUY",
    strategyId,
  })
  const failures = []
  for (const ownerStrategyId of strategyIds) {
    const failure = await reconcileOwnedStrategyForShutdown({
      state,
      reconcileOwnedOrders,
      strategyId: ownerStrategyId,
      symbol,
    })
    if (failure) {
      failures.push(failure)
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
  return toResult({
    data: {
      reconciledStrategyIds: strategyIds,
    },
  })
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



async function reconcileAfterOwnedBuyCancellation({
  state,
  symbol,
  strategyId,
  cancellationInput,
  reconcileOwnedOrders,
  attempts,
} = {}) {
  const reconciliation = await invokeOwnedBuyShutdownOperation({
    operation: reconcileOwnedOrders,
    input: {
      ...cancellationInput,
      activeOnly: true,
      recoveryMode: true,
    },
  })
  const lastAttempt = attempts[attempts.length - 1]
  lastAttempt.reconciliationOk = reconciliation?.ok === true
  lastAttempt.reconciliationError = reconciliation?.errors?.[0]?.message ?? null
  lastAttempt.reconciliationErrorCode = reconciliation?.errors?.[0]?.code ?? null
  const unresolvedOrders = getUnresolvedOwnedBuysForShutdown({
    state,
    symbol,
    strategyId,
  })
  return {
    terminal: reconciliation?.ok === true && unresolvedOrders.length === 0,
    unresolvedOrders,
  }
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
  const unresolvedOrders = getUnresolvedOwnedBuysForShutdown({
    state,
    symbol,
    strategyId,
  })
  if (hasTerminalOwnedBuyCancellation({
    cancellation,
    unresolvedOrders,
  })) {
    return {
      terminal: true,
      unresolvedOrders,
    }
  }

  return reconcileAfterOwnedBuyCancellation({
    state,
    symbol,
    strategyId,
    cancellationInput,
    reconcileOwnedOrders,
    attempts,
  })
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
    const { unresolvedOrders: nextUnresolvedOrders } = result
    unresolvedOrders = nextUnresolvedOrders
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

async function cancelOwnedBuysForShutdown({ dependencies, symbol, strategyId } = {}) {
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
    strategyId,
  })
  const failures = []
  for (const ownerStrategyId of strategyIds) {
    const failure = await cancelOwnedBuysForStrategy({
      state,
      symbol,
      strategyId: ownerStrategyId,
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
