import { toResult } from "@coinzilla/utils"
import { failureResult } from "../../../../use-cases/recovery-failure.js"
import {
  shutdownRecoveryError,
  assessShutdownRecoverySellCoverage,
  isShutdownRecoveryInputUnavailable,
  cancelStaleShutdownRecoverySells,
} from "./shutdown-recovery-sell-coverage.js"
import { auditShutdownRecoverySellCoverage } from "./shutdown-recovery-sell-coverage-audit.js"
function hasPendingRecoveryManagedCancellation({ state, symbol }) {
  return [...(state.recoveryManagedCancellationClientOrderIds ?? [])].some((clientOrderId) =>
    state.registry.getOrder({ clientOrderId })?.market.symbol === symbol)
}

function isRecoverableManagedPause({ state, symbol }) {
  return state.recoveryManagedPausedMarkets?.has(symbol) === true &&
    state.durablePausedMarkets?.has(symbol) !== true &&
    state.operatorPausedMarkets?.has(symbol) !== true &&
    state.replacementIntents?.has(symbol) !== true &&
    state.trailingBuyRepriceIntents?.has(symbol) !== true &&
    state.safetyHaltRequired !== true &&
    state.accountingFailed !== true &&
    state.requiresReconciliation !== true &&
    !hasPendingRecoveryManagedCancellation({
      state,
      symbol,
    })
}

function getShutdownRecoveryReplacementBlocker({ dependencies, symbol } = {}) {
  const { state } = dependencies
  const strategyPauseBlocksReplacement = state.paused.has(symbol) &&
    !isRecoverableManagedPause({
      state,
      symbol,
    })
  const ownershipBlocksReplacement = dependencies.hasBlockingOpenOrdersForSymbol({
    symbol,
  })
  if (!strategyPauseBlocksReplacement && !ownershipBlocksReplacement) {
    return null
  }
  return shutdownRecoveryError({
    code: "SHUTDOWN_RECOVERY_REPLACEMENT_BLOCKED",
    message: `Shutdown recovery SELL replacement is blocked for ${symbol}`,
    context: {
      symbol,
      operation: "submit-recovery-sell-replacement",
    },
  })
}

function getShutdownRecoveryReplacementDeferredFailure({ replacement, symbol } = {}) {
  if (replacement.data?.deferred !== true) {return null}
  const reason = typeof replacement.data.reason === "string" ? replacement.data.reason : "UNKNOWN"
  return shutdownRecoveryError({
    code: "SHUTDOWN_RECOVERY_REPLACEMENT_DEFERRED",
    message: `Shutdown recovery SELL replacement was deferred for ${symbol}: ${reason}`,
    context: {
      symbol,
      operation: "submit-recovery-sell-replacement",
      reason,
    },
  })
}

function getShutdownRecoveryReplacementSkippedFailure({ replacement, symbol } = {}) {
  if (replacement.data?.skipped !== true) {return null}
  const reason = typeof replacement.data.reason === "string" ? replacement.data.reason : "UNKNOWN"
  return shutdownRecoveryError({
    code: "SHUTDOWN_RECOVERY_REPLACEMENT_SKIPPED",
    message: `Shutdown recovery SELL replacement was skipped for ${symbol}: ${reason}`,
    context: {
      symbol,
      operation: "submit-recovery-sell-replacement",
      reason,
    },
  })
}

function getReplacementDeferredReasons(replacement) {
  return replacement.data?.deferredActions
    ?.map((action) => action.reason)
    .filter(Boolean)
    .join(", ")
}

function createReplacementDecisionSummary(decision) {
  if (!decision) {
    return null
  }
  return {
    action: decision.action,
    reasonCode: decision.reasonCode,
    reason: decision.reason,
    actions: decision.actions?.map(({ side, quantity, price, reason: actionReason }) => ({
      side,
      quantity,
      price,
      reason: actionReason,
    })),
    inventoryDisposition: decision.inventoryDisposition,
  }
}

function createReplacementFailureContext({ decision, replacement, symbol } = {}) {
  return {
    symbol,
    operation: "submit-recovery-sell-replacement",
    decisionAction: typeof decision?.action === "string" ? decision.action : null,
    decisionReasonCode: typeof decision?.reasonCode === "string" ? decision.reasonCode : null,
    decisionReason: typeof decision?.reason === "string" ? decision.reason : null,
    inventoryDispositionJson: decision?.inventoryDisposition === undefined
      ? null
      : JSON.stringify(decision.inventoryDisposition),
    deferredActionsJson: JSON.stringify(replacement.data?.deferredActions ?? []),
  }
}

function getShutdownRecoveryReplacementNotSubmittedFailure({ replacement, symbol } = {}) {
  const submittedSell = replacement.data?.submittedOrders?.some((order) => order.side === "SELL") === true
  if (submittedSell) {
    return null
  }
  const decision = replacement.data?.decision
  const deferredReasons = getReplacementDeferredReasons(replacement)
  const decisionSummary = createReplacementDecisionSummary(decision)
  const reason = decision?.reason || deferredReasons || "NO_SELL_SUBMITTED"
  return shutdownRecoveryError({
    code: "SHUTDOWN_RECOVERY_REPLACEMENT_NOT_SUBMITTED",
    message: `Shutdown recovery SELL replacement was not submitted for ${symbol}: ${reason}. Decision: ${JSON.stringify(decisionSummary)}. Deferred actions: ${JSON.stringify(replacement.data?.deferredActions ?? [])}`,
    context: createReplacementFailureContext({
      decision,
      replacement,
      symbol,
    }),
  })
}

function getShutdownRecoveryReplacementFailure({ replacement, symbol } = {}) {
  if (!replacement?.ok) {
    return replacement?.errors?.[0] ?? shutdownRecoveryError({
      code: "SHUTDOWN_RECOVERY_REPLACEMENT_FAILED",
      message: `Shutdown recovery SELL replacement failed for ${symbol}`,
    })
  }
  return getShutdownRecoveryReplacementDeferredFailure({
    replacement,
    symbol,
  }) ?? getShutdownRecoveryReplacementSkippedFailure({
    replacement,
    symbol,
  }) ?? getShutdownRecoveryReplacementNotSubmittedFailure({
    replacement,
    symbol,
  })
}

async function submitShutdownRecoveryReplacement({ dependencies, symbol } = {}) {
  const blocker = getShutdownRecoveryReplacementBlocker({
    dependencies,
    symbol,
  })
  if (blocker) {
    return {
      ok: false,
      error: blocker,
    }
  }
  const replacement = await dependencies.evaluateLatestTransition({
    symbol,
    shutdownRecoveryOnly: true,
  })
  const error = getShutdownRecoveryReplacementFailure({
    replacement,
    symbol,
  })
  if (error) {
    return {
      ok: false,
      error,
    }
  }
  return { ok: true }
}

function createShutdownRecoveryInputUnavailableFailure({ symbol, assessment } = {}) {
  return shutdownRecoveryError({
    code: "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE",
    message: `Shutdown recovery SELL cannot be safely evaluated for ${symbol}: ${assessment.reason}`,
    context: {
      symbol,
      operation: "evaluate-shutdown-recovery-sell",
      reason: assessment.reason,
      underlyingErrorCode: assessment.errorCode ?? null,
      underlyingErrorMessage: assessment.errorMessage ?? null,
    },
    cause: assessment.cause,
  })
}

function createShutdownRecoveryCoverageIncompleteFailure({ symbol, assessment } = {}) {
  return shutdownRecoveryError({
    code: "SHUTDOWN_RECOVERY_COVERAGE_INCOMPLETE",
    message: `Shutdown recovery SELL coverage remains incomplete for ${symbol}: ${assessment.reason}`,
    context: {
      symbol,
      operation: "verify-recovery-sell-coverage",
      reason: assessment.reason,
      errorCode: assessment.errorCode ?? null,
    },
  })
}

async function submitAndVerifyShutdownRecoveryReplacement({ dependencies, symbol } = {}) {
  const replacement = await submitShutdownRecoveryReplacement({
    dependencies,
    symbol,
  })
  if (!replacement.ok) {
    return replacement
  }
  const assessment = assessShutdownRecoverySellCoverage({
    dependencies,
    symbol,
  })
  if (!assessment.covered) {
    return {
      ok: false,
      error: createShutdownRecoveryCoverageIncompleteFailure({
        symbol,
        assessment,
      }),
    }
  }
  return {
    ok: true,
    assessment,
    replacedStaleSell: true,
  }
}

async function reconcileRecoverySellForShutdownSymbol({ dependencies, symbol } = {}) {
  let assessment = assessShutdownRecoverySellCoverage({
    dependencies,
    symbol,
  })
  if (assessment.covered) {
    return {
      ok: true,
      assessment,
    }
  }
  if (isShutdownRecoveryInputUnavailable({ assessment })) {
    return {
      ok: false,
      error: createShutdownRecoveryInputUnavailableFailure({
        symbol,
        assessment,
      }),
    }
  }
  const cancellation = await cancelStaleShutdownRecoverySells({
    dependencies,
    symbol,
    assessment,
  })
  if (!cancellation.ok) {
    return cancellation
  }
  ({ assessment } = cancellation)
  if (assessment.covered) {
    return {
      ok: true,
      assessment,
      canceledStaleSell: cancellation.canceledStaleSell,
    }
  }
  return submitAndVerifyShutdownRecoveryReplacement({
    dependencies,
    symbol,
  })
}

async function reconcileRecoverySellsForShutdown({ dependencies, symbols: requestedSymbols } = {}) {
  const { runTransition, isStopping, pairs, state } = dependencies
  const symbols = Array.isArray(requestedSymbols)
    ? requestedSymbols
    : Object.entries(pairs).filter(([, pairConfig]) => pairConfig.enabled === true).map(([symbol]) => symbol)
  return runTransition({
    task: async () => {
      if (isStopping?.() !== true) {
        return toResult({ error: shutdownRecoveryError({
          code: "SHUTDOWN_RECOVERY_REQUIRES_STOPPING_STATE",
          message: "Shutdown recovery SELL reconciliation requires the stopping state",
        }) })
      }
      const reconciledSymbols = []
      const failures = []
      for (const symbol of symbols) {
        const result = await reconcileRecoverySellForShutdownSymbol({ dependencies,
          symbol })
        if (!result.ok) {
          failures.push(result.error)
          continue
        }
        state.shutdownRecoveryReplanSymbols.delete(symbol)
        if (result.canceledStaleSell || result.replacedStaleSell) {
          reconciledSymbols.push(symbol)
        }
      }
      if (failures.length > 0) {
        return failureResult({
          errors: failures,
          category: "ORDER_TRANSITION",
          stage: "SHUTDOWN_RECOVERY_SELL_RECONCILIATION",
          retryable: true,
        })
      }
      return toResult({ data: { reconciledSymbols } })
    },
  })
}


export function createShutdownRecoveryWorkflow(dependencies = {}) {
  return Object.freeze({
    reconcileRecoverySellsForShutdown: (options = {}) => reconcileRecoverySellsForShutdown({ ...options,
      dependencies }),
    auditShutdownRecoverySellCoverage: (options = {}) => auditShutdownRecoverySellCoverage({ ...options,
      dependencies }),
  })
}
