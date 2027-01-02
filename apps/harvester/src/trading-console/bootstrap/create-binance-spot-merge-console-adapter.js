import { TradingConsoleMergeError } from "../domain/calculate-merged-limit-order.js"
import { createBinanceSpotMergePort } from "../infrastructure/binance-spot-merge-port.js"
import { createOrderMerger } from "../use-cases/merge-orders/create-order-merger.js"

const mergeStatesByRuntime = new WeakMap()

function toErrorDto(error) {
  return {
    name: error.name,
    code: error.code,
    message: error.message,
  }
}

function toMergeResultDto(result) {
  if (!result || typeof result !== "object") {
    return result
  }
  return {
    ...result,
    ...(result.error === undefined || result.error === null
      ? {}
      : { error: toErrorDto(result.error) }),
    ...(Array.isArray(result.errors)
      ? { errors: result.errors.map(error => toErrorDto(error)) }
      : {}),
  }
}

function failureResult({ code, message, mutationOutcome = "NOT_SENT" }) {
  const error = new TradingConsoleMergeError({
    code,
    message,
  })
  return {
    ok: false,
    mutationOutcome,
    orderOutcome: "NOT_SENT",
    error: toErrorDto(error),
  }
}

function unavailableResult() {
  return failureResult({
    code: "BINANCE_SPOT_MERGE_UNAVAILABLE",
    message: "The active Harvester runtime does not expose the validated Binance Spot manual-order capability.",
  })
}

function createUnavailableAdapter() {
  return Object.freeze({
    available: false,
    previewMergeOrders: async () => unavailableResult(),
    mergeOrders: async () => unavailableResult(),
    close: async () => undefined,
  })
}

function normalizeMergeInput(input) {
  if (!input || typeof input.symbol !== "string") {
    return input
  }
  return {
    ...input,
    symbol: input.symbol.trim().toUpperCase(),
  }
}

function accountScopeMatches({ input, brokerPort }) {
  return input?.providerInstanceId === brokerPort.providerInstanceId
    && input?.accountId === brokerPort.accountId
    && input?.environment === brokerPort.environment
    && typeof input?.symbol === "string"
    && input.symbol.trim().length > 0
}

function accountScopeFailure() {
  return failureResult({
    code: "TRADING_CONSOLE_MERGE_ACCOUNT_SCOPE_MISMATCH",
    message: "The selected orders must belong to one active Binance account, environment and symbol. Refresh Open Orders and select again.",
  })
}

function mergeInProgressFailure() {
  return failureResult({
    code: "TRADING_CONSOLE_MERGE_IN_PROGRESS",
    message: "Another Binance merge operation is already running for this active account.",
  })
}

function mergeReconciliationFailure() {
  return failureResult({
    code: "TRADING_CONSOLE_MERGE_RECONCILIATION_REQUIRED",
    message: "A previous Binance merge has an unknown cancellation or replacement outcome. Reconcile the live Open Orders state and restart Harvester before attempting another merge.",
  })
}

function createReplacementLogDetails(result) {
  const data = result?.data ?? {}
  const replacement = data.replacement ?? {}
  const replacementOrder = data.replacementOrder ?? {}
  return {
    replacementQuantity: replacement.quantity,
    replacementPrice: replacement.price,
    replacementTimeInForce: replacement.timeInForce,
    replacementBrokerOrderId: replacement.brokerOrderId,
    replacementReadbackOrderId: replacementOrder.brokerOrderId,
    cancelledOrderIds: data.cancelledOrderIds,
  }
}

function createOutcomeLogDetails(result) {
  const errors = result?.errors ?? []
  const error = result?.error ?? errors[0]
  return {
    errorCode: error?.code,
    mutationOutcome: result?.mutationOutcome,
    orderOutcome: result?.orderOutcome,
  }
}

function createOperationLogRecord(input) {
  const {
    stage,
    status,
    identity,
    sourceOrderIds,
    symbol,
    result,
    startedAt,
    reasonCode,
  } = input
  return {
    component: "trading-console-binance-merge",
    stage,
    status,
    provider: identity.providerType,
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    environment: identity.environment,
    symbol,
    sourceOrderIds,
    sourceOrderCount: Array.isArray(sourceOrderIds) ? sourceOrderIds.length : 0,
    ...createReplacementLogDetails(result),
    ...createOutcomeLogDetails(result),
    reasonCode,
    durationMs: startedAt === undefined ? undefined : Date.now() - startedAt,
  }
}

function writeOperationLog({ logger, stage, status, record }) {
  try {
    if (status === "failed" || status === "unknown" || status === "blocked") {
      logger?.warn?.(record)
    } else if (stage === "merge.execution" && status === "completed") {
      logger?.info?.(record)
    } else {
      logger?.debug?.(record)
    }
  } catch {
    // Diagnostics must never interrupt a provider operation.
  }
}

function logOperation(input) {
  const record = createOperationLogRecord(input)
  writeOperationLog({
    logger: input.logger,
    stage: input.stage,
    status: input.status,
    record,
  })
}

function seedSelectedSymbol({ mergePort, input, logger, identity, stage }) {
  const selected = mergePort.setSelectedSymbol({
    symbol: input.symbol,
    sourceOrderIds: input.sourceOrderIds,
  })
  if (selected.ok !== true) {
    logOperation({
      logger,
      stage,
      status: "blocked",
      identity,
      sourceOrderIds: input.sourceOrderIds,
      symbol: input.symbol,
      result: selected,
      reasonCode: "INVALID_SYMBOL_SCOPED_SELECTION",
    })
    return {
      ok: false,
      error: toErrorDto(selected.errors?.[0] ?? new TradingConsoleMergeError({
        code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
        message: "The Binance merge selection is invalid.",
      })),
    }
  }
  return selected
}

function rejectPreviewRequest({ input, brokerPort, mergeState, logger, identity }) {
  let failure
  let stage = "merge.preview"
  let reasonCode
  if (!accountScopeMatches({
    input,
    brokerPort,
  })) {
    failure = accountScopeFailure()
    stage = "merge.preview.scope-validation"
    reasonCode = "ACCOUNT_SCOPE_MISMATCH"
  } else if (mergeState.outcomeUnknown) {
    failure = mergeReconciliationFailure()
    reasonCode = "RECONCILIATION_REQUIRED"
  }
  if (failure) {
    logOperation({
      logger,
      stage,
      status: "blocked",
      identity,
      sourceOrderIds: input.sourceOrderIds,
      symbol: input.symbol,
      result: failure,
      reasonCode,
    })
  }
  return failure
}

async function executePreview({ merger, input, logger, identity }) {
  const startedAt = Date.now()
  const logContext = {
    logger,
    identity,
    sourceOrderIds: input.sourceOrderIds,
    symbol: input.symbol,
    startedAt,
  }
  logOperation({
    ...logContext,
    stage: "merge.preview",
    status: "started",
  })
  const result = toMergeResultDto(await merger.previewOrders({
    sourceOrderIds: input.sourceOrderIds,
  }))
  logOperation({
    ...logContext,
    stage: "merge.preview",
    status: result.ok === true ? "completed" : "failed",
    result,
  })
  if (result.ok === true) {
    logOperation({
      ...logContext,
      stage: "replacement.calculate",
      status: "completed",
      result,
    })
  }
  return result
}

function createPreviewMergeMethod({ createMerger, brokerPort, identity, logger, mergeState }) {
  return async function previewMergeOrders(input = {}) {
    const normalizedInput = normalizeMergeInput(input)
    const rejected = rejectPreviewRequest({
      input: normalizedInput,
      brokerPort,
      mergeState,
      logger,
      identity,
    })
    if (rejected) {
      return rejected
    }
    const { port, merger } = createMerger()
    const selected = seedSelectedSymbol({
      mergePort: port,
      input: normalizedInput,
      logger,
      identity,
      stage: "merge.preview.symbol-validation",
    })
    if (selected.ok !== true) {
      return selected
    }
    return executePreview({
      merger,
      input: normalizedInput,
      logger,
      identity,
    })
  }
}

async function runMergeExecution({ createMerger, input, logger, identity }) {
  const { port, merger } = createMerger()
  const selected = seedSelectedSymbol({
    mergePort: port,
    input,
    logger,
    identity,
    stage: "merge.execution.symbol-validation",
  })
  if (selected.ok !== true) {
    return selected
  }
  const startedAt = Date.now()
  logOperation({
    logger,
    stage: "merge.execution",
    status: "started",
    identity,
    sourceOrderIds: input.sourceOrderIds,
    symbol: input.symbol,
    startedAt,
  })
  let result
  try {
    result = toMergeResultDto(await merger.mergeOrders({
      sourceOrderIds: input.sourceOrderIds,
      confirmation: input.confirmation,
    }))
  } catch (cause) {
    result = {
      ok: false,
      mutationOutcome: "UNKNOWN",
      orderOutcome: "UNKNOWN",
      error: toErrorDto(new TradingConsoleMergeError({
        code: "TRADING_CONSOLE_MERGE_EXECUTION_OUTCOME_UNKNOWN",
        message: "Binance merge execution raised an unexpected error. Reconcile live Open Orders before any further attempt.",
        cause,
      })),
    }
  }
  let status = "failed"
  if (result.ok === true) {
    status = "completed"
  } else if (result.mutationOutcome === "UNKNOWN") {
    status = "unknown"
  }
  logOperation({
    logger,
    stage: "merge.execution",
    status,
    identity,
    sourceOrderIds: input.sourceOrderIds,
    symbol: input.symbol,
    result,
    startedAt,
  })
  return result
}

function rejectExecutionRequest({ input, brokerPort, mergeState, logger, identity }) {
  let failure
  let reasonCode
  let stage = "merge.execution"
  if (!accountScopeMatches({
    input,
    brokerPort,
  })) {
    failure = accountScopeFailure()
    stage = "merge.execution.scope-validation"
    reasonCode = "ACCOUNT_SCOPE_MISMATCH"
  } else if (mergeState.outcomeUnknown) {
    failure = mergeReconciliationFailure()
    reasonCode = "RECONCILIATION_REQUIRED"
  } else if (mergeState.inProgress) {
    failure = mergeInProgressFailure()
    reasonCode = "MERGE_ALREADY_RUNNING"
  }
  if (failure) {
    logOperation({
      logger,
      stage,
      status: "blocked",
      identity,
      sourceOrderIds: input.sourceOrderIds,
      symbol: input.symbol,
      result: failure,
      reasonCode,
    })
  }
  return failure
}

function quarantineUnknownOutcome({ result, input, mergeState, logger, identity }) {
  if (result.mutationOutcome !== "UNKNOWN" && result.orderOutcome !== "UNKNOWN") {
    return
  }
  mergeState.outcomeUnknown = true
  mergeState.unknownSymbol = input.symbol
  mergeState.unknownSourceOrderIds = Array.isArray(input.sourceOrderIds)
    ? [...input.sourceOrderIds]
    : []
  logOperation({
    logger,
    stage: "merge.reconciliation-required",
    status: "unknown",
    identity,
    sourceOrderIds: input.sourceOrderIds,
    symbol: input.symbol,
    result,
    reasonCode: "UNKNOWN_MUTATION_OUTCOME",
  })
}

function createExecutionMergeMethod({ createMerger, brokerPort, identity, logger, mergeState }) {
  return async function mergeOrders(input = {}) {
    const normalizedInput = normalizeMergeInput(input)
    const rejected = rejectExecutionRequest({
      input: normalizedInput,
      brokerPort,
      mergeState,
      logger,
      identity,
    })
    if (rejected) {
      return rejected
    }
    mergeState.inProgress = true
    try {
      const result = await runMergeExecution({
        createMerger,
        input: normalizedInput,
        logger,
        identity,
      })
      quarantineUnknownOutcome({
        result,
        input: normalizedInput,
        mergeState,
        logger,
        identity,
      })
      return result
    } finally {
      mergeState.inProgress = false
    }
  }
}

function createScopedMergeMethods({ createMerger, brokerPort, identity, logger, mergeState }) {
  return {
    previewMergeOrders: createPreviewMergeMethod({
      createMerger,
      brokerPort,
      identity,
      logger,
      mergeState,
    }),
    mergeOrders: createExecutionMergeMethod({
      createMerger,
      brokerPort,
      identity,
      logger,
      mergeState,
    }),
  }
}

async function createWorkspaceSnapshot({ brokerPort, workspaceMerger, identity, allowOrderMutations, mergeState, symbol }) {
  let markets
  try {
    markets = await brokerPort.getExchangeMarkets()
  } catch (cause) {
    return {
      ok: false,
      error: {
        code: "BINANCE_SPOT_MERGE_MARKET_CATALOG_UNAVAILABLE",
        message: "The Binance Spot market catalog could not be loaded.",
        cause,
      },
    }
  }
  if (markets?.ok !== true || !Array.isArray(markets.data)) {
    return {
      ok: false,
      error: {
        code: markets?.errors?.[0]?.code ?? "BINANCE_SPOT_MERGE_MARKET_CATALOG_UNAVAILABLE",
        message: markets?.errors?.[0]?.message ?? "The Binance Spot market catalog could not be verified.",
      },
    }
  }

  let mergeableOrders = { ok: true, data: [] }
  if (typeof symbol === "string" && symbol.trim()) {
    mergeableOrders = await workspaceMerger.listMergeableOrders({
      symbol: symbol.trim().toUpperCase(),
    })
  }
  if (mergeableOrders?.ok !== true || !Array.isArray(mergeableOrders.data)) {
    return {
      ok: false,
      error: {
        code: mergeableOrders?.errors?.[0]?.code ?? "BINANCE_SPOT_MERGE_ORDERS_UNAVAILABLE",
        message: mergeableOrders?.errors?.[0]?.message ?? "Binance mergeable orders could not be verified.",
      },
    }
  }

  const status = createStatus({
    brokerPort,
    identity,
    allowOrderMutations,
    mergeState,
  })
  return {
    ok: true,
    data: {
      provider: "binance",
      marketType: "spot",
      providerInstanceId: identity.providerInstanceId,
      accountId: identity.accountId,
      environment: identity.environment,
      connected: true,
      userDataReady: status.userDataReady,
      userDataStatus: {
        state: status.userDataReady ? "ready" : "not_ready",
      },
      allowLiveOrderMutations: status.orderMutationAuthorized,
      orderMutationState: status.orderMutationState,
      mergeAvailable: true,
      reconciliationSupported: false,
      data: {
        markets,
        mergeableOrders,
      },
      observedAt: new Date().toISOString(),
    },
  }
}

function createMultiAccountAdapter({ runtime, env, logger }) {
  const runtimes = runtime.accountRuntimes.filter(accountRuntime =>
    accountRuntime?.providerType === "binance"
      && typeof accountRuntime.getTradingConsoleMergePort === "function")
  const adapters = runtimes.map(accountRuntime => createBinanceSpotMergeConsoleAdapter({
    runtime: accountRuntime,
    env,
    logger,
  }))
  const availableAdapters = adapters.filter(adapter => adapter.available === true)

  function resolveAdapter(input) {
    return availableAdapters.find(adapter => {
      const status = adapter.getStatus()
      return status.providerInstanceId === input?.providerInstanceId
        && status.accountId === input?.accountId
        && status.environment === input?.environment
    })
  }

  if (availableAdapters.length === 1) {
    return availableAdapters[0]
  }

  return Object.freeze({
    available: availableAdapters.length > 0,
    provider: "binance",
    marketType: "spot",
    getWorkspace: async () => ({
      ok: false,
      error: {
        code: "BINANCE_SPOT_ACCOUNT_SELECTION_REQUIRED",
        message: "The Trading page supports one active Binance Spot account. Use Open Orders to merge across multiple Binance accounts.",
      },
    }),
    getStatus: () => Object.freeze({
      available: availableAdapters.length > 0,
      provider: "binance",
      marketType: "spot",
      accounts: availableAdapters.map(adapter => adapter.getStatus()),
    }),
    listMergeableOrders: async input => {
      const results = await Promise.all(availableAdapters.map(adapter =>
        adapter.listMergeableOrders(input)))
      const failed = results.find(result => result?.ok !== true || !Array.isArray(result.data))
      if (failed) {
        return failed
      }
      return {
        ok: true,
        data: results.flatMap(result => result.data),
      }
    },
    previewMergeOrders: async input => {
      const adapter = resolveAdapter(input)
      return adapter
        ? adapter.previewMergeOrders(input)
        : accountScopeFailure(),
    },
    mergeOrders: async input => {
      const adapter = resolveAdapter(input)
      return adapter
        ? adapter.mergeOrders(input)
        : accountScopeFailure(),
    },
    close: async () => {
      await Promise.all(availableAdapters.map(adapter => adapter.close?.()))
    },
  })
}

function getMergeState(runtime) {
  let mergeState = mergeStatesByRuntime.get(runtime)
  if (!mergeState) {
    mergeState = {
      inProgress: false,
      outcomeUnknown: false,
      unknownSymbol: null,
      unknownSourceOrderIds: [],
    }
    mergeStatesByRuntime.set(runtime, mergeState)
  }
  return mergeState
}

function readCapability(read) {
  try {
    return read() === true
  } catch {
    return false
  }
}

function createStatus({ brokerPort, identity, allowOrderMutations, mergeState }) {
  const userDataReady = typeof brokerPort.isUserDataReady === "function"
    ? readCapability(() => brokerPort.isUserDataReady())
    : readCapability(() => brokerPort.isMutationReady())
  const mutationReady = readCapability(() => brokerPort.isMutationReady()) && allowOrderMutations
  let orderMutationState = "BLOCKED"
  if (mergeState.outcomeUnknown) {
    orderMutationState = "RECONCILIATION_REQUIRED"
  } else if (mergeState.inProgress) {
    orderMutationState = "IN_PROGRESS"
  } else if (mutationReady) {
    orderMutationState = "READY"
  }
  return {
    available: true,
    provider: "binance",
    marketType: "spot",
    environment: identity.environment,
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    userDataReady,
    orderMutationAuthorized: allowOrderMutations,
    orderMutationState,
  }
}

/**
 * Compose the Binance Spot manual-order merge use case over the active Harvester
 * broker runtime. This adapter does not create a second broker connection.
 */
export function createBinanceSpotMergeConsoleAdapter({
  runtime,
  env = process.env,
  logger,
} = {}) {
  if (Array.isArray(runtime?.accountRuntimes)) {
    return createMultiAccountAdapter({
      runtime,
      env,
      logger,
    })
  }
  if (runtime?.providerType !== "binance" || typeof runtime.getTradingConsoleMergePort !== "function") {
    return createUnavailableAdapter()
  }
  const brokerPort = runtime.getTradingConsoleMergePort()
  if (!brokerPort) {
    return createUnavailableAdapter()
  }

  const identity = {
    providerType: brokerPort.providerType,
    providerInstanceId: brokerPort.providerInstanceId,
    accountId: brokerPort.accountId,
    environment: brokerPort.environment,
  }
  const allowOrderMutations = env.BINANCE_TRADING_CONSOLE_ALLOW_ORDER_MUTATIONS === "true"
  const createMerger = () => {
    const port = createBinanceSpotMergePort({
      broker: brokerPort,
      identity,
      allowOrderMutations,
      logger,
    })
    return {
      port,
      merger: createOrderMerger({ port }),
    }
  }
  const workspaceMerger = createMerger().merger
  const mergeState = getMergeState(runtime)
  const methods = createScopedMergeMethods({
    createMerger,
    brokerPort,
    identity,
    logger,
    mergeState,
  })

  return Object.freeze({
    available: true,
    provider: "binance",
    marketType: "spot",
    getStatus: () => createStatus({
      brokerPort,
      identity,
      allowOrderMutations,
      mergeState,
    }),
    getWorkspace: ({ symbol } = {}) => createWorkspaceSnapshot({
      brokerPort,
      workspaceMerger,
      identity,
      allowOrderMutations,
      mergeState,
      symbol,
    }),
    reconcile: async () => ({
      ok: false,
      error: {
        code: "BINANCE_SPOT_RECONCILIATION_AUTOMATIC",
        message: "Binance Spot private-session readiness is managed by Harvester and cannot be manually reconciled from this page.",
      },
    }),
    placeOrder: async () => ({
      ok: false,
      mutationOutcome: "NOT_SENT",
      orderOutcome: "NOT_SENT",
      errors: [{
        code: "BINANCE_SPOT_MANUAL_ORDER_ENTRY_NOT_ENABLED",
        message: "Manual Binance order entry is not enabled in this delivery. Use the verified merge workflow.",
      }],
    }),
    listMergeableOrders: workspaceMerger.listMergeableOrders,
    ...methods,
    close: async () => undefined,
  })
}
