import { ShutdownSafetyProofError } from "../diagnostics/shutdown-errors.js"

async function proveStrategySafety(context) {
  const participants = context.strategyShutdownCoordinator.getSafetySnapshot()
  if (context.tradingEnabled && participants.length === 0) {
    throw new ShutdownSafetyProofError({
      code: "NO_STRATEGY_SHUTDOWN_PARTICIPANTS",
      message: "Trading is enabled but no strategy shutdown participant is registered",
    })
  }
  const result = await context.failureRecorder.runPhaseSafely({
    phase: "STRATEGY_SHUTDOWN_SAFETY",
    operation: () => context.strategyShutdownCoordinator.waitUntilSafe(),
    timeoutMs: null,
    stage: "STRATEGY_SHUTDOWN_SAFETY",
    message: "Strategy shutdown safety could not be proven",
    auditReason: "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN",
  })
  if (result?.ok === false) {
    throw result.errors?.[0] ?? new Error("Strategy shutdown safety could not be proven")
  }
  if (!context.strategyShutdownCoordinator.isSafeToShutdown()) {
    throw new ShutdownSafetyProofError({
      code: "STRATEGY_SHUTDOWN_SAFETY_INVALIDATED",
      message: "At least one strategy invalidated its shutdown safety marker",
    })
  }
}
export { proveStrategySafety }
