import { resolveUserDataFailure } from "./handle-failed-user-data-order-event.js"

function markPostFillReconciliationRequired({
  state,
  stage,
  logger,
  symbol,
  error,
  message,
} = {}) {
  state.ready = false
  state.requiresReconciliation = true
  state.status = "AUTHORITATIVE_RECONCILIATION_REQUIRED"
  state.retryableRecoveryFailure = {
    generation: state.recoveryGeneration,
    category: "REST_RECONCILIATION",
    stage,
    retryable: true,
  }
  logger?.error?.({
    message,
    symbol,
    ...(error ? { error } : {}),
  })
}

export async function refreshAccountSnapshotBeforeEvaluation({
  state,
  refreshAccountSnapshot,
  symbol,
  logger,
} = {}) {
  if (typeof refreshAccountSnapshot !== "function") {
    markPostFillReconciliationRequired({
      state,
      stage: "POST_FILL_ACCOUNT_SNAPSHOT_REFRESH",
      logger,
      symbol,
      message: "post-fill account snapshot refresh is unavailable; deferred strategy evaluation was not run",
    })
    return false
  }
  try {
    await refreshAccountSnapshot()
    return true
  } catch (error) {
    markPostFillReconciliationRequired({
      state,
      stage: "POST_FILL_ACCOUNT_SNAPSHOT_REFRESH",
      logger,
      symbol,
      error,
      message: "post-fill account snapshot refresh failed; deferred strategy evaluation was not run",
    })
    return false
  }
}

function findJournalDurabilityError(errors = []) {
  const pending = [...errors]
  const visited = new Set()
  while (pending.length > 0) {
    const error = pending.shift()
    if (!error || (typeof error !== "object" && typeof error !== "function") || visited.has(error)) {
      continue
    }
    visited.add(error)
    if (error.context?.component === "Journal" &&
      typeof error.code === "string" &&
      error.code.startsWith("JOURNAL_")) {
      return error
    }
    if (error.cause) {
      pending.push(error.cause)
    }
  }
  return null
}

function resolvePostFillEvaluationFailure({ reevaluated } = {}) {
  const journalError = findJournalDurabilityError(reevaluated.errors)
  if (journalError) {
    return {
      category: "DURABILITY",
      stage: "POST_FILL_JOURNAL_DURABILITY",
      retryable: false,
      code: journalError.code,
      cause: journalError,
    }
  }
  if (reevaluated.failure) {
    return resolveUserDataFailure(reevaluated.failure)
  }
  return {
    category: "ORDER_TRANSITION",
    stage: "POST_FILL_STRATEGY_REEVALUATION",
    retryable: true,
  }
}

export function handlePostFillStrategyEvaluationFailure({
  state,
  reevaluated,
  symbol,
  logger,
} = {}) {
  if (reevaluated.ok) {
    return false
  }
  const failure = resolvePostFillEvaluationFailure({ reevaluated })
  state.ready = false
  state.requiresReconciliation = true
  state.status = "AUTHORITATIVE_RECONCILIATION_REQUIRED"
  if (failure.retryable) {
    state.retryableRecoveryFailure = {
      generation: state.recoveryGeneration,
      category: failure.category,
      stage: failure.stage,
      retryable: true,
    }
  } else {
    state.retryableRecoveryFailure = null
  }
  logger.error?.({
    message: "post-fill strategy evaluation failed; existing BUY orders remain untouched pending reconciliation",
    symbol,
    failureCategory: failure.category,
    failureStage: failure.stage,
    ...(failure.code === undefined ? {} : { failureCode: failure.code }),
    reason: failure.retryable
      ? `REASON: Post-fill strategy evaluation failed at ${failure.stage}; authoritative reconciliation is required before trading can resume.`
      : `REASON: Post-fill strategy evaluation failed at ${failure.stage} with a non-retryable ${failure.category} failure; account admission remains closed pending authoritative reconciliation.`,
    errors: reevaluated.errors,
  })
  return true
}
