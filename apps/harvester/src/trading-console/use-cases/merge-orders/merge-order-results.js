export function failure({ code, message, data, mutationOutcome = "NOT_SENT" } = {}) {
  return {
    ok: false,
    mutationOutcome,
    orderOutcome: "NOT_SENT",
    error: {
      code,
      message,
    },
    ...(data === undefined ? {} : { data }),
  }
}

export function isOpen(order) {
  return order?.status === "OPEN" || order?.status === "PARTIALLY_FILLED"
}

export function sameExchangeOrder({ left, right } = {}) {
  return left?.brokerOrderId === right?.brokerOrderId
    && left?.symbol === right?.symbol
    && left?.side === right?.side
}

export function sameAccountScope({ left, right } = {}) {
  return left?.providerInstanceId === right?.providerInstanceId
    && left?.accountId === right?.accountId
    && left?.environment === right?.environment
}

export function sameOrderIdentity({ left, right } = {}) {
  return sameExchangeOrder({
    left,
    right,
  }) && sameAccountScope({
    left,
    right,
  })
}

export function sameQuantities({ left, right } = {}) {
  return left?.originalQuantity === right?.originalQuantity
    && left?.remainingQuantity === right?.remainingQuantity
    && left?.executedQuantity === right?.executedQuantity
}

export function sameOrderTerms({ left, right } = {}) {
  return left?.type === right?.type
    && left?.limitPrice === right?.limitPrice
    && left?.timeInForce === right?.timeInForce
    && left?.expiryTime === right?.expiryTime
}

export function sameExecutionPolicy({ left, right } = {}) {
  return JSON.stringify(left?.executionPolicy ?? null)
    === JSON.stringify(right?.executionPolicy ?? null)
}

export function sameReplacementPolicy({ left, right } = {}) {
  return sameOrderTerms({
    left,
    right,
  }) && sameExecutionPolicy({
    left,
    right,
  })
}

export function sameExecutionDetails({ left, right } = {}) {
  return sameQuantities({
      left,
      right,
    })
    && sameReplacementPolicy({
      left,
      right,
    })
}

