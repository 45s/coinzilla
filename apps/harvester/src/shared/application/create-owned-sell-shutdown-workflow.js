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

async function cancelOwnedRecoverySellsForShutdownSymbol({ dependencies,
  symbol } = {}) {
  const {
    state,
    getCurrentMarketMetadata,
    cancelAndReconcileRecoverySells,
    reconcileOwnedOrders,
    runTransition,
  } = dependencies
  const attempts = []
  let unresolvedOrders = getUnresolvedOwnedSellOrders({ state,
    symbol })
  let lastObservedOrders = unresolvedOrders.map((order) =>
    snapshotOwnedSellOrder({ state,
      order,
      symbol }))
  if (unresolvedOrders.length === 0) {
    return { ok: true,
      data: { symbol,
      processedOrders: 0,
      attempts } }
  }
  let metadata
  try {
    metadata = getCurrentMarketMetadata({ symbol })
  } catch (error) {
    metadata = undefined
    attempts.push({ operation: "getCurrentMarketMetadata",
      error: error?.message ?? String(error) })
  }
  const marketId = unresolvedOrders.find((order) =>
    typeof order.market?.id === "string" && order.market.id.trim())?.market.id ??
    metadata?.market?.id
  if (!marketId) {
    return {
      ok: false,
      error: createOwnedSellShutdownFailure({
        symbol,
        unresolvedOrders: lastObservedOrders,
        attempts,
      }),
    }
  }
  if (typeof cancelAndReconcileRecoverySells !== "function" ||
      typeof reconcileOwnedOrders !== "function" ||
      typeof runTransition !== "function") {
    return {
      ok: false,
      error: createOwnedSellShutdownFailure({
        symbol,
        unresolvedOrders: lastObservedOrders,
        attempts: [{
          operation: "cancellationPortsUnavailable",
          reason: "OWNED_SELL_CANCELLATION_UNAVAILABLE",
        }],
      }),
    }
  }

  const failures = []
  const unownedOrders = unresolvedOrders.filter((order) => {
    const ownership = state.registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    return typeof ownership?.strategyId !== "string"
  })
  if (unownedOrders.length > 0) {
    failures.push(createOwnedSellShutdownFailure({
      symbol,
      unresolvedOrders: unownedOrders.map((order) =>
        snapshotOwnedSellOrder({ state,
          order,
          symbol })),
      attempts: [{
        operation: "ownershipResolution",
        reason: "ORDER_OWNERSHIP_UNPROVEN",
      }],
    }))
  }

  const scopes = getOwnedSellCancellationScopes({ state,
    symbol })
  let processedOrders = 0
  for (const scope of scopes) {
    let terminalityProven = false
    let lastScopeOrders = getUnresolvedOwnedSellOrders({
      state,
      symbol,
      strategyId: scope.strategyId,
      positionId: scope.positionId,
      cycleId: scope.cycleId,
    }).map((order) => snapshotOwnedSellOrder({ state,
      order,
      symbol }))
    for (let attempt = 1; attempt <= SHUTDOWN_SELL_CANCELLATION_MAX_ATTEMPTS; attempt += 1) {
      unresolvedOrders = getUnresolvedOwnedSellOrders({
        state,
        symbol,
        strategyId: scope.strategyId,
        positionId: scope.positionId,
        cycleId: scope.cycleId,
      })
      if (unresolvedOrders.length === 0) {
        let reconciliation
        try {
          reconciliation = await reconcileOwnedOrders({
            symbol,
            strategyId: scope.strategyId,
            recoveryMode: true,
          })
        } catch (error) {
          reconciliation = { ok: false,
            errors: [error] }
        }
        attempts.push({
          attempt,
          strategyId: scope.strategyId,
          operation: "authoritativeReconciliation",
          ok: reconciliation?.ok === true,
          error: reconciliation?.errors?.[0]?.message ?? null,
        })
        terminalityProven = reconciliation?.ok === true &&
          getUnresolvedOwnedSellOrders({
            state,
            symbol,
            strategyId: scope.strategyId,
            positionId: scope.positionId,
            cycleId: scope.cycleId,
          }).length === 0
        if (terminalityProven) {
          break
        }
        continue
      }
      const activeOrders = unresolvedOrders.filter((order) =>
        ["OPEN", "NEW", "PARTIALLY_FILLED", "PARTIAL"].includes(order.status))
      let cancellation
      if (activeOrders.length > 0) {
        try {
          cancellation = await runTransition({
            task: () => cancelAndReconcileRecoverySells({
              symbol,
              marketId,
              strategyId: scope.strategyId,
              positionId: scope.positionId,
              cycleId: scope.cycleId,
            }),
          })
        } catch (error) {
          cancellation = { ok: false,
            errors: [error] }
        }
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
        processedOrders += cancellation?.ok === true && cancellation.data?.deferred !== true
          ? activeOrders.length
          : 0
        unresolvedOrders = getUnresolvedOwnedSellOrders({
          state,
          symbol,
          strategyId: scope.strategyId,
          positionId: scope.positionId,
          cycleId: scope.cycleId,
        })
        if (cancellation?.ok === true &&
            cancellation.data?.deferred !== true &&
            unresolvedOrders.length === 0) {
          terminalityProven = true
          break
        }
      } else {
        attempts.push({
          attempt,
          strategyId: scope.strategyId,
          positionId: scope.positionId ?? null,
          cycleId: scope.cycleId ?? null,
          operation: "authoritativeReconciliation",
          ok: false,
          reason: "NO_AUTHORITATIVE_ACTIVE_SELL_STATE",
          unresolvedClientOrderIds: unresolvedOrders.map((order) => order.clientOrderId),
        })
      }

      let reconciliation
      try {
        reconciliation = await reconcileOwnedOrders({
          symbol,
          strategyId: scope.strategyId,
          recoveryMode: true,
        })
      } catch (error) {
        reconciliation = { ok: false,
          errors: [error] }
      }
      attempts[attempts.length - 1].reconciliationOk = reconciliation?.ok === true
      attempts[attempts.length - 1].reconciliationError =
        reconciliation?.errors?.[0]?.message ?? null
      unresolvedOrders = getUnresolvedOwnedSellOrders({
        state,
        symbol,
        strategyId: scope.strategyId,
        positionId: scope.positionId,
        cycleId: scope.cycleId,
      })
      if (reconciliation?.ok === true && unresolvedOrders.length === 0) {
        terminalityProven = true
        break
      }
      if (unresolvedOrders.length > 0) {
        lastScopeOrders = unresolvedOrders.map((order) =>
          snapshotOwnedSellOrder({ state,
            order,
            symbol }))
      }
    }
    unresolvedOrders = getUnresolvedOwnedSellOrders({
      state,
      symbol,
      strategyId: scope.strategyId,
      positionId: scope.positionId,
      cycleId: scope.cycleId,
    })
    if (!terminalityProven) {
      const reportOrders = unresolvedOrders.length > 0
        ? unresolvedOrders.map((order) => snapshotOwnedSellOrder({ state,
          order,
          symbol }))
        : lastScopeOrders
      failures.push(createOwnedSellShutdownFailure({
        symbol,
        unresolvedOrders: reportOrders,
        attempts,
      }))
    }
  }

  const remaining = getUnresolvedOwnedSellOrders({ state,
    symbol })
  if (remaining.length > 0 && failures.length === 0) {
    failures.push(createOwnedSellShutdownFailure({
      symbol,
      unresolvedOrders: remaining.map((order) =>
        snapshotOwnedSellOrder({ state,
          order,
          symbol })),
      attempts,
    }))
  }
  if (failures.length > 0) {
    return { ok: false,
      error: failures[0] }
  }
  return { ok: true,
    data: { symbol,
    processedOrders,
    attempts } }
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
