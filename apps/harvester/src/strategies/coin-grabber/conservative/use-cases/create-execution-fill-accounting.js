import { addDecimal, compareDecimal, divideDecimal } from "@coinzilla/utils"

function createProcessedFillTracker({ state } = {}) {
  return ({ fill }) => {
    const fillIds = state.processedFillIdsByOrder.get(fill.brokerOrderId) ?? new Set()
    if (fillIds.has(fill.id)) {
      return false
    }
    fillIds.add(fill.id)
    state.processedFillIdsByOrder.set(fill.brokerOrderId, fillIds)
    const fills = state.processedFillsByOrder.get(fill.brokerOrderId) ?? new Map()
    fills.set(fill.id, fill)
    state.processedFillsByOrder.set(fill.brokerOrderId, fills)
    return true
  }
}

function createExecutionFillRecorder({
  rememberProcessedFill,
  totalsByOrder,
  includeQuoteQuantity = false,
} = {}) {
  return ({ fill }) => {
    if (!rememberProcessedFill({ fill })) {
      return
    }
    const current = totalsByOrder.get(fill.brokerOrderId) ?? {
      quantity: "0",
      ...(includeQuoteQuantity ? { quoteQuantity: "0" } : {}),
      fillIds: new Set(),
    }
    current.quantity = addDecimal({
      left: current.quantity,
      right: fill.quantity.amount,
    })
    if (includeQuoteQuantity) {
      current.quoteQuantity = addDecimal({
        left: current.quoteQuantity,
        right: fill.quoteQuantity.amount,
      })
    }
    current.fillIds.add(fill.id)
    totalsByOrder.set(fill.brokerOrderId, current)
  }
}

function createExecutionFillAccounting({ state, rememberProcessedFill } = {}) {
  const recordBuyExecutionFill = createExecutionFillRecorder({
    rememberProcessedFill,
    totalsByOrder: state.buyExecutionTotals,
    includeQuoteQuantity: true,
  })
  const recordSellExecutionFill = createExecutionFillRecorder({
    rememberProcessedFill,
    totalsByOrder: state.sellExecutionTotals,
  })
  const getReconciledBuyExecutionPrice = ({ order }) => {
    const totals = state.buyExecutionTotals.get(order.brokerOrderId)
    if (!totals ||
        compareDecimal({
          left: totals.quantity,
          right: order.executedQuantity.amount,
        }) !== 0 ||
        compareDecimal({
          left: order.executedQuantity.amount,
          right: order.originalQuantity.amount,
        }) !== 0) {
      throw new Error("Completed BUY execution history does not reconcile with the filled order quantity")
    }
    return divideDecimal({
      left: totals.quoteQuantity,
      right: totals.quantity,
      scale: 18,
      rounding: "half-up",
    })
  }
  const assertReconciledSellExecution = ({ order }) => {
    const totals = state.sellExecutionTotals.get(order.brokerOrderId)
    if (!totals ||
        compareDecimal({
          left: totals.quantity,
          right: order.executedQuantity.amount,
        }) !== 0 ||
        compareDecimal({
          left: order.executedQuantity.amount,
          right: order.originalQuantity.amount,
        }) !== 0) {
      throw new Error("Completed recovery SELL execution history does not reconcile with the filled order quantity")
    }
  }
  return {
    recordBuyExecutionFill,
    getReconciledBuyExecutionPrice,
    recordSellExecutionFill,
    assertReconciledSellExecution,
  }
}

export function createConservativeExecutionFillAccounting({ state } = {}) {
  const rememberProcessedFill = createProcessedFillTracker({
    state,
  })
  return {
    rememberProcessedFill,
    ...createExecutionFillAccounting({
      state,
      rememberProcessedFill,
    }),
  }
}
