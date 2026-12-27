import { addDecimal, assertDecimalString, compareDecimal } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"




function requireString({ value, field }) {
  if (typeof value !== "string" || !value.trim()) {throw new TypeError(`${field} must be a non-empty string`)}
  return value.trim()
}

function requireDecimal({ value, field, positive = false }) {
  if (typeof value !== "string") {throw new TypeError(`${field} must be an exact decimal string`)}
  assertDecimalString({ value,
field })
  if (compareDecimal({ left: value,
right: "0" }) < (positive ? 1 : 0)) {
    throw new RangeError(field + (positive ? " must be positive" : " must be non-negative"))
  }
  return value
}

function requireObject({ value, field }) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${field} must be an object`)
  }
  return value
}

function throwConservativeRecoveryCycleProjectionError({ message }) {
  const error = new Error(message)
  error.name = "StrategyRecoveryCycleProjectionError"
  error.code = "STRATEGY_RECOVERY_CYCLE_INVALID"
  throw error
}

function getConservativeJournalProjectionState({ state }) {
  state.strategyProjectionState ??= new Map()
  let strategyState = state.strategyProjectionState.get(StrategyId.COIN_GRABBER)
  if (!strategyState) {
    strategyState = {
      cycles: state.cycles ?? [],
      recoveryCycleEvaluations: state.recoveryCycleEvaluations ?? [],
      lastFullyFilledSellBySymbol: state.lastFullyFilledSellBySymbol ?? new Map(),
    }
    state.strategyProjectionState.set(StrategyId.COIN_GRABBER, strategyState)
  }
  return strategyState
}

function requireSignedDecimal({
     value,
    field 
  }) {
  if (typeof value !== "string") {throw new TypeError(`${field  } must be an exact decimal string`)}
  assertDecimalString({
     value,
field 
  })
  return value
}


function requireRecoveryDust({ value }) {
  if (value === undefined) {return undefined}
  const dust = requireObject({
     value,
field: "dust" 
  })
  if (dust.status !== "EXCHANGE_CONSTRAINED_DUST") {throw new TypeError("dust.status must be EXCHANGE_CONSTRAINED_DUST")}
  if (!["MIN_QUANTITY", "MIN_NOTIONAL", "QUANTITY_INCREMENT"].includes(dust.reason)) {
    throw new TypeError("dust.reason must identify the limiting exchange filter")
  }
  const mapped = {
    status: "EXCHANGE_CONSTRAINED_DUST",
    quantity: requireDecimal({
     value: dust.quantity,
field: "dust.quantity",
positive: true 
  }),
    reason: dust.reason,
  }
  const fields = {
    MIN_QUANTITY: ["minimumQuantity", "evaluatedQuantity"],
    MIN_NOTIONAL: ["minimumQuantity", "minimumNotional", "evaluatedQuantity", "evaluatedNotional"],
    QUANTITY_INCREMENT: ["quantityStepSize", "evaluatedQuantity"],
  }[dust.reason]
  for (const field of fields) {
    mapped[field] = requireDecimal({
     value: dust[field],
field: `dust.${  field}` 
  })
    if (["minimumQuantity", "minimumNotional", "quantityStepSize"].includes(field) &&
        compareDecimal({
     left: mapped[field],
right: "0" 
  }) <= 0) {
      throw new RangeError(`dust.${  field  } must be positive`)
    }
  }
  if (dust.reason === "MIN_QUANTITY" &&
      compareDecimal({
     left: mapped.evaluatedQuantity,
right: mapped.minimumQuantity 
  }) >= 0) {
    throw new RangeError("dust MIN_QUANTITY evidence does not prove the quantity is below the minimum")
  }
  if (dust.reason === "MIN_NOTIONAL" &&
      (compareDecimal({
     left: mapped.evaluatedQuantity,
right: mapped.minimumQuantity 
  }) < 0 ||
       compareDecimal({
     left: mapped.evaluatedNotional,
right: mapped.minimumNotional 
  }) >= 0)) {
    throw new RangeError("dust MIN_NOTIONAL evidence does not prove the notional is below the minimum")
  }
  if (dust.reason === "QUANTITY_INCREMENT" && mapped.evaluatedQuantity !== "0") {
    throw new RangeError("dust QUANTITY_INCREMENT evidence must record a zero rounded candidate")
  }
  return mapped
}


function assertRecoveryCompletionProfit({ minProfit, realizedNetProfit }) {
  if (compareDecimal({
    left: minProfit,
    right: "0.01",
  }) < 0) {
    throw new RangeError("Recovery-cycle minProfit must be at least 0.01")
  }
  if (compareDecimal({
    left: realizedNetProfit,
    right: minProfit,
  }) < 0) {
    throw new RangeError("Recovery-cycle realizedNetProfit does not meet minProfit")
  }
}


function assertRecoveryCompletionFreeQuantity({ freeQuantity, keepQuantity, dust }) {
  const expectedFreeQuantity = addDecimal({
    left: keepQuantity,
    right: dust?.quantity ?? "0",
  })
  if (compareDecimal({
    left: freeQuantity,
    right: expectedFreeQuantity,
  }) !== 0) {
    throwConservativeRecoveryCycleProjectionError({ message: "Recovery-cycle freeQuantity must equal keepQuantity plus validated dust" })
  }
}


function readRecoveryCompletionDetails({ data }) {
  const symbol = requireString({
    value: data.symbol,
    field: "symbol",
  })
  const marketId = requireString({
    value: data.marketId,
    field: "marketId",
  })
  const freeQuantity = requireDecimal({
    value: data.freeQuantity,
    field: "freeQuantity",
  })
  const keepQuantity = requireDecimal({
    value: data.keepQuantity,
    field: "keepQuantity",
  })
  const minProfit = requireDecimal({
    value: data.minProfit,
    field: "minProfit",
    positive: true,
  })
  const realizedNetProfit = requireDecimal({
    value: data.realizedNetProfit,
    field: "realizedNetProfit",
  })
  assertRecoveryCompletionProfit({
    minProfit,
    realizedNetProfit,
  })
  const dust = requireRecoveryDust({ value: data.dust })
  assertRecoveryCompletionFreeQuantity({
    freeQuantity,
    keepQuantity,
    dust,
  })
  return {
     symbol,
    marketId,
    freeQuantity,
    keepQuantity,
    minProfit,
    realizedNetProfit,
    dust 
  }
}


function requireCompletedRecoverySell({ symbol, state }) {
  const completedSellOrder = getConservativeJournalProjectionState({ state }).lastFullyFilledSellBySymbol.get(symbol)
  if (!completedSellOrder) {
    throwConservativeRecoveryCycleProjectionError({ message: `Recovery-cycle completion has no preceding fully filled Harvester SELL order for ${symbol}` })
  }
  if (completedSellOrder.outcome === "BLOCKED") {
    throwConservativeRecoveryCycleProjectionError({ message: `Recovery-cycle completion follows a blocked non-completion outcome for ${symbol}` })
  }
  return completedSellOrder
}


function recordRecoveryCycleCompletion({ details, completedSellOrder, sequence, state }) {
  const strategyState = getConservativeJournalProjectionState({ state })
  strategyState.cycles.push({
    symbol: details.symbol,
    marketId: details.marketId,
    freeQuantity: details.freeQuantity,
    keepQuantity: details.keepQuantity,
    minProfit: details.minProfit,
    realizedNetProfit: details.realizedNetProfit,
    ...(details.dust === undefined ? {} : {
     dust: details.dust 
  }),
    completedOrderClientId: completedSellOrder.clientOrderId,
    completedOrderBrokerOrderId: completedSellOrder.brokerOrderId,
    sequence,
  })
  strategyState.lastFullyFilledSellBySymbol.delete(details.symbol)
}


export function handleRecoveryCompletedEvent({ data, sequence, state }) {
  const details = readRecoveryCompletionDetails({ data })
  const completedSellOrder = requireCompletedRecoverySell({
    symbol: details.symbol,
    state,
  })
  recordRecoveryCycleCompletion({
    details,
    completedSellOrder,
    sequence,
    state,
  })
}


function validateContinueSellThroughReason({
     reason,
    realizedNetProfit,
    activeQuantity,
    keepQuantity,
    minProfit 
  }) {
  if (!["RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH", "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY"].includes(reason)) {
    throwConservativeRecoveryCycleProjectionError({ message: "CONTINUE_SELL_THROUGH has an unsupported reason" })
  }
  if (compareDecimal({
     left: activeQuantity,
    right: keepQuantity 
  }) <= 0) {
    throwConservativeRecoveryCycleProjectionError({ message: "CONTINUE_SELL_THROUGH requires active inventory above keepQuantity" })
  }
  if (
    reason === "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY" &&
    compareDecimal({
     left: realizedNetProfit,
    right: minProfit 
  }) >= 0
  ) {
    throwConservativeRecoveryCycleProjectionError({ message: "Profit-target continuation requires realized profit below minProfit" })
  }
  if (
    reason === "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH" &&
    compareDecimal({
     left: realizedNetProfit,
    right: minProfit 
  }) < 0
  ) {
    throwConservativeRecoveryCycleProjectionError({ message: "Residual sell-through requires realized profit to meet minProfit" })
  }
}


function validateBlockedRecoveryCycleReason({
     reason,
    realizedNetProfit,
    minProfit 
  }) {
  if (["RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH", "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY"].includes(reason)) {
    throwConservativeRecoveryCycleProjectionError({ message: "BLOCKED cannot use a residual sell-through reason" })
  }
  if (
    reason === "RECOVERY_SELL_FAILED_MIN_PROFIT" &&
    compareDecimal({
     left: realizedNetProfit,
    right: minProfit 
  }) >= 0
  ) {
    throwConservativeRecoveryCycleProjectionError({ message: "RECOVERY_SELL_FAILED_MIN_PROFIT requires realized profit below minProfit" })
  }
}


function validateRecoveryCycleNonCompletionReason({
  outcome,
  reason,
  realizedNetProfit,
  activeQuantity,
  keepQuantity,
  minProfit,
}) {
  if (outcome === "CONTINUE_SELL_THROUGH") {
    validateContinueSellThroughReason({
     reason,
    realizedNetProfit,
    activeQuantity,
    keepQuantity,
    minProfit 
  })
    return
  }
  validateBlockedRecoveryCycleReason({
     reason,
    realizedNetProfit,
    minProfit 
  })
}


function mapRecoveryNonCompletionMetrics({ data }) {
  const reason = requireString({
    value: data.reason,
    field: "reason",
  })
  const realizedNetProfit = requireSignedDecimal({
    value: data.realizedNetProfit,
    field: "realizedNetProfit",
  })
  const activeQuantity = requireDecimal({
    value: data.activeQuantity,
    field: "activeQuantity",
  })
  const keepQuantity = requireDecimal({
    value: data.keepQuantity,
    field: "keepQuantity",
  })
  const minProfit = requireDecimal({
    value: data.minProfit,
    field: "minProfit",
    positive: true,
  })
  if (compareDecimal({
    left: minProfit,
    right: "0.01",
  }) < 0) {
    throw new RangeError("Recovery-cycle minProfit must be at least 0.01")
  }
  validateRecoveryCycleNonCompletionReason({
    outcome: data.outcome,
    reason,
    realizedNetProfit,
    activeQuantity,
    keepQuantity,
    minProfit,
  })
  return {
    reason,
    realizedNetProfit,
    activeQuantity,
    keepQuantity,
    minProfit,
  }
}


function resolveRecoveryNonCompletionDetails({ data }) {
  if (!["CONTINUE_SELL_THROUGH", "BLOCKED"].includes(data.outcome)) {
    throw new TypeError("Recovery-cycle non-completion outcome is invalid")
  }
  const metrics = mapRecoveryNonCompletionMetrics({ data })
  return {
    symbol: requireString({
      value: data.symbol,
      field: "symbol",
    }),
    marketId: requireString({
      value: data.marketId,
      field: "marketId",
    }),
    sellOrderClientId: requireString({
      value: data.sellOrderClientId,
      field: "sellOrderClientId",
    }),
    sellOrderBrokerOrderId: requireString({
      value: data.sellOrderBrokerOrderId,
      field: "sellOrderBrokerOrderId",
    }),
    outcome: data.outcome,
    ...metrics,
  }
}


export function handleRecoveryNotCompletedEvent({
     data,
    sequence,
    state 
  }) {
  const details = resolveRecoveryNonCompletionDetails({ data })
  const strategyState = getConservativeJournalProjectionState({ state })
  const pendingSell = strategyState.lastFullyFilledSellBySymbol.get(details.symbol)
  if (
    !pendingSell ||
    pendingSell.clientOrderId !== details.sellOrderClientId ||
    pendingSell.brokerOrderId !== details.sellOrderBrokerOrderId
  ) {
    throwConservativeRecoveryCycleProjectionError({ message: `Recovery-cycle non-completion does not match the latest fully filled SELL order for ${details.symbol}` })
  }
  if (pendingSell.outcome === "BLOCKED") {
    throwConservativeRecoveryCycleProjectionError({ message: `Recovery-cycle SELL already has a terminal BLOCKED outcome for ${details.symbol}` })
  }
  strategyState.recoveryCycleEvaluations.push(Object.freeze({
    ...details,
    sequence,
  }))
  pendingSell.outcome = details.outcome
}


export function recordConservativeFullyFilledSell({ order, sequence, state }) {
  if (
    order.side !== "SELL" ||
    state.isStrategyManagedSellOrder?.({ order }) === true ||
    compareDecimal({ left: order.cumulativeFillQuantity,
right: order.quantity }) !== 0
  ) {
    return
  }
  const strategyState = getConservativeJournalProjectionState({ state })
  const previous = strategyState.lastFullyFilledSellBySymbol.get(order.symbol)
  if (previous && previous.outcome !== "CONTINUE_SELL_THROUGH") {
    throwConservativeRecoveryCycleProjectionError({
      message: `Multiple fully filled Harvester SELL orders require an explicit continue-sell-through outcome for ${order.symbol}`,
    })
  }
  strategyState.lastFullyFilledSellBySymbol.set(order.symbol, {
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    sequence,
  })
}

export function assertConservativeRecoveryProjectionComplete({ state }) {
  const strategyState = getConservativeJournalProjectionState({ state })
  for (const [symbol, pendingSell] of strategyState.lastFullyFilledSellBySymbol) {
    if (pendingSell.outcome === undefined) {
      throwConservativeRecoveryCycleProjectionError({
        message: `fully filled SELL has no explicit recovery-cycle outcome for ${symbol}`,
      })
    }
  }
}

export function createConservativeRecoveryProjection({ state }) {
  const strategyState = getConservativeJournalProjectionState({ state })
  const recoveryCycles = Object.freeze(strategyState.cycles.map((cycle) => Object.freeze({ ...cycle })))
  return {
    requiresExchangeReconciliation: recoveryCycles.length > 0,
    recoveryCycles,
    recoveryCycleEvaluations: Object.freeze(
      strategyState.recoveryCycleEvaluations.map((evaluation) => Object.freeze({ ...evaluation })),
    ),
  }
}
