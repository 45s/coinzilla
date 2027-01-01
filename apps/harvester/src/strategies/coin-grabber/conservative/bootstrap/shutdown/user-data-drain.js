import { awaitWithShutdownSignal, getAbortStageStatus, throwIfShutdownAborted, createStageBlocker, updateStageDiagnostics } from "./stage-execution.js"


function getUserDataDrainErrors(result) {
  if (Array.isArray(result?.errors)) {
    return result.errors
  }
  return result?.error ? [result.error] : []
}


function resolveUserDataDrainResult({ result,
  stage,
  symbol,
  stageDiagnostics } = {}) {
  if (result?.ok !== false) {
    updateStageDiagnostics({
      stageDiagnostics,
      symbol,
      stage,
      status: "COMPLETED",
    })
    return []
  }
  const errors = getUserDataDrainErrors(result)
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: "FAILED",
    error: errors[0] ?? new Error("USER_DATA_DRAIN returned an unsuccessful result"),
  })
  return errors.length > 0
    ? errors.map((error) => createStageBlocker({
      stage,
      error,
    }))
    : ["USER_DATA_DRAIN:UNCONFIRMED"]
}


function resolveUserDataDrainError({ error,
  signal,
  symbol,
  stageDiagnostics } = {}) {
  const stage = "USER_DATA_DRAIN"
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: signal?.aborted ? getAbortStageStatus(signal) : "FAILED",
    error: signal?.reason ?? error,
  })
  if (signal?.aborted) {
    throw signal.reason ?? error
  }
  return [createStageBlocker({
    stage,
    error,
  })]
}


export async function drainUserData({
  drainUserDataEvents,
  signal,
  symbol = "*",
  stageDiagnostics,
} = {}) {
  const stage = "USER_DATA_DRAIN"
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: "STARTED",
  })
  try {
    throwIfShutdownAborted(signal)
    const result = await awaitWithShutdownSignal({
      operation: drainUserDataEvents,
      signal,
    })
    throwIfShutdownAborted(signal)
    return resolveUserDataDrainResult({
      result,
      stage,
      symbol,
      stageDiagnostics,
    })
  } catch (error) {
    return resolveUserDataDrainError({
      error,
      signal,
      symbol,
      stageDiagnostics,
    })
  }
}
