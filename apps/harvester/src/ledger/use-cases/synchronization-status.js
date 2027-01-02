function toNullableStatusValue(value) {
  return value ?? null
}

function createLastPersistedOrderFields(status = {}) {
  return {
    lastPersistedOrderId: toNullableStatusValue(status.lastPersistedOrderId),
    lastPersistedOrderMarket: toNullableStatusValue(status.lastPersistedOrderMarket),
  }
}

function createStatusProgressFields({ diagnostics = {}, counters = {} } = {}) {
  return {
    marketsAttempted: Object.freeze([...(diagnostics.marketsAttempted ?? [])]),
    marketsQueried: Object.freeze([...(diagnostics.marketsQueried ?? [])]),
    marketsFailed: Object.freeze([...(diagnostics.marketsFailed ?? [])]),
    ordersObserved: diagnostics.ordersObserved ?? 0,
    fillsObserved: diagnostics.fillsObserved ?? 0,
    fillsPersisted: diagnostics.fillsPersisted ?? 0,
    executionsInserted: counters.executionsInserted ?? 0,
    executionsDuplicate: counters.executionsDuplicate ?? 0,
    currentMarket: diagnostics.currentMarket ?? null,
    ...createLastPersistedOrderFields(diagnostics),
    lastPersistedTradeId: diagnostics.lastPersistedTradeId ?? null,
    lastExecutedAt: diagnostics.lastExecutedAt ?? null,
  }
}

export function createRunningStatus({
  runId,
  startedAt,
  diagnostics = {},
  counters = {},
  lastSuccessfulSyncAt = null,
} = {}) {
  return Object.freeze({
    runId,
    status: "running",
    startedAt: new Date(startedAt).toISOString(),
    completedAt: null,
    ...createStatusProgressFields({
      diagnostics,
      counters,
    }),
    lastSuccessfulSyncAt,
    errorCode: null,
  })
}

function resolveSynchronizationErrors({ result } = {}) {
  return Array.isArray(result?.errors)
    ? result.errors.filter((error) => error !== null && error !== undefined)
    : []
}

export function resolveSynchronizationError({ result } = {}) {
  const errors = resolveSynchronizationErrors({ result })
  if (errors.length === 1) {
    return errors[0]
  }
  if (errors.length > 1) {
    return new AggregateError(errors, "Ledger account-history synchronization failed")
  }
  return undefined
}

export function resolveSynchronizationResultErrorCode({ result } = {}) {
  return resolveSynchronizationErrors({ result })
    .find((error) => typeof error?.code === "string")?.code ?? null
}

export function resolveDiagnostics({ result } = {}) {
  if (result?.ok === true) {
    return result.data ?? {}
  }
  return resolveSynchronizationErrors({ result })
    .find((error) => error?.historyDiagnostics)?.historyDiagnostics ?? {}
}

export function resolveFinalStatus({ result, diagnostics } = {}) {
  if (result?.ok === true) {
    return "completed"
  }
  return Array.isArray(diagnostics.marketsQueried) && diagnostics.marketsQueried.length > 0
    ? "partially_completed"
    : "failed"
}

function createCompletedStatusDiagnosticFields({ diagnostics = {} } = {}) {
  const fields = {}
  if (diagnostics.openOrdersSnapshotAvailable === false) {
    fields.openOrdersSnapshotAvailable = false
  }
  if (Array.isArray(diagnostics.failures) && diagnostics.failures.length > 0) {
    fields.historyDiagnostics = Object.freeze({ ...diagnostics })
  }
  return fields
}

export function createCompletedStatus({
  runId,
  startedAt,
  completedAt,
  status,
  diagnostics = {},
  counters = {},
  errorCode,
  lastSuccessfulSyncAt = null,
} = {}) {
  const completedAtIso = new Date(completedAt).toISOString()
  return Object.freeze({
    runId,
    status,
    startedAt: new Date(startedAt).toISOString(),
    completedAt: completedAtIso,
    ...createStatusProgressFields({
      diagnostics,
      counters,
    }),
    lastSuccessfulSyncAt: status === "completed" ? completedAtIso : lastSuccessfulSyncAt,
    errorCode: errorCode ?? null,
    ...createCompletedStatusDiagnosticFields({ diagnostics }),
  })
}

export function createFailedStatus({
  runId,
  startedAt,
  completedAt,
  counters,
  errorCode,
  lastSuccessfulSyncAt,
} = {}) {
  return createCompletedStatus({
    runId,
    startedAt,
    completedAt,
    status: "failed",
    diagnostics: {},
    counters,
    errorCode: errorCode ?? "LEDGER_SYNCHRONIZATION_FAILED",
    lastSuccessfulSyncAt,
  })
}

export function createSynchronizationStatusFields(status = {}) {
  return {
    status: status.status ?? "running",
    marketsAttempted: status.marketsAttempted ?? [],
    marketsQueried: status.marketsQueried ?? [],
    marketsFailed: status.marketsFailed ?? [],
    ordersObserved: status.ordersObserved ?? 0,
    fillsObserved: status.fillsObserved ?? 0,
    fillsPersisted: status.fillsPersisted ?? 0,
    executionsInserted: status.executionsInserted ?? 0,
    executionsDuplicate: status.executionsDuplicate ?? 0,
    currentMarket: status.currentMarket ?? null,
    ...createLastPersistedOrderFields(status),
    lastPersistedTradeId: status.lastPersistedTradeId ?? null,
    lastExecutedAt: status.lastExecutedAt ?? null,
    lastSuccessfulSyncAt: status.lastSuccessfulSyncAt ?? null,
  }
}
