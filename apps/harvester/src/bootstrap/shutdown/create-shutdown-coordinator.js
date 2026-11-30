import { logShutdownStep } from "./diagnostics/shutdown-phase-logger.js"
import { proveStrategySafety } from "./lifecycle/prove-strategy-safety.js"
import {
  quiesceMarketIntakeForClosing,
  stopMarketIntakeAfterClosing,
} from "./lifecycle/quiesce-market-intake.js"
import { stopUserDataAfterMarketIntake } from "./lifecycle/drain-user-data.js"
import { flushJournalAndReproveIfNeeded } from "./lifecycle/flush-journal.js"
import {
  buildCleanupErrors,
  disconnectBroker,
  finalizeShutdown,
  stopOperatorControlAfterSafety,
} from "./lifecycle/finalize-shutdown.js"

async function runLifecycleStep(context, step, operation) {
  const startedAt = context.now()
  const log = (status, error) => logShutdownStep({
    logger: context.logger,
    now: context.now,
    shutdownRequestedAt: context.shutdownRequestedAt,
    shutdownCorrelationId: context.shutdownCorrelationId,
    step,
    status,
    startedAt,
    error,
  })
  log("STARTED")
  try {
    const result = await operation()
    log("COMPLETED")
    return result
  } catch (error) {
    log("FAILED", error)
    throw error
  }
}

async function runShutdownLifecycle(context) {
  await runLifecycleStep(context, "PROVE_STRATEGY_SAFETY", () => proveStrategySafety(context))
  await runLifecycleStep(context, "QUIESCE_MARKET_INTAKE", () => quiesceMarketIntakeForClosing(context))
  await runLifecycleStep(context, "STOP_MARKET_INTAKE", () => stopMarketIntakeAfterClosing(context))
  await runLifecycleStep(context, "STOP_USER_DATA_INTAKE", () => stopUserDataAfterMarketIntake(context))
  await runLifecycleStep(context, "FLUSH_JOURNAL", () => flushJournalAndReproveIfNeeded(context))
  await runLifecycleStep(context, "STOP_OPERATOR_CONTROL", () => stopOperatorControlAfterSafety(context))
  await runLifecycleStep(context, "DISCONNECT_BROKER", () => disconnectBroker(context))
  await runLifecycleStep(context, "FINALIZE_SHUTDOWN", () => {
    finalizeShutdown({
      context,
      cleanupErrors: buildCleanupErrors(context),
    })
    if (context.state.status !== "STOPPED") {
      throw new Error("Harvester shutdown did not reach the STOPPED terminal state")
    }
    return { ok: true, status: "STOPPED" }
  })
  return { ok: true, status: "STOPPED" }
}

export { runShutdownLifecycle }
