import { normalizeStrategyId, StrategyId } from "../../../../shared/domain/strategy-ids.js"

const UNRESOLVED_BUY_STATUSES = new Set([
  "PENDING",
  "PENDING_SUBMISSION",
  "SUBMISSION_UNKNOWN",
  "UNKNOWN",
  "CANCEL_PENDING",
  "CANCEL_UNKNOWN",
  "OPEN",
  "NEW",
  "PARTIALLY_FILLED",
  "PARTIAL",
])


const UNRESOLVED_SELL_STATUSES = new Set([
  "PENDING",
  "PENDING_SUBMISSION",
  "SUBMISSION_UNKNOWN",
  "UNKNOWN",
  "CANCEL_PENDING",
  "CANCEL_UNKNOWN",
])
function addBlocker({ blockers, reason } = {}) {
  if (typeof reason === "string" && reason.trim() && !blockers.includes(reason)) {
    blockers.push(reason)
  }
}

function getExternalBlockerReason(blocker) {
  if (typeof blocker === "string") {
    return blocker
  }
  return blocker?.reason ?? blocker?.code ?? blocker?.message
}

function addOwnedOrderBlockers({
    state,
    blockers,
    ownedOrders,
    activeOrders,
  }) {
  const hasUnresolvedOwnedBuy = ownedOrders.some((order) =>
    order.side === "BUY" && UNRESOLVED_BUY_STATUSES.has(order.status))
  const hasActiveOwnedBuy = activeOrders.some((order) => order.side === "BUY")
  if (hasUnresolvedOwnedBuy || hasActiveOwnedBuy) {
    addBlocker({
      blockers,
      reason: "OWNED_BUY_ORDER_UNRESOLVED",
    })
  }
  if (ownedOrders.some((order) =>
    order.side === "SELL" && UNRESOLVED_SELL_STATUSES.has(order.status))) {
    addBlocker({
      blockers,
      reason: "OWNED_SELL_ORDER_UNRESOLVED",
    })
  }
  if (ownedOrders.some((order) =>
    state.recoveryManagedCancellationClientOrderIds.has(order.clientOrderId))) {
    addBlocker({
      blockers,
      reason: "RECOVERY_SELL_CANCELLATION_UNRESOLVED",
    })
  }
  if (ownedOrders.some((order) =>
    state.unrequestedTerminalOrderClientIds.has(order.clientOrderId))) {
    addBlocker({
      blockers,
      reason: "UNREQUESTED_TERMINAL_ORDER_UNRECONCILED",
    })
  }
}

function addMarketTransitionBlockers({
    state,
    symbol,
    blockers,
  }) {
  const pendingTransitions = [
    [state.replacementIntents, "ORDER_REPLACEMENT_UNRESOLVED"],
    [state.trailingBuyRepriceIntents, "TRAILING_BUY_TRANSITION_UNRESOLVED"],
    [state.shutdownRecoveryReplanSymbols, "RECOVERY_SELL_REPLAN_UNRESOLVED"],
    [state.completedRecoverySellSymbols, "RECOVERY_SELL_COMPLETION_UNRESOLVED"],
    [state.deferredEvaluations, "DEFERRED_EVALUATION_PENDING"],
  ]
  for (const [symbols, reason] of pendingTransitions) {
    if (symbols.has(symbol)) {
      addBlocker({
        blockers,
        reason,
      })
    }
  }
}

function addMarketPauseBlockers({ state, symbol, blockers }) {
  const isPaused = state.durablePausedMarkets?.has(symbol) ||
    (state.paused?.has(symbol) && !state.recoveryManagedPausedMarkets.has(symbol))
  if (isPaused) {
    addBlocker({
      blockers,
      reason: "STRATEGY_SAFETY_PAUSED",
    })
  }
  if (state.recoveryManagedPausedMarkets.has(symbol)) {
    addBlocker({
      blockers,
      reason: "RECOVERY_MANAGED_MARKET_PAUSED",
    })
  }
}

function getMarketOrderBlockers({ state, symbol, blockers } = {}) {
  const ownedOrders = state.registry.orders.filter((order) => order.market.symbol === symbol)
  const activeOrders = state.registry.getActiveOrders().filter((order) => order.market.symbol === symbol)
  addOwnedOrderBlockers({
    state,
    blockers,
    ownedOrders,
    activeOrders,
  })
  addMarketTransitionBlockers({
    state,
    symbol,
    blockers,
  })
  addMarketPauseBlockers({
    state,
    symbol,
    blockers,
  })
}

function getCoverageBlockers({ coverageResult, symbol, blockers } = {}) {
  if (coverageResult?.ok !== true) {
    addBlocker({ blockers,
      reason: "RECOVERY_SELL_COVERAGE_UNVERIFIED" })
    return
  }

  const requestedSymbols = coverageResult.data?.symbols
  if (Array.isArray(requestedSymbols) && !requestedSymbols.includes(symbol)) {
    addBlocker({ blockers,
      reason: "RECOVERY_SELL_COVERAGE_NOT_CHECKED" })
    return
  }
  if (coverageResult.data?.covered === true) {
    return
  }

  const allFindings = coverageResult.data?.findings
  if (!Array.isArray(allFindings)) {
    addBlocker({ blockers,
      reason: "RECOVERY_SELL_COVERAGE_INCOMPLETE" })
    return
  }

  const findings = allFindings.filter((finding) => finding.symbol === symbol)
  if (findings.length === 0 && (
    !Array.isArray(requestedSymbols) || requestedSymbols.length <= 1
  )) {
    addBlocker({ blockers,
      reason: "RECOVERY_SELL_COVERAGE_INCOMPLETE" })
    return
  }

  for (const finding of findings) {
    addBlocker({
      blockers,
      reason: `RECOVERY_SELL_COVERAGE:${finding.reason}`,
    })
  }
}

function getBuyEvidenceSignatureFromState({ state, symbol } = {}) {
  if (!Array.isArray(state.registry?.orders)) {
    return null
  }
  const evidence = state.registry.orders
    .filter((order) => {
      if (order.side !== "BUY" || order.market?.symbol !== symbol) {
        return false
      }
      const ownership = state.registry.getOwnership?.({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      })
      return typeof ownership?.strategyId !== "string" ||
        normalizeStrategyId({ strategyId: ownership.strategyId }) ===
          normalizeStrategyId({ strategyId: StrategyId.COIN_GRABBER })
    })
    .map((order) => [
      order.clientOrderId ?? null,
      order.brokerOrderId ?? null,
      order.executedQuantity?.amount ?? order.executedQuantity ?? null,
    ])
    .sort((...orders) => {
      const [left, right] = orders
      return String(left[0]).localeCompare(String(right[0]))
    })
  return JSON.stringify(evidence)
}

function addLateMarketPriceCoverageBlocker({
  state,
  symbol,
  coverageResult,
  blockers,
} = {}) {
  const marketPriceEventIds = coverageResult?.data?.marketPriceEventIds
  if (!marketPriceEventIds || !Object.hasOwn(marketPriceEventIds, symbol)) {
    return
  }
  const expectedEventId = marketPriceEventIds[symbol]
  const currentEventId = state.marketPriceEventIds?.get(symbol) ?? null
  if (currentEventId === expectedEventId) {
    return
  }
  addBlocker({
    blockers,
    reason: "LATE_MARKET_PRICE_INVALIDATED_RECOVERY_COVERAGE",
  })
}
function addRecoveryCoverageEvidenceBlockers({
  state,
  symbol,
  coverageResult,
  blockers,
} = {}) {
  getCoverageBlockers({
    coverageResult,
    symbol,
    blockers,
  })
  const expectedBuyEvidenceSignature = coverageResult?.data?.buyEvidenceSignature
  if (typeof expectedBuyEvidenceSignature === "string" &&
      getBuyEvidenceSignatureFromState({
        state,
        symbol,
      }) !== expectedBuyEvidenceSignature) {
    addBlocker({
      blockers,
      reason: "LATE_BUY_FILL_INVALIDATED_RECOVERY_COVERAGE",
    })
  }
  addLateMarketPriceCoverageBlocker({
    state,
    symbol,
    coverageResult,
    blockers,
  })
}
function getMarketSafetyBlockers({
  state,
  symbol,
  reconciliationComplete,
  journalDurable,
  coverageResult,
  externalBlockers,
} = {}) {
  const blockers = []

  if (state.shutdownBuyGate !== true) {
    addBlocker({
      blockers,
      reason: "CONSERVATIVE_BUY_GATE_INACTIVE",
    })
  }
  if (reconciliationComplete !== true) {
    addBlocker({
      blockers,
      reason: "ORDER_OR_FILL_RECONCILIATION_INCOMPLETE",
    })
  }
  if (journalDurable !== true) {
    addBlocker({
      blockers,
      reason: "JOURNAL_NOT_DURABLE",
    })
  }

  addRecoveryCoverageEvidenceBlockers({
    state,
    symbol,
    coverageResult,
    blockers,
  })
  getMarketOrderBlockers({
    state,
    symbol,
    blockers,
  })

  for (const blocker of externalBlockers ?? []) {
    addBlocker({
      blockers,
      reason: getExternalBlockerReason(blocker),
    })
  }

  return blockers
}

function getEnabledSymbols({ pairs } = {}) {
  return Object.entries(pairs)
    .filter(([, pairConfig]) => pairConfig.enabled === true)
    .map(([symbol]) => symbol)
}

function createInitialSafetyMarkers({ pairs } = {}) {
  return new Map(getEnabledSymbols({ pairs }).map((symbol) => [
    symbol,
    {
      status: "UNSAFE",
      blockers: ["SHUTDOWN_NOT_REQUESTED"],
      revision: 0,
    },
  ]))
}

function createSafetySnapshot({ state, pairs } = {}) {
  return Object.freeze({
    revision: state.shutdownSafetyRevision,
    markets: Object.freeze(getEnabledSymbols({ pairs }).map((symbol) => {
      const marker = state.shutdownSafetyBySymbol.get(symbol)
      const blockers = marker?.blockers ?? ["SHUTDOWN_SAFETY_NOT_PROVEN"]

      return Object.freeze({
        symbol,
        enabled: pairs[symbol]?.enabled === true,
        status: marker?.status ?? "UNSAFE",
        blockers: Object.freeze([...blockers]),
        revision: marker?.revision ?? 0,
      })
    })),
  })
}

function createShutdownSafetyRevision({ state, pairs, enabledSymbols } = {}) {
  const notifyRevision = () => {
    state.shutdownSafetyRevision += 1
    return state.shutdownSafetyRevision
  }

  const invalidateShutdownSafety = ({
    symbol,
    symbols: requestedSymbols,
    reason = "NEW_ORDER_EVIDENCE",
  } = {}) => {
    let symbols = enabledSymbols
    if (typeof symbol === "string") {
      symbols = [symbol]
    } else if (Array.isArray(requestedSymbols)) {
      symbols = requestedSymbols
    }

    const revision = notifyRevision()
    for (const targetSymbol of symbols) {
      if (!Object.hasOwn(pairs, targetSymbol)) {
        continue
      }
      state.shutdownSafetyBySymbol.set(targetSymbol, {
        status: "UNSAFE",
        blockers: [reason],
        revision,
      })
    }
    return revision
  }

  return {
    notifyRevision,
    invalidateShutdownSafety,
  }
}

function createShutdownSafetyAuditor({ state, pairs, enabledSymbols, runTransition, notifyRevision } = {}) {
  return ({ symbol, reconciliationComplete = false, journalDurable = false, coverageResult, externalBlockers = [] } = {}) =>
    runTransition({
      task: async () => {
        const symbols = typeof symbol === "string" ? [symbol] : enabledSymbols
        if (symbols.some((targetSymbol) => !enabledSymbols.includes(targetSymbol))) {
          return {
            ok: false,
            errors: [new Error("Conservative shutdown audit received an unknown market")],
          }
        }

        for (const targetSymbol of symbols) {
          const blockers = getMarketSafetyBlockers({
            state,
            symbol: targetSymbol,
            reconciliationComplete,
            journalDurable,
            coverageResult,
            externalBlockers,
          })
          const revision = notifyRevision()
          const status = blockers.length === 0 ? "SAFE_TO_SHUTDOWN" : "UNSAFE"
          state.shutdownSafetyBySymbol.set(targetSymbol, {
            status,
            blockers,
            revision,
          })
        }

        return {
          ok: true,
          data: createSafetySnapshot({
            state,
            pairs,
          }),
        }
      },
    })
}

export function createConservativeShutdownSafety({ state, pairs, runTransition } = {}) {
  const enabledSymbols = getEnabledSymbols({ pairs })
  state.shutdownSafetyBySymbol = createInitialSafetyMarkers({ pairs })
  state.shutdownSafetyRevision = 0
  state.shutdownBuyGate = false

  const { notifyRevision, invalidateShutdownSafety } = createShutdownSafetyRevision({
    state,
    pairs,
    enabledSymbols,
  })
  state.invalidateShutdownSafety = invalidateShutdownSafety
  const auditShutdownSafetyTransition = createShutdownSafetyAuditor({
    state,
    pairs,
    enabledSymbols,
    runTransition,
    notifyRevision,
  })
  let shutdownGatePromise = Promise.resolve({ ok: true })
  const beginShutdown = () => {
    if (state.shutdownBuyGate === true) {
      return { ok: true }
    }
    state.shutdownBuyGate = true
    shutdownGatePromise = runTransition({
      task: async () => {
        state.deferredEvaluations.clear()
        invalidateShutdownSafety({ reason: "SHUTDOWN_SAFETY_NOT_PROVEN" })
        return { ok: true }
      },
    })
    return { ok: true }
  }
  const waitForShutdownGate = async () => {
    const result = await shutdownGatePromise
    if (result?.ok === false) {
      throw result.errors?.[0] ?? new Error("Conservative shutdown gate transition failed")
    }
    return result
  }
  const auditShutdownSafety = async (input) => {
    await waitForShutdownGate()
    return auditShutdownSafetyTransition(input)
  }

  return Object.freeze({
    beginShutdown,
    waitForShutdownGate,
    auditShutdownSafety,
    invalidateShutdownSafety,
    getShutdownSafetySnapshot: () => createSafetySnapshot({
      state,
      pairs,
    }),
  })
}
