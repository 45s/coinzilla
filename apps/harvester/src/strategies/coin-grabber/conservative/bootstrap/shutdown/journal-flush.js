import { awaitWithShutdownSignal, throwIfShutdownAborted, createStageBlocker, updateStageDiagnostics } from "./stage-execution.js"


function createJournalFlushUnavailableResult({ symbol,
  stageDiagnostics,
  stage } = {}) {
  const error = new Error("JOURNAL_FLUSH_UNAVAILABLE")
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: "FAILED",
    error,
  })
  return {
    durable: false,
    blockers: ["JOURNAL_FLUSH_UNAVAILABLE"],
  }
}


function createJournalFlushResult({ result,
  symbol,
  stageDiagnostics,
  stage } = {}) {
  if (result?.ok === true && result?.durable === true) {
    updateStageDiagnostics({
      stageDiagnostics,
      symbol,
      stage,
      status: "COMPLETED",
    })
    return {
      durable: true,
      blockers: [],
    }
  }
  const errors = Array.isArray(result?.errors) ? result.errors : []
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: "FAILED",
    error: errors[0] ?? new Error("Journal flush did not confirm durability"),
  })
  return {
    durable: false,
    blockers: errors.length > 0
      ? errors.map((error) => createStageBlocker({
        stage: "JOURNAL_FLUSH",
        error,
      }))
      : ["JOURNAL_NOT_DURABLE"],
  }
}


export async function flushJournal({
  eventPublisher,
  signal,
  symbol = "*",
  stageDiagnostics,
} = {}) {
  const stage = "JOURNAL_FLUSH"
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: "STARTED",
  })
  try {
    throwIfShutdownAborted(signal)
    if (typeof eventPublisher?.flush !== "function") {
      return createJournalFlushUnavailableResult({
        symbol,
        stageDiagnostics,
        stage,
      })
    }
    const result = await awaitWithShutdownSignal({
      operation: () => eventPublisher.flush(),
      signal,
    })
    throwIfShutdownAborted(signal)
    return createJournalFlushResult({
      result,
      symbol,
      stageDiagnostics,
      stage,
    })
  } catch (error) {
    updateStageDiagnostics({
      stageDiagnostics,
      symbol,
      stage,
      status: signal?.aborted ? "ABORTED" : "FAILED",
      error: signal?.reason ?? error,
    })
    if (signal?.aborted) {
      throw signal.reason ?? error
    }
    return {
      durable: false,
      blockers: [createStageBlocker({
        stage: "JOURNAL_FLUSH",
        error,
      })],
    }
  }
}
