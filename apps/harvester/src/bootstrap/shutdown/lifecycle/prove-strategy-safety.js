async function proveStrategySafety(context) {
  const participants = context.strategyShutdownCoordinator.getSafetySnapshot()
  if (context.tradingEnabled && participants.length === 0) {
    const error = new Error("Trading is enabled but no strategy shutdown participant is registered")
    error.code = "NO_STRATEGY_SHUTDOWN_PARTICIPANTS"
    throw error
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
    const error = new Error("At least one strategy invalidated its shutdown safety marker")
    error.code = "STRATEGY_SHUTDOWN_SAFETY_INVALIDATED"
    throw error
  }
}
async function reproveStrategySafety(context) {
  try {
    await proveStrategySafety(context)
  } catch (error) {
    await publishClosingAudit(context)
    if (context.snapshotError) {
      throw context.snapshotError
    }
    throw error
  }
}

export { proveStrategySafety, reproveStrategySafety }
