import { ShutdownSafetyProofError } from "../diagnostics/shutdown-errors.js"
import { DEFAULT_STRATEGY_SHUTDOWN_TIMEOUT_MS } from "../create-strategy-shutdown-coordinator.js"
import {
  assertNoUnresolvedOwnedOrders,
  reproveStrategyShutdownSafety,
  runFinalOwnedOrderSweep,
} from "./prove-strategy-safety-owned-order-sweep.js"

function getRemainingShutdownSafetyTimeout({ context, deadlineAt } = {}) {
  const remainingMs = Math.floor(deadlineAt - context.now())
  if (remainingMs <= 0) {
    throw new ShutdownSafetyProofError({
      code: "STRATEGY_SHUTDOWN_DEADLINE_EXCEEDED",
      message: "The coordinated strategy shutdown safety deadline expired before final owned-order proof completed",
    })
  }
  return remainingMs
}

function getParticipantSafetyBlockerCode(blocker) {
  if (typeof blocker === "string") {
    return blocker
  }
  return blocker?.code ?? blocker?.reason ?? blocker?.message ?? ""
}

function getParticipantSafetyBlockerCodes(error) {
  const strategyBlockers = error?.strategyBlockers ??
    error?.shutdownDiagnostics?.strategyBlockers ?? []
  const codes = []
  for (const strategyBlocker of strategyBlockers) {
    for (const market of strategyBlocker.markets ?? []) {
      for (const blocker of market.blockers ?? []) {
        codes.push(getParticipantSafetyBlockerCode(blocker))
      }
    }
  }
  return codes
}

function hasPendingParticipantSafetyOperation(error) {
  const blockers = error?.strategyBlockers ??
    error?.shutdownDiagnostics?.strategyBlockers ?? []
  const pendingOperations = error?.shutdownDiagnostics?.pendingOperations ?? []
  return pendingOperations.some((operation) =>
    operation?.pendingOperation === true ||
    operation?.status === "TIMED_OUT" ||
    operation?.status === "PENDING") ||
    blockers.some((blocker) =>
      blocker?.pendingOperation === true ||
      blocker?.status === "TIMED_OUT" ||
      blocker?.status === "PENDING")
}

function canReproveAfterOwnedOrderSweep(result) {
  if (result?.ok !== false) {
    return true
  }
  const error = result.errors?.[0]
  // A timed-out participant may still be executing and ignoring abort. Do not
  // start a second wait against the same participant or replace TIMED_OUT with
  // a misleading PENDING blocker; preserve the original incomplete proof.
  if (hasPendingParticipantSafetyOperation(error)) {
    return false
  }
  const blockerCodes = getParticipantSafetyBlockerCodes(error)
  if (blockerCodes.length === 0) {
    return true
  }
  return blockerCodes.every((code) =>
    /DEFERRED_EVALUATION_PENDING|STRATEGY_SAFETY_PAUSED|OWNED.*ORDER|ORDER.*(CANCEL|RECONCIL|TERMINAL|STATE)|CANCEL|RECONCIL|TERMINAL|LATE_BUY_FILL|RECOVERY_SELL|SELL_COVERAGE|LEGACY_POSITION_REDUCER_SHUTDOWN/.test(code))
}

function assertStrategyShutdownParticipants(context) {
  const participants = context.strategyShutdownCoordinator.getSafetySnapshot()
  if (context.tradingEnabled && participants.length === 0) {
    throw new ShutdownSafetyProofError({
      code: "NO_STRATEGY_SHUTDOWN_PARTICIPANTS",
      message: "Trading is enabled but no strategy shutdown participant is registered",
    })
  }
}

async function runFinalSafetySweepAndReproof({
  context,
  safetyDeadlineAt,
  initialResult,
} = {}) {
  // Even when strategy trading is disabled, a constructed engine may still own
  // orders from earlier decisions in this process. Never skip the owned-BUY
  // cancellation and canonical order-reconciliation sweep.
  // Even if a participant reports unsafe, attempt that complete owner-wide sweep.
  // The subsequent participant re-proof decides whether the transient failure
  // was resolved; an unsafe participant can never be hidden by a successful sweep.
  const finalSweepTimeoutMs = getRemainingShutdownSafetyTimeout({
    context,
    deadlineAt: safetyDeadlineAt,
  })
  await runFinalOwnedOrderSweep({
    context,
    timeoutMs: finalSweepTimeoutMs,
  })
  if (!canReproveAfterOwnedOrderSweep(initialResult)) {
    throw initialResult.errors?.[0] ?? new ShutdownSafetyProofError({
      code: "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN",
      message: "A non-order safety participant failed; a successful order sweep cannot override it",
    })
  }
  const reproofTimeoutMs = getRemainingShutdownSafetyTimeout({
    context,
    deadlineAt: safetyDeadlineAt,
  })
  await reproveStrategyShutdownSafety({
    context,
    timeoutMs: reproofTimeoutMs,
  })
  // Strategy participants re-prove the coverage of valid resting SELLs. The shared
  // registry barrier still rejects unresolved BUYs and ownership-ambiguous orders.
  assertNoUnresolvedOwnedOrders(context)
  if (!context.strategyShutdownCoordinator.isSafeToShutdown()) {
    throw new ShutdownSafetyProofError({
      code: "STRATEGY_SHUTDOWN_SAFETY_INVALIDATED_AFTER_ORDER_SWEEP",
      message: "A strategy invalidated its shutdown safety marker during the final owned-order proof",
    })
  }
}

async function proveStrategySafety(context) {
  assertStrategyShutdownParticipants(context)
  const safetyDeadlineAt = context.shutdownRequestedAt +
    DEFAULT_STRATEGY_SHUTDOWN_TIMEOUT_MS
  const initialProofTimeoutMs = getRemainingShutdownSafetyTimeout({
    context,
    deadlineAt: safetyDeadlineAt,
  })
  const result = await context.failureRecorder.runPhaseSafely({
    phase: "STRATEGY_SHUTDOWN_SAFETY",
    operation: () => context.strategyShutdownCoordinator.waitUntilSafe({
      timeoutMs: initialProofTimeoutMs,
    }),
    timeoutMs: initialProofTimeoutMs,
    stage: "STRATEGY_SHUTDOWN_SAFETY",
    message: "Strategy shutdown safety could not be proven",
    auditReason: "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN",
  })
  if (!context.tradingEngine) {
    if (context.tradingEnabled) {
      throw new ShutdownSafetyProofError({
        code: "OWNED_ORDER_REGISTRY_UNAVAILABLE",
        message: "Trading is enabled but the trading engine is unavailable; shutdown cannot prove order terminality",
      })
    }
    if (result?.ok === false || !context.strategyShutdownCoordinator.isSafeToShutdown()) {
      throw result?.errors?.[0] ?? new ShutdownSafetyProofError({
        code: "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN",
        message: "Strategy shutdown safety could not be proven without a trading engine",
      })
    }
    return
  }

  await runFinalSafetySweepAndReproof({
    context,
    safetyDeadlineAt,
    initialResult: result,
  })
}

export { proveStrategySafety }
