import { addDecimal, compareDecimal, subtractDecimal, toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { allocateStrategyOrderCommitments } from "../../../use-cases/strategy-order-commitments.js"

async function latchAllocationFailure({ legacyPositionReducerStopWorkflow, symbol, error } = {}) {
  let latched
  try {
    latched = await legacyPositionReducerStopWorkflow.latch({
      explanation: `Legacy Position Reducer account-wide order commitment allocation failed for ${symbol}: ${error.message}`,
    })
  } catch (latchError) {
    return toResult({
      error: new AggregateError(
        [error, latchError],
        "Legacy Position Reducer allocation failed and durable STOP could not be latched",
      ),
    })
  }
  if (latched?.ok !== true || latched.data?.durable !== true) {
    return toResult({
      error: new AggregateError(
        [error, ...(latched?.errors ?? [new Error("Durable Legacy Position Reducer STOP acknowledgement is missing")])],
        "Legacy Position Reducer allocation failed and durable STOP could not be confirmed",
      ),
    })
  }
  return toResult({ error })
}

function getLegacyPositionReducerActiveOrders({ state, marketId } = {}) {
  const registry = state?.registry
  if (typeof registry?.getActiveOrders !== "function" ||
      typeof registry?.getOwnership !== "function") {
    throw new TypeError("Legacy Position Reducer allocation requires the shared live OrderRegistry")
  }
  return registry.getActiveOrders().filter((order) => {
    if (order.market.id !== marketId) {
      return false
    }
    const ownership = registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    return ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER
  })
}

function createLegacyPositionReducerAllocationInput({ dependencies, action, snapshot, input } = {}) {
  const { state, legacyPositionReducerPairs } = dependencies
  const { symbol, marketMetadata: metadata } = input ?? {}
  const pairConfig = legacyPositionReducerPairs[symbol]
  if (!pairConfig || !metadata?.market?.id) {
    throw new TypeError("Legacy Position Reducer allocation requires the configured pair and canonical market metadata")
  }
  const planInput = snapshot?.planInput
  if (!planInput) {
    throw new TypeError("Legacy Position Reducer allocation requires a canonical lifecycle plan snapshot")
  }
  const activeBaseQuantity = addDecimal({
    left: planInput.recoveryQuantity,
    right: planInput.verifiedUnreservedLegacyQuantity,
  })
  const outstandingRecoveryAmountRaw = subtractDecimal({
    left: planInput.recoveryCostBasis,
    right: snapshot.cumulativeNetSellProceeds,
  })
  const outstandingRecoveryAmount = compareDecimal({
    left: outstandingRecoveryAmountRaw,
    right: "0",
  }) > 0 ? outstandingRecoveryAmountRaw : "0"
  return {
    dependencies: {
      state,
      allocateOrderCommitments: dependencies.allocateOrderCommitments,
      getAccountSnapshot: dependencies.getAccountSnapshot,
      getAdditionalTrackedBaseQuantity: dependencies.getAdditionalTrackedBaseQuantity,
      getAdditionalTrackedQuoteCashFlow: dependencies.getAdditionalTrackedQuoteCashFlow,
    },
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    symbol,
    metadata,
    portfolio: dependencies.getPortfolio(),
    activeOrders: getLegacyPositionReducerActiveOrders({
      state,
      marketId: metadata.market.id,
    }),
    pairConfig,
    positionId: action.positionId,
    activeBaseQuantity,
    outstandingRecoveryAmount,
    actions: [action],
  }
}

function isExactExecutableLegacyPositionReducerAction({ decision, action } = {}) {
  return decision?.executableActions?.length === 1 &&
    decision.executableActions[0] === action &&
    decision.deferredActions?.length === 0
}

function getDeferredLegacyPositionReducerReason({ decision } = {}) {
  if (decision?.executableActions?.length !== 0 ||
      decision.deferredActions?.length !== 1) {
    return undefined
  }
  return decision.deferredActions[0].reason
}

function resolveLegacyPositionReducerAllocation({ allocation, action } = {}) {
  if (allocation?.ok !== true) {
    return {
      error: allocation?.errors?.[0] ??
        new Error("Legacy Position Reducer account-wide commitment allocation returned no result"),
    }
  }
  const decision = allocation.data?.allocation
  if (isExactExecutableLegacyPositionReducerAction({
    decision,
    action,
  })) {
    return {
      allowed: true,
    }
  }
  const deferredReason = getDeferredLegacyPositionReducerReason({ decision })
  if (deferredReason) {
    return {
      allowed: false,
      skipped: true,
      reason: deferredReason,
    }
  }
  return {
    error: new Error("Legacy Position Reducer order allocation did not produce one exact executable action"),
  }
}

async function authorizeLegacyPositionReducerAction({ dependencies, action, snapshot, input } = {}) {
  const symbol = input?.symbol
  try {
    const allocationInput = createLegacyPositionReducerAllocationInput({
      dependencies,
      action,
      snapshot,
      input,
    })
    const allocation = allocateStrategyOrderCommitments(allocationInput)
    const resolved = resolveLegacyPositionReducerAllocation({
    allocation,
    action,
  })
    if (resolved.error) {
      return latchAllocationFailure({
        legacyPositionReducerStopWorkflow: dependencies.legacyPositionReducerStopWorkflow,
        symbol,
        error: resolved.error,
      })
    }
    return toResult({
      data: resolved,
    })
  } catch (error) {
    return latchAllocationFailure({
      legacyPositionReducerStopWorkflow: dependencies.legacyPositionReducerStopWorkflow,
      symbol: typeof symbol === "string" ? symbol : "UNKNOWN",
      error,
    })
  }
}

export function createLegacyPositionReducerActionAuthorizer(dependencies = {}) {
  const {
    legacyPositionReducerPairs,
    legacyPositionReducerStopWorkflow,
    getPortfolio,
    getAccountSnapshot,
    getAdditionalTrackedBaseQuantity,
    getAdditionalTrackedQuoteCashFlow,
    allocateOrderCommitments,
  } = dependencies
  for (const [name, callback] of Object.entries({
    getPortfolio,
    getAccountSnapshot,
    getAdditionalTrackedBaseQuantity,
    getAdditionalTrackedQuoteCashFlow,
    allocateOrderCommitments,
  })) {
    if (typeof callback !== "function") {
      throw new TypeError(`${name} must be a function for Legacy Position Reducer account-wide allocation`)
    }
  }
  if (typeof legacyPositionReducerStopWorkflow?.latch !== "function") {
    throw new TypeError("Legacy Position Reducer allocation requires the durable STOP workflow")
  }
  if (!legacyPositionReducerPairs || typeof legacyPositionReducerPairs !== "object" || Array.isArray(legacyPositionReducerPairs)) {
    throw new TypeError("legacyPositionReducerPairs must be an object")
  }
  return (input = {}) => authorizeLegacyPositionReducerAction({
    dependencies,
    ...input,
  })
}
// Canonical LPR adapter maps renamed dependencies onto the stable allocation implementation.
export function createRecoverySellerActionAuthorizer(dependencies = {}) {
  return createLegacyPositionReducerActionAuthorizer({
    ...dependencies,
    legacyPositionReducerPairs: dependencies.legacyPositionReducerPairs ?? dependencies.recoverySellerPairs,
    legacyPositionReducerStopWorkflow: dependencies.legacyPositionReducerStopWorkflow ?? dependencies.recoverySellerStopWorkflow,
  })
}
