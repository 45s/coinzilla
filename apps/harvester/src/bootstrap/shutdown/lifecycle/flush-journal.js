import { reproveStrategySafety } from "./prove-strategy-safety.js"
import { publishClosingAuditOrThrow } from "./publish-closing-audit.js"

async function flushShutdownJournal(context) {
  if (context.strategyShutdownCoordinator.getSafetySnapshot().length === 0) {
    return
  }
  if (typeof context.eventPublisher?.flush !== "function") {
    throw new Error("Shutdown Journal durability cannot be proven because EventPublisher.flush is unavailable")
  }
  const result = await context.failureRecorder.runPhaseSafely({
    phase: "JOURNAL_FLUSH",
    operation: () => context.eventPublisher.flush(),
    stage: "JOURNAL_FLUSH",
    message: "Shutdown Journal durability could not be proven",
    auditReason: "JOURNAL_NOT_DURABLE",
  })
  if (result?.ok === false) {
    throw result.errors?.[0] ?? new Error("Shutdown Journal durability was not proven")
  }
  if (result?.ok !== true || result?.durable !== true) {
    throw result?.errors?.[0] ?? new Error("Shutdown Journal durability was not proven")
  }
}
async function flushJournalAndReproveIfNeeded(context) {
  try {
    await flushShutdownJournal(context)
  } catch (error) {
    context.auditReasons.push("JOURNAL_NOT_DURABLE")
    await publishClosingAuditOrThrow(context)
    throw error
  }
  if (!context.strategyShutdownCoordinator.isSafeToShutdown()) {
    await reproveStrategySafety(context)
    await publishClosingAuditOrThrow(context)
    try {
      await flushShutdownJournal(context)
    } catch (error) {
      context.auditReasons.push("JOURNAL_NOT_DURABLE")
      await publishClosingAuditOrThrow(context)
      throw error
    }
  }
}

export { flushJournalAndReproveIfNeeded }
