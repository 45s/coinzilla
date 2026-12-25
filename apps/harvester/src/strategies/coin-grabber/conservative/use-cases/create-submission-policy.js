import { compareDecimal } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"

import { createConservativeStrategyError, CONSERVATIVE_STRATEGY_ERROR_CODES } from "../domain/strategy-error.js"
function defer({ symbol, reason, explanation, details = {} } = {}) {
  if (typeof explanation !== "string" || !explanation.startsWith("REASON: ")) {
    throw createConservativeStrategyError({ code: CONSERVATIVE_STRATEGY_ERROR_CODES.SUBMISSION_BLOCKER_EXPLANATION_MISSING, message: "A Conservative submission blocker requires a human-readable REASON explanation." })
  }
  return {
    allowed: false,
    reason,
    explanation,
    details: {
      symbol,
      ...details,
    },
  }
}

function getConservativeRecoverySellReservationBlocker({
  symbol,
  order,
  purpose,
  state,
} = {}) {
  const registry = state?.registry
  if (order.side !== "SELL" || purpose !== "RECOVERY_SELL" ||
      typeof registry?.getActiveOrders !== "function" ||
      typeof registry.getOwnership !== "function") {
    return null
  }
  // Conservative has one Position per strategy/market. An active owned SELL
  // still reserves that market if its persisted Position ID is stale or absent.
  const activeOrder = registry.getActiveOrders({
    marketId: order.market.id,
  }).find((candidate) => {
    if (candidate.side !== "SELL" || candidate.clientOrderId === order.clientOrderId) {
      return false
    }
    const ownership = registry.getOwnership({
      clientOrderId: candidate.clientOrderId,
      brokerOrderId: candidate.brokerOrderId,
      marketId: candidate.market.id,
    })
    return ownership?.strategyId === StrategyId.COIN_GRABBER
  })
  if (!activeOrder) {
    return null
  }
  return defer({
    symbol,
    reason: "RECOVERY_SELL_ALREADY_ACTIVE",
    explanation: `REASON: Conservative recovery SELL skipped because another Conservative-owned recovery SELL is already active for this market (clientOrderId=${activeOrder.clientOrderId}, status=${activeOrder.status}).`,
    details: {
      existingClientOrderId: activeOrder.clientOrderId,
      existingStatus: activeOrder.status,
    },
  })
}

function isConservativeBuyAdmissionCandidate({ order, purpose, ownership } = {}) {
  return order.side === "BUY" &&
    purpose !== "RECOVERY_BUY" &&
    ownership?.strategyId !== StrategyId.LEGACY_POSITION_REDUCER
}

function readConservativeRecoveryAdmissionSnapshot({ dependencies, order, symbol } = {}) {
  if (typeof dependencies.getPortfolio !== "function" ||
      typeof dependencies.getRecoveryLedger !== "function") {
    return { ok: false }
  }
  try {
    const portfolio = dependencies.getPortfolio()
    if (typeof portfolio?.getPosition !== "function") {
      return { ok: false }
    }
    return {
      ok: true,
      position: portfolio.getPosition({
        marketId: order.market.id,
        symbol,
        strategyId: StrategyId.COIN_GRABBER,
      }),
      recoveryLedger: dependencies.getRecoveryLedger({
        marketId: order.market.id,
      }),
    }
  } catch {
    return { ok: false }
  }
}

function hasUnresolvedConservativeRecoveryCycle({ position, recoveryLedger } = {}) {
  const activeQuantity = position?.quantity?.amount ?? "0"
  const positionSpent = position?.spent?.amount ?? "0"
  const ledgerBuyCost = recoveryLedger?.buyCost ?? "0"
  const netSellProceeds = recoveryLedger?.netSellProceeds ?? "0"
  return compareDecimal({
    left: activeQuantity,
    right: "0",
  }) > 0 || compareDecimal({
    left: positionSpent,
    right: "0",
  }) > 0 || compareDecimal({
    left: ledgerBuyCost,
    right: "0",
  }) > 0 || compareDecimal({
    left: netSellProceeds,
    right: "0",
  }) > 0
}

function getActiveConservativeRecoverySell({ state, order } = {}) {
  const registry = state?.registry
  if (typeof registry?.getActiveOrders !== "function" ||
      typeof registry.getOwnership !== "function") {
    return null
  }
  return registry.getActiveOrders({
    marketId: order.market.id,
  }).find((candidate) => {
    if (candidate.side !== "SELL") {
      return false
    }
    const ownership = registry.getOwnership({
      clientOrderId: candidate.clientOrderId,
      brokerOrderId: candidate.brokerOrderId,
      marketId: candidate.market.id,
    })
    return ownership?.strategyId === StrategyId.COIN_GRABBER
  }) ?? null
}

function getConservativeRecoveryActiveSellBlocker({ state, order, symbol } = {}) {
  const activeRecoverySell = getActiveConservativeRecoverySell({
    state,
    order,
  })
  if (!activeRecoverySell) {
    return null
  }
  return defer({
    symbol,
    reason: "CONSERVATIVE_RECOVERY_CYCLE_ACTIVE",
    explanation: `REASON: Conservative BUY skipped because a recovery SELL is still active for this market (clientOrderId=${activeRecoverySell.clientOrderId}, status=${activeRecoverySell.status}); the previous recovery cycle is not complete.`,
    details: {
      activeRecoverySellClientOrderId: activeRecoverySell.clientOrderId,
      activeRecoverySellStatus: activeRecoverySell.status,
    },
  })
}

function createConservativeRecoveryStateUnavailableBlocker({ symbol, invalidAccounting = false } = {}) {
  const explanation = invalidAccounting
    ? "REASON: Conservative BUY skipped because recovery position or ledger accounting contains invalid values; the strategy cannot prove that the previous recovery cycle is complete."
    : "REASON: Conservative BUY skipped because recovery position or ledger state could not be read; the strategy cannot prove that the previous recovery cycle is complete."
  return defer({
    symbol,
    reason: "CONSERVATIVE_RECOVERY_STATE_UNAVAILABLE",
    explanation,
  })
}

function resolveConservativeRecoveryCycleState(snapshot) {
  try {
    return {
      ok: true,
      unresolved: hasUnresolvedConservativeRecoveryCycle(snapshot),
    }
  } catch {
    return { ok: false }
  }
}

function createConservativeRecoveryCycleActiveBlocker({ snapshot, symbol } = {}) {
  const activeQuantity = snapshot.position?.quantity?.amount ?? "0"
  const positionSpent = snapshot.position?.spent?.amount ?? "0"
  const ledgerBuyCost = snapshot.recoveryLedger?.buyCost ?? "0"
  const netSellProceeds = snapshot.recoveryLedger?.netSellProceeds ?? "0"
  return defer({
    symbol,
    reason: "CONSERVATIVE_RECOVERY_CYCLE_ACTIVE",
    explanation: `REASON: Conservative BUY skipped because recovery accounting still contains unresolved inventory or basis (activeQuantity=${activeQuantity}, positionSpent=${positionSpent}, ledgerBuyCost=${ledgerBuyCost}, netSellProceeds=${netSellProceeds}); the previous recovery cycle is not complete.`,
    details: {
      ...(snapshot.position?.positionId ? { positionId: snapshot.position.positionId } : {}),
      activeQuantity,
      positionSpent,
      netSellProceeds,
    },
  })
}

function getConservativeRecoveryAccountingBlocker({ dependencies, order, symbol } = {}) {
  const snapshot = readConservativeRecoveryAdmissionSnapshot({
    dependencies,
    order,
    symbol,
  })
  if (!snapshot.ok) {
    return createConservativeRecoveryStateUnavailableBlocker({ symbol })
  }
  const cycleState = resolveConservativeRecoveryCycleState(snapshot)
  if (!cycleState.ok) {
    return createConservativeRecoveryStateUnavailableBlocker({
      symbol,
      invalidAccounting: true,
    })
  }
  if (!cycleState.unresolved) {
    return null
  }
  return createConservativeRecoveryCycleActiveBlocker({
    snapshot,
    symbol,
  })
}

function getConservativeRecoveryCycleBuyBlocker(context = {}) {
  const {
    symbol,
    order,
    purpose,
    ownership,
    dependencies,
    state,
  } = context
  if (!isConservativeBuyAdmissionCandidate({
    order,
    purpose,
    ownership,
  })) {
    return null
  }
  return getConservativeRecoveryActiveSellBlocker({
    state,
    order,
    symbol,
  }) ?? getConservativeRecoveryAccountingBlocker({
    dependencies,
    order,
    symbol,
  })
}


function getConservativeShutdownSubmissionBlocker({
  dependencies,
  order,
  symbol,
  shutdownRecoverySubmission,
} = {}) {
  if (dependencies.state.shutdownBuyGate !== true) {
    return null
  }
  if (order.side === "BUY") {
    return defer({
      symbol,
      reason: "CONSERVATIVE_SHUTDOWN_BUY_GATE_ACTIVE",
      explanation: "REASON: Conservative BUY blocked because the shutdown BUY-admission gate is active; only authorized recovery SELL submissions are permitted during shutdown.",
    })
  }
  if (!shutdownRecoverySubmission) {
    return defer({
      symbol,
      reason: "CONSERVATIVE_SHUTDOWN_RECOVERY_SELL_ONLY",
      explanation: "REASON: Conservative SELL blocked during shutdown because this order is not an authorized recovery SELL for the Conservative strategy.",
    })
  }
  return null
}

export function createConservativeSubmissionPolicy() {
  return Object.freeze({
    isRecoverySell({ order, purpose } = {}) {
      return order?.side === "SELL" && purpose === "RECOVERY_SELL"
    },
    getShutdownSubmissionBlocker: getConservativeShutdownSubmissionBlocker,
    getStateBlocker(context = {}) {
      return getConservativeRecoveryCycleBuyBlocker(context) ??
        getConservativeRecoverySellReservationBlocker(context)
    },
  })
}
