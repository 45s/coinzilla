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

export function logOperation(input) {
  const record = createOperationLogRecord(input)
  writeOperationLog({
    logger: input.logger,
    stage: input.stage,
    status: input.status,
    record,
  })
}
