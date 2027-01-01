import { compareDecimal } from "@coinzilla/utils"
import { mapAccountOpenOrdersCapturedData } from "../../application/events/lifecycle-event-dtos.js"
import { withRecoveryFailure } from "./audit-persistence.js"


export async function readAccountOpenOrders({ broker, suppliedOrders }) {
  if (suppliedOrders !== undefined) {
    if (!Array.isArray(suppliedOrders)) {
      throw withRecoveryFailure({
  error: new TypeError("publishOpenOrdersSnapshot orders must be an array"),
  category: "ACCOUNTING_INTEGRITY",
  stage: "ACCOUNT_WIDE_OPEN_ORDERS_SNAPSHOT",
  retryable: false,
})
    }
    return suppliedOrders
  }
  let result
  try {
    result = await broker.getOpenOrders({})
  } catch (error) {
    throw withRecoveryFailure({
  error,
  category: "ACCOUNTING_INTEGRITY",
  stage: "ACCOUNT_WIDE_OPEN_ORDERS_READ_EXCEPTION",
  retryable: false,
})
  }
  if (result?.ok !== false && result?.ok !== true) {
    throw withRecoveryFailure({
  error: new Error("Account-wide open-orders response is missing an explicit success flag"),
  category: "ACCOUNTING_INTEGRITY",
  stage: "ACCOUNT_WIDE_OPEN_ORDERS_RESPONSE",
  retryable: false,
})
  }
  if (result.ok === false) {
    const details = result.errors?.map((error) => error?.message ?? String(error)).join("; ")
    const cause = result.errors?.find?.((error) => error instanceof Error)
    throw withRecoveryFailure({
  error: new Error(`Unable to load authoritative account-wide open orders${  details ? `: ${  details}` : ""}`, {
        cause,
      }),
  category: "REST_RECONCILIATION",
  stage: "ACCOUNT_WIDE_OPEN_ORDERS_READ",
  retryable: true,
})
  }
  if (!Array.isArray(result.data)) {
    throw withRecoveryFailure({
  error: new TypeError("Account-wide open-orders response must be an array"),
  category: "ACCOUNTING_INTEGRITY",
  stage: "ACCOUNT_WIDE_OPEN_ORDERS_SNAPSHOT",
  retryable: false,
})
  }
  return result.data
}



function isNonEmptyOrderIdentity(value) {
  return typeof value === "string" && value.trim().length > 0
}


function readOpenOrderSnapshotPrice(order) {
  return order.originalPrice ?? order.limitPrice?.amount ?? order.price?.amount ?? order.price
}


function readOpenOrderSnapshotQuantity(order) {
  return order.originalQuantity?.amount ?? order.originalQuantity
}


function readOpenOrderSnapshotIdentity(order) {
  const clientOrderId = order?.clientOrderId
  const brokerOrderId = order?.brokerOrderId ?? order?.id
  const symbol = order?.market?.symbol ?? order?.symbol
  if (
    !isNonEmptyOrderIdentity(clientOrderId) ||
    !isNonEmptyOrderIdentity(brokerOrderId) ||
    !isNonEmptyOrderIdentity(symbol)
  ) {
    return undefined
  }
  return {
    clientOrderId,
    brokerOrderId,
    symbol,
    actualPrice: readOpenOrderSnapshotPrice(order),
    actualQuantity: readOpenOrderSnapshotQuantity(order),
  }
}


function findRestoredOpenOrder({ restoredOrders, clientOrderId, brokerOrderId }) {
  return restoredOrders.find((candidate) =>
    candidate.clientOrderId === clientOrderId ||
    (candidate.brokerOrderId !== undefined && candidate.brokerOrderId === brokerOrderId))
}


function isRestoredOpenOrderEligible({ owned, brokerOrderId, matchedOwnedClientIds }) {
  if (!owned || matchedOwnedClientIds.has(owned.clientOrderId)) {
    return false
  }
  if (owned.status === "CANCELED" || owned.status === "REJECTED") {
    return false
  }
  return owned.brokerOrderId === undefined || owned.brokerOrderId === brokerOrderId
}


function matchesRestoredOpenOrderIdentity({ owned, identity }) {
  return owned.clientOrderId === identity.clientOrderId &&
    owned.market.symbol === identity.symbol &&
    owned.side === identity.order.side &&
    owned.type === identity.order.type &&
    compareDecimal({
      left: owned.originalQuantity.amount,
      right: identity.actualQuantity,
    }) === 0
}


function matchesRestoredOpenOrderPrice({ owned, actualPrice }) {
  const expectedPrice = owned.limitPrice?.amount
  if (expectedPrice === undefined) {
    return actualPrice === undefined
  }
  return actualPrice !== undefined && compareDecimal({
    left: expectedPrice,
    right: String(actualPrice),
  }) === 0
}


function isOwnedOpenOrderSnapshot({ order, restoredOrders, matchedOwnedClientIds }) {
  const identity = readOpenOrderSnapshotIdentity(order)
  if (!identity) {
    return false
  }
  const owned = findRestoredOpenOrder({
    restoredOrders,
    ...identity,
  })
  if (!isRestoredOpenOrderEligible({
    owned,
    brokerOrderId: identity.brokerOrderId,
    matchedOwnedClientIds,
  })) {
    return false
  }
  const identityMatches = matchesRestoredOpenOrderIdentity({
    owned,
    identity: {
      ...identity,
      order,
    },
  })
  const priceMatches = matchesRestoredOpenOrderPrice({
    owned,
    actualPrice: identity.actualPrice,
  })
  if (!identityMatches || !priceMatches) {
    return false
  }
  matchedOwnedClientIds.add(owned.clientOrderId)
  return true
}


export function classifyAccountOpenOrders({ orders, restoredOrders, ownershipReconciled }) {
  const matchedOwnedClientIds = new Set()
  const unownedOrders = orders.filter((order) => !isOwnedOpenOrderSnapshot({
    order,
    restoredOrders,
    matchedOwnedClientIds,
  }))
  const blockReasons = []
  if (unownedOrders.length > 0) {
    blockReasons.push(`UNOWNED_OPEN_ORDERS:${  unownedOrders.length}`)
  } else if (orders.length > 0 && !ownershipReconciled) {
    blockReasons.push("CANONICAL_ORDER_RECONCILIATION_REQUIRED")
  }
  let readiness = "READY"
  if (blockReasons.length > 0) {
    readiness = "BLOCKED"
  } else if (orders.length > 0) {
    readiness = "RECONCILED"
  }
  return {
    unownedOrders,
    blockReasons,
    readiness,
  }
}


export function createOpenOrdersAuditPayload({ phase, orders, classification, now }) {
  let dataResult
  try {
    dataResult = mapAccountOpenOrdersCapturedData({
      phase,
      observedAt: now(),
      orders,
      readiness: classification.readiness,
      blockReasons: classification.blockReasons,
    })
  } catch (error) {
    throw withRecoveryFailure({
  error,
  category: "ACCOUNTING_INTEGRITY",
  stage: "ACCOUNT_OPEN_ORDERS_AUDIT_PAYLOAD",
  retryable: false,
})
  }
  if (!dataResult?.ok) {
    throw withRecoveryFailure({
  error: dataResult?.errors?.[0] ?? new Error("Account open-orders audit payload is invalid"),
  category: "ACCOUNTING_INTEGRITY",
  stage: "ACCOUNT_OPEN_ORDERS_AUDIT_PAYLOAD",
  retryable: false,
})
  }
  return dataResult
}
