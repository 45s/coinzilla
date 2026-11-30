import { proveStrategySafety } from "./prove-strategy-safety.js"

async function publishClosingAudit(context) {
  if (!context.tradingEnabled) {
    return
  }
  const openOrdersResult = await context.failureRecorder.runPhaseSafely({
    phase: "CLOSING_OPEN_ORDERS_AUDIT",
    operation: () => context.publishClosingOpenOrdersSnapshot({
      ownershipReconciled: context.strategyShutdownCoordinator.isSafeToShutdown(),
    }),
    stage: "CLOSING_OPEN_ORDERS_AUDIT",
    message: "Closing account-wide open-orders snapshot failed",
    auditReason: "CLOSING_OPEN_ORDERS_SNAPSHOT_FAILED",
    isFailure: (snapshotResult) => snapshotResult?.ok === false,
  })
  if (openOrdersResult?.ok === false) {
    context.snapshotError ??= openOrdersResult.errors?.[0] ??
      new Error("Closing account-wide open-orders snapshot durability was not proven")
  }

  const result = await context.failureRecorder.runPhaseSafely({
    phase: "CLOSING_AUDIT",
    operation: () => context.publishAccountSnapshot({
      phase: "CLOSING",
      auditStatus: context.auditReasons.length === 0 ? "COMPLETE" : "INCOMPLETE",
      auditReasons: context.auditReasons,
    }),
    stage: "CLOSING_AUDIT",
    message: "Closing account snapshot failed",
    auditReason: "CLOSING_ACCOUNT_SNAPSHOT_FAILED",
    isFailure: (snapshotResult) => snapshotResult?.ok === false,
  })
  if (result?.ok === false) {
    context.snapshotError ??= result?.errors?.[0] ?? new Error("Closing account snapshot durability was not proven")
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
async function publishClosingAuditOrThrow(context) {
  await publishClosingAudit(context)
  if (context.snapshotError) {
    throw context.snapshotError
  }
}
async function reproveAndPublishClosingAuditIfUnsafe(context) {
  if (context.strategyShutdownCoordinator.isSafeToShutdown()) {
    return false
  }
  await reproveStrategySafety(context)
  await publishClosingAuditOrThrow(context)
  return true
}

export {
  publishClosingAudit,
  publishClosingAuditOrThrow,
  reproveAndPublishClosingAuditIfUnsafe,
  reproveStrategySafety,
}
