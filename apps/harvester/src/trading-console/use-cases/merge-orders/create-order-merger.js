import { calculateMergedLimitOrder } from "../../domain/calculate-merged-limit-order.js"

function failure({ code, message, data, mutationOutcome = "NOT_SENT" } = {}) {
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

function isOpen(order) {
  return order?.status === "OPEN" || order?.status === "PARTIALLY_FILLED"
}

function sameExchangeOrder({ left, right } = {}) {
  return left?.brokerOrderId === right?.brokerOrderId
    && left?.symbol === right?.symbol
    && left?.side === right?.side
}

function sameAccountScope({ left, right } = {}) {
  return left?.providerInstanceId === right?.providerInstanceId
    && left?.accountId === right?.accountId
    && left?.environment === right?.environment
}

function sameOrderIdentity({ left, right } = {}) {
  return sameExchangeOrder({
    left,
    right,
  }) && sameAccountScope({
    left,
    right,
  })
}

function sameQuantities({ left, right } = {}) {
  return left?.originalQuantity === right?.originalQuantity
    && left?.remainingQuantity === right?.remainingQuantity
    && left?.executedQuantity === right?.executedQuantity
}

function sameOrderTerms({ left, right } = {}) {
  return left?.type === right?.type
    && left?.limitPrice === right?.limitPrice
    && left?.timeInForce === right?.timeInForce
    && left?.expiryTime === right?.expiryTime
}

function sameExecutionPolicy({ left, right } = {}) {
  return JSON.stringify(left?.executionPolicy ?? null)
    === JSON.stringify(right?.executionPolicy ?? null)
}

function sameReplacementPolicy({ left, right } = {}) {
  return sameOrderTerms({
    left,
    right,
  }) && sameExecutionPolicy({
    left,
    right,
  })
}

function sameExecutionDetails({ left, right } = {}) {
  return sameQuantities({
      left,
      right,
    })
    && sameReplacementPolicy({
      left,
      right,
    })
}

function normalizeSourceOrderIds(sourceOrderIds) {
  if (!Array.isArray(sourceOrderIds) || sourceOrderIds.length < 2
    || sourceOrderIds.some(id => typeof id !== "string" || id.trim() === "")) {
    return null
  }
  const ids = sourceOrderIds.map(id => id.trim())
  return new Set(ids).size === ids.length ? ids : null
}

function hasRequiredOrderIdentity(order) {
  const requiredFields = [
    order?.brokerOrderId,
    order?.providerInstanceId,
    order?.accountId,
    order?.environment,
    order?.symbol,
    order?.side,
  ]
  return requiredFields.every(value => typeof value === "string" && value.trim() !== "")
}

function indexSelectedOrders(orders) {
  const byId = new Map()
  for (const order of orders) {
    const id = order?.brokerOrderId
    if (!hasRequiredOrderIdentity(order) || byId.has(id)) {
      return failure({
        code: "TRADING_CONSOLE_MERGE_PREFLIGHT_INVALID",
        message: "The broker returned missing or duplicate order identities.",
      })
    }
    byId.set(id, order)
  }
  return {
    ok: true,
    data: byId,
  }
}

function resolveSelectedOrders({ sourceOrderIds, byId }) {
  const missing = sourceOrderIds.some(id => !byId.has(id))
  if (byId.size !== sourceOrderIds.length || missing) {
    return failure({
      code: "TRADING_CONSOLE_MERGE_SOURCE_ORDERS_CHANGED",
      message: "At least one selected order is no longer available. Refresh and select again.",
    })
  }
  const orders = sourceOrderIds.map(id => byId.get(id))
  if (!orders.every(isOpen)) {
    return failure({
      code: "TRADING_CONSOLE_MERGE_SOURCE_ORDERS_CHANGED",
      message: "Only currently open source orders can be merged.",
    })
  }
  return {
    ok: true,
    data: orders,
  }
}

function readSelectedOrdersFailure(result) {
  return failure({
    code: result?.errors?.[0]?.code ?? "TRADING_CONSOLE_MERGE_PREFLIGHT_FAILED",
    message: result?.errors?.[0]?.message
      ?? "The broker could not verify the selected orders.",
  })
}

async function readSelectedOrders({ port, sourceOrderIds } = {}) {
  let result
  try {
    result = await port.readOrders({ sourceOrderIds })
  } catch {
    return failure({
      code: "TRADING_CONSOLE_MERGE_PREFLIGHT_FAILED",
      message: "The broker could not verify the selected orders.",
    })
  }
  if (result?.ok !== true || !Array.isArray(result.data)) {
    return readSelectedOrdersFailure(result)
  }
  const indexed = indexSelectedOrders(result.data)
  if (!indexed.ok) {
    return indexed
  }
  return resolveSelectedOrders({
    sourceOrderIds,
    byId: indexed.data,
  })
}

async function readMarketRules({ port, symbol } = {}) {
  let result
  try {
    result = await port.readMarketRules({ symbol })
  } catch {
    return failure({
      code: "TRADING_CONSOLE_MERGE_MARKET_RULES_UNAVAILABLE",
      message: "Current exchange market rules could not be verified.",
    })
  }
  if (result?.ok !== true || !result.data || typeof result.data !== "object"
    || result.data.symbol !== symbol) {
    return failure({
      code: "TRADING_CONSOLE_MERGE_MARKET_RULES_UNAVAILABLE",
      message: "Current exchange market rules could not be verified.",
    })
  }
  return {
    ok: true,
    data: result.data,
  }
}

async function prepareMerge({ port, calculate, sourceOrderIds } = {}) {
  const ids = normalizeSourceOrderIds(sourceOrderIds)
  if (!ids) {
    return failure({
      code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
      message: "Select at least two distinct broker order IDs.",
    })
  }
  const selected = await readSelectedOrders({
    port,
    sourceOrderIds: ids,
  })
  if (!selected.ok) {
    return selected
  }
  const symbol = selected.data[0]?.symbol
  if (typeof symbol !== "string" || selected.data.some(order => order.symbol !== symbol)) {
    return failure({
      code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
      message: "All selected orders must belong to the same market.",
    })
  }
  const rules = await readMarketRules({
    port,
    symbol,
  })
  if (!rules.ok) {
    return rules
  }
  try {
    const calculation = calculate({
      orders: selected.data,
      marketRules: rules.data,
    })
    return {
      ok: true,
      data: {
        sourceOrders: selected.data,
        marketRules: rules.data,
        calculation,
      },
    }
  } catch (error) {
    return failure({
      code: error?.code ?? "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
      message: error?.message ?? "The selected orders cannot be merged.",
    })
  }
}

async function verifyPreflight({ port, orders } = {}) {
  const current = await readSelectedOrders({
    port,
    sourceOrderIds: orders.map(order => order.brokerOrderId),
  })
  if (!current.ok) {
    return current
  }
  const unchanged = orders.every(order => {
    const observed = current.data.find(item => item.brokerOrderId === order.brokerOrderId)
    return sameOrderIdentity({
      left: order,
      right: observed,
    }) && isOpen(observed) && sameExecutionDetails({
      left: order,
      right: observed,
    })
  })
  if (!unchanged) {
    return failure({
      code: "TRADING_CONSOLE_MERGE_SOURCE_ORDERS_CHANGED",
      message: "A selected order changed after preview. Refresh and preview again.",
    })
  }
  return {
    ok: true,
    data: current.data,
  }
}

function cancellationFailure({
  code,
  message,
  cancelled,
  source,
  field,
  mutationOutcome = cancelled.length > 0 ? "UNKNOWN" : "NOT_SENT",
} = {}) {
  return failure({
    code,
    message,
    mutationOutcome,
    data: {
      cancelledOrderIds: cancelled.map(order => order.brokerOrderId),
      [field]: source.brokerOrderId,
    },
  })
}

async function verifyCancellation({ port, source, cancelled } = {}) {
  let result
  try {
    result = await port.readOrders({ sourceOrderIds: [source.brokerOrderId] })
  } catch {
    result = null
  }
  const observed = result?.ok === true && Array.isArray(result.data)
    ? result.data.find(order => order?.brokerOrderId === source.brokerOrderId)
    : null
  if (observed && !sameQuantities({
    left: source,
    right: observed,
  })) {
    return cancellationFailure({
      code: "TRADING_CONSOLE_MERGE_SOURCE_FILLED_DURING_CANCEL",
      message: "A source order filled during cancellation. Reconcile balances and orders before merging.",
      cancelled,
      source,
      field: "changedOrderId",
      mutationOutcome: "UNKNOWN",
    })
  }
  if (!observed || !["CANCELED", "CANCELLED"].includes(observed.status)
    || !sameOrderIdentity({
      left: source,
      right: observed,
    })
    || !sameExecutionDetails({
      left: source,
      right: observed,
    })) {
    return cancellationFailure({
      code: "TRADING_CONSOLE_MERGE_CANCELLATION_UNVERIFIED",
      message: "The broker did not confirm the exact canceled source order. No replacement was submitted.",
      cancelled,
      source,
      field: "unresolvedOrderId",
      mutationOutcome: "UNKNOWN",
    })
  }
  return {
    ok: true,
    data: observed,
  }
}

async function cancelAndVerify({ port, orders } = {}) {
  const cancelled = []
  for (const source of orders) {
    let outcome
    let outcomeUnknown = false
    try {
      outcome = await port.cancelOrder({
        brokerOrderId: source.brokerOrderId,
        symbol: source.symbol,
      })
    } catch {
      outcomeUnknown = true
    }
    if (outcomeUnknown || ["UNKNOWN", "OUTCOME_UNKNOWN"].includes(outcome?.mutationOutcome)) {
      return cancellationFailure({
        code: "TRADING_CONSOLE_MERGE_CANCELLATION_OUTCOME_UNKNOWN",
        message: "A cancellation outcome is unknown. Reconcile open orders before any replacement is submitted.",
        cancelled,
        source,
        field: "unresolvedOrderId",
        mutationOutcome: "UNKNOWN",
      })
    }
    if (outcome?.ok !== true && outcome?.mutationOutcome !== "CONFIRMED") {
      return cancellationFailure({
        code: "TRADING_CONSOLE_MERGE_CANCELLATION_REJECTED",
        message: "The broker rejected a cancellation. No replacement was submitted.",
        cancelled,
        source,
        field: "rejectedOrderId",
      })
    }
    const verified = await verifyCancellation({
      port,
      source,
      cancelled,
    })
    if (!verified.ok) {
      return verified
    }
    cancelled.push(verified.data)
  }
  return {
    ok: true,
    data: cancelled,
  }
}

function matchesReplacementTerms({ order, replacement } = {}) {
  return order.symbol === replacement.symbol
    && order.side === replacement.side
    && order.type === "LIMIT"
    && order.originalQuantity === replacement.quantity
    && order.limitPrice === replacement.price
    && order.timeInForce === replacement.timeInForce
    && order.expiryTime === replacement.expiryTime
    && sameExecutionPolicy({
      left: order,
      right: replacement,
    })
}

function isVerifiedReplacement({ order, replacement, source } = {}) {
  const hasIdentity = typeof order?.brokerOrderId === "string"
    && order.brokerOrderId.trim() !== ""
  return hasIdentity
    && matchesReplacementTerms({
      order,
      replacement,
    })
    && sameAccountScope({
      left: order,
      right: source,
    })
}

function replacementSubmissionConfirmed({ submission, replacement, source }) {
  return submission?.ok === true
    && submission.mutationOutcome === "CONFIRMED"
    && submission.orderOutcome === "CONFIRMED"
    && isVerifiedReplacement({
      order: submission.data,
      replacement,
      source,
    })
}

function replacementSubmissionFailure({ submission, replacement, cancelled }) {
  const knownOutcome = ["NOT_SENT", "REJECTED"]
  const mutationOutcome = knownOutcome.includes(submission?.mutationOutcome)
    ? submission.mutationOutcome
    : "UNKNOWN"
  const orderOutcome = knownOutcome.includes(submission?.orderOutcome)
    ? submission.orderOutcome
    : "UNKNOWN"
  return {
    ok: false,
    mutationOutcome,
    orderOutcome,
    error: submission?.error ?? {
      code: "TRADING_CONSOLE_MERGE_REPLACEMENT_OUTCOME_UNKNOWN",
      message: "Source orders were canceled but the exact replacement order was not authoritatively confirmed. Reconcile broker orders before retrying.",
    },
    data: {
      replacement,
      cancelledOrderIds: cancelled.map(order => order.brokerOrderId),
    },
  }
}

async function submitReplacement({ port, replacement, cancelled } = {}) {
  let submission
  try {
    submission = await port.submitOrder({
      symbol: replacement.symbol,
      side: replacement.side,
      orderType: "LIMIT",
      quantity: replacement.quantity,
      price: replacement.price,
      timeInForce: replacement.timeInForce,
      ...(replacement.expiryTime === undefined
        ? {}
        : { expiryTime: replacement.expiryTime }),
      ...(replacement.executionPolicy === undefined
        ? {}
        : { executionPolicy: replacement.executionPolicy }),
      sourceOrderIds: replacement.sourceOrderIds,
    })
  } catch {
    submission = null
  }
  const confirmed = replacementSubmissionConfirmed({
    submission,
    replacement,
    source: cancelled[0],
  })
  if (!confirmed) {
    return replacementSubmissionFailure({
      submission,
      replacement,
      cancelled,
    })
  }
  return {
    ok: true,
    mutationOutcome: "CONFIRMED",
    orderOutcome: "CONFIRMED",
    data: {
      replacement,
      cancelledOrderIds: cancelled.map(order => order.brokerOrderId),
      replacementOrder: submission.data,
    },
  }
}

function hasMergeOrderIdentity({
    order,
    symbol,
    identities,
  }) {
  return typeof order?.brokerOrderId === "string"
    && order.brokerOrderId.trim() !== ""
    && !identities.has(order.brokerOrderId)
    && order.symbol === symbol
}

function hasMergeOrderDetails(order) {
  return order.type === "LIMIT"
    && isOpen(order)
    && typeof order.providerInstanceId === "string"
    && order.providerInstanceId.trim() !== ""
    && typeof order.accountId === "string"
    && order.accountId.trim() !== ""
    && typeof order.environment === "string"
    && order.environment.trim() !== ""
}

function hasMergeOrderAmounts(order) {
  return typeof order.originalQuantity === "string"
    && typeof order.executedQuantity === "string"
    && typeof order.remainingQuantity === "string"
    && typeof order.limitPrice === "string"
    && typeof order.timeInForce === "string"
    && order.timeInForce.trim() !== ""
}

function isValidMergeableOrder({ order, symbol, identities }) {
  const valid = hasMergeOrderIdentity({
    order,
    symbol,
    identities,
  })
    && hasMergeOrderDetails(order)
    && hasMergeOrderAmounts(order)
  if (valid) {
    identities.add(order.brokerOrderId)
  }
  return valid
}

function createMergeableOrdersReader({ port }) {
  return async function listMergeableOrders({ symbol } = {}) {
    if (typeof symbol !== "string" || symbol.trim() === "") {
      return failure({
        code: "TRADING_CONSOLE_MERGE_MARKET_REQUIRED",
        message: "Select a market before loading mergeable orders.",
      })
    }
    let result
    try {
      result = await port.listMergeableOrders({ symbol })
    } catch {
      result = null
    }
    if (result?.ok !== true || !Array.isArray(result.data)) {
      return failure({
        code: result?.errors?.[0]?.code ?? "TRADING_CONSOLE_MERGE_ORDERS_UNAVAILABLE",
        message: result?.errors?.[0]?.message
          ?? "The broker cannot provide an authoritative mergeable-order snapshot.",
      })
    }
    const identities = new Set()
    const valid = result.data.every(order => isValidMergeableOrder({
      order,
      symbol,
      identities,
    }))
    if (!valid) {
      return failure({
        code: "TRADING_CONSOLE_MERGE_ORDERS_INVALID",
        message: "The broker returned an incomplete or inconsistent normalized mergeable-order snapshot.",
      })
    }
    return {
    ok: true,
    data: result.data,
  }
  }
}

function createMergePreview({ port, calculate, state }) {
  return async function previewOrders({ sourceOrderIds } = {}) {
    if (state.running) {
      return failure({
        code: "TRADING_CONSOLE_MERGE_IN_PROGRESS",
        message: "Another merge operation is already running.",
      })
    }
    const prepared = await prepareMerge({
      port,
      calculate,
      sourceOrderIds,
    })
    if (!prepared.ok) {
      return prepared
    }
    const { sourceOrders, calculation } = prepared.data
    return {
      ok: true,
      data: {
        sourceOrders: sourceOrders.map(order => ({
          brokerOrderId: order.brokerOrderId,
          symbol: order.symbol,
          side: order.side,
          type: order.type,
          status: order.status,
          remainingQuantity: order.remainingQuantity,
          limitPrice: order.limitPrice,
          timeInForce: order.timeInForce,
        })),
        replacement: calculation,
      },
    }
  }
}

function mutationNotReadyFailure() {
  return failure({
    code: "TRADING_CONSOLE_MERGE_MUTATION_NOT_READY",
    message: "Verified private-session reconciliation and explicit order-mutation authorization are required before merging.",
  })
}

function createMergeExecutor({ port, calculate, state }) {
  return async function mergeOrders({ sourceOrderIds, confirmation } = {}) {
    if (state.running) {
      return failure({
        code: "TRADING_CONSOLE_MERGE_IN_PROGRESS",
        message: "Another merge operation is already running.",
      })
    }
    let mutationReady
    try {
      mutationReady = port.isMutationReady() === true
    } catch {
      return mutationNotReadyFailure()
    }
    if (!mutationReady) {
      return mutationNotReadyFailure()
    }
    if (confirmation !== "MERGE SELECTED ORDERS") {
      return failure({
        code: "TRADING_CONSOLE_MERGE_CONFIRMATION_REQUIRED",
        message: "Explicitly confirm the order merge.",
      })
    }
    state.running = true
    try {
      const prepared = await prepareMerge({
      port,
      calculate,
      sourceOrderIds,
    })
      if (!prepared.ok) {
        return prepared
      }
      const { sourceOrders, calculation } = prepared.data
      const preflight = await verifyPreflight({
        port,
        orders: sourceOrders,
      })
      if (!preflight.ok) {
        return preflight
      }
      const cancellation = await cancelAndVerify({
        port,
        orders: preflight.data,
      })
      if (!cancellation.ok) {
        return cancellation
      }
      return await submitReplacement({
        port,
        replacement: calculation,
        cancelled: cancellation.data,
      })
    } finally {
      state.running = false
    }
  }
}

/**
 * Server-authoritative, exchange-neutral merge workflow.
 * The browser supplies only selected IDs; the broker port owns snapshots and filters.
 */
export function createOrderMerger({ port, calculate = calculateMergedLimitOrder } = {}) {
  const requiredMethods = [
    "readOrders",
    "listMergeableOrders",
    "readMarketRules",
    "cancelOrder",
    "submitOrder",
    "isMutationReady",
  ]
  const invalidPort = !port || requiredMethods.some(method => typeof port[method] !== "function")
  if (invalidPort) {
    throw new TypeError("Order merger requires authoritative reads, market rules, mutation readiness, cancel and submit operations")
  }
  const state = { running: false }
  return Object.freeze({
    listMergeableOrders: createMergeableOrdersReader({ port }),
    previewOrders: createMergePreview({
      port,
      calculate,
      state,
    }),
    mergeOrders: createMergeExecutor({
      port,
      calculate,
      state,
    }),
  })
}
