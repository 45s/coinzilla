import { toResult } from "@coinzilla/utils"
import { createRecoverySellerRuntimeEvaluator } from "../use-cases/strategies/recovery-seller/create-runtime-evaluator.js"

async function latchMissingActionAuthorizer({ recoverySellerStopWorkflow } = {}) {
  const error = new Error("Recovery Seller cannot submit without the shared account quote/base reservation allocator")
  let latched
  try {
    latched = await recoverySellerStopWorkflow.latch({
      explanation: error.message,
    })
  } catch (latchError) {
    return toResult({
      error: new AggregateError(
        [error, latchError],
        "Recovery Seller reservation authorization is missing and durable STOP could not be latched",
      ),
    })
  }
  if (latched?.ok !== true || latched.data?.durable !== true) {
    return toResult({
      error: new AggregateError(
        [error, ...(latched?.errors ?? [new Error("Durable Recovery Seller STOP acknowledgement is missing")])],
        "Recovery Seller reservation authorization is missing and STOP could not be confirmed",
      ),
    })
  }
  return toResult({ error })
}

function assertRuntimeDispatchDependencies({
  recoverySellerWorkflow,
  recoverySellerStopWorkflow,
  legacyPositionReducerPairs,
  getRecoverySellerMarketMetadata,
  getAccountSnapshot,
} = {}) {
  if (typeof recoverySellerWorkflow?.getTransitionSnapshot !== "function") {
    throw new TypeError("Recovery Seller runtime dispatch requires the shared accounting workflow")
  }
  if (typeof recoverySellerStopWorkflow?.getState !== "function" ||
      typeof recoverySellerStopWorkflow?.latch !== "function") {
    throw new TypeError("Recovery Seller runtime dispatch requires the durable global STOP workflow")
  }
  if (!legacyPositionReducerPairs || typeof legacyPositionReducerPairs !== "object" ||
      Array.isArray(legacyPositionReducerPairs) || Object.keys(legacyPositionReducerPairs).length === 0) {
    throw new TypeError("Recovery Seller runtime dispatch requires configured RS pairs")
  }
  if (typeof getRecoverySellerMarketMetadata !== "function" ||
      typeof getAccountSnapshot !== "function") {
    throw new TypeError("Recovery Seller runtime dispatch requires canonical market and account snapshot providers")
  }
}

function createRuntimeEvaluatorFactory({ dependencies, getMarketPriceFreshness }) {
  const {
    recoverySellerWorkflow,
    recoverySellerStopWorkflow,
    legacyPositionReducerPairs,
    getRecoverySellerMarketMetadata,
    getAccountSnapshot,
    getPortfolio,
    evaluateBuyDecision,
    evaluateSellDecision,
  } = dependencies
  return (input = {}) => {
    const authorizeAction = async ({ action, snapshot, input: transitionInput } = {}) => {
      if (typeof input.authorizeRecoverySellerAction !== "function") {
        return latchMissingActionAuthorizer({ recoverySellerStopWorkflow })
      }
      return input.authorizeRecoverySellerAction({
        action,
        snapshot,
        input: transitionInput,
      })
    }
    return createRecoverySellerRuntimeEvaluator({
      recoverySellerWorkflow,
      recoverySellerStopWorkflow,
      legacyPositionReducerPairs,
      getRecoverySellerMarketMetadata,
      getAccountSnapshot,
      getPortfolio,
      isMarketPriceFresh: input.isMarketPriceFresh ?? getMarketPriceFreshness(),
      isStopping: input.isStopping,
      hasBlockingOpenOrdersForSymbol: input.hasBlockingOpenOrdersForSymbol,
      submitOrder: input.submitRecoverySellerOrder,
      authorizeAction,
      evaluateBuyDecision,
      evaluateSellDecision,
      logger: dependencies.logger,
    })
  }
}

export function createRecoverySellerRuntimeDispatch(dependencies = {}) {
  assertRuntimeDispatchDependencies(dependencies)
  let marketPriceFreshness = dependencies.isMarketPriceFresh
  const createEvaluator = createRuntimeEvaluatorFactory({
    dependencies,
    getMarketPriceFreshness: () => marketPriceFreshness,
  })
  const runtimeEvaluators = new Map()
  const dispatch = (input = {}) => {
    const evaluator = createEvaluator(input)
    if (typeof input.symbol === "string") {
      runtimeEvaluators.set(input.symbol, {
        evaluator,
        input,
      })
    }
    return evaluator(input)
  }
  dispatch.setMarketPriceFreshness = (isMarketPriceFresh) => {
    if (typeof isMarketPriceFresh !== "function") {
      throw new TypeError("Recovery Seller market freshness provider must be a function")
    }
    marketPriceFreshness = isMarketPriceFresh
  }
  dispatch.getSellPlan = (input = {}) => {
    const runtime = runtimeEvaluators.get(input.symbol)
    if (!runtime) {
      return toResult({
        error: new Error("Recovery Seller SELL-plan preview requires a prior runtime evaluation for the symbol"),
      })
    }
    const prices = new Map(runtime.input.state?.prices ?? [])
    for (const [priceSymbol, price] of input.state?.prices ?? []) {
      prices.set(priceSymbol, price)
    }
    const state = {
      ...runtime.input.state,
      ...input.state,
      prices,
    }
    return runtime.evaluator.getSellPlan({
      ...runtime.input,
      ...input,
      state,
    })
  }
  return dispatch
}
