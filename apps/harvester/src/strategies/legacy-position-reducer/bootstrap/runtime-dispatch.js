import { toResult } from "@coinzilla/utils"
import { createLegacyPositionReducerRuntimeEvaluator } from "../use-cases/create-runtime-evaluator.js"

async function latchMissingActionAuthorizer({ legacyPositionReducerStopWorkflow } = {}) {
  const error = new Error("Legacy Position Reducer cannot submit without the shared account quote/base reservation allocator")
  let latched
  try {
    latched = await legacyPositionReducerStopWorkflow.latch({
      explanation: error.message,
    })
  } catch (latchError) {
    return toResult({
      error: new AggregateError(
        [error, latchError],
        "Legacy Position Reducer reservation authorization is missing and durable STOP could not be latched",
      ),
    })
  }
  if (latched?.ok !== true || latched.data?.durable !== true) {
    return toResult({
      error: new AggregateError(
        [error, ...(latched?.errors ?? [new Error("Durable Legacy Position Reducer STOP acknowledgement is missing")])],
        "Legacy Position Reducer reservation authorization is missing and STOP could not be confirmed",
      ),
    })
  }
  return toResult({ error })
}

function assertRuntimeDispatchDependencies({
  legacyPositionReducerWorkflow,
  legacyPositionReducerStopWorkflow,
  legacyPositionReducerPairs,
  getLegacyPositionReducerMarketMetadata,
  getAccountSnapshot,
} = {}) {
  if (typeof legacyPositionReducerWorkflow?.getTransitionSnapshot !== "function") {
    throw new TypeError("Legacy Position Reducer runtime dispatch requires the shared accounting workflow")
  }
  if (typeof legacyPositionReducerStopWorkflow?.getState !== "function" ||
      typeof legacyPositionReducerStopWorkflow?.latch !== "function") {
    throw new TypeError("Legacy Position Reducer runtime dispatch requires the durable global STOP workflow")
  }
  if (!legacyPositionReducerPairs || typeof legacyPositionReducerPairs !== "object" ||
      Array.isArray(legacyPositionReducerPairs) || Object.keys(legacyPositionReducerPairs).length === 0) {
    throw new TypeError("Legacy Position Reducer runtime dispatch requires configured LPR pairs")
  }
  if (typeof getLegacyPositionReducerMarketMetadata !== "function" ||
      typeof getAccountSnapshot !== "function") {
    throw new TypeError("Legacy Position Reducer runtime dispatch requires canonical market and account snapshot providers")
  }
}

export async function rejectShutdownPreviewSubmission() {
  return toResult({
    error: new Error("Shutdown SELL-plan preview cannot submit orders"),
  })
}

function createRuntimeEvaluatorFactory({ dependencies, getMarketPriceFreshness }) {
  const {
    legacyPositionReducerWorkflow,
    legacyPositionReducerStopWorkflow,
    legacyPositionReducerPairs,
    getLegacyPositionReducerMarketMetadata,
    getAccountSnapshot,
    getPortfolio,
    evaluateBuyDecision,
    evaluateSellDecision,
  } = dependencies
  return (input = {}) => {
    const authorizeAction = async ({ action, snapshot, input: transitionInput } = {}) => {
      if (typeof input.authorizeLegacyPositionReducerAction !== "function") {
        return latchMissingActionAuthorizer({ legacyPositionReducerStopWorkflow })
      }
      return input.authorizeLegacyPositionReducerAction({
        action,
        snapshot,
        input: transitionInput,
      })
    }
    return createLegacyPositionReducerRuntimeEvaluator({
      legacyPositionReducerWorkflow,
      legacyPositionReducerStopWorkflow,
      legacyPositionReducerPairs,
      getLegacyPositionReducerMarketMetadata,
      getAccountSnapshot,
      getPortfolio,
      isMarketPriceFresh: input.isMarketPriceFresh ?? getMarketPriceFreshness(),
      isStopping: input.isStopping,
      hasBlockingOpenOrdersForSymbol: input.hasBlockingOpenOrdersForSymbol,
      submitOrder: input.submitLegacyPositionReducerOrder,
      authorizeAction,
      evaluateBuyDecision,
      evaluateSellDecision,
      logger: dependencies.logger,
    debugLprSellOrder: dependencies.debugLprSellOrder === true,
    })
  }
}

export function createLegacyPositionReducerRuntimeDispatch(dependencies = {}) {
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
      throw new TypeError("Legacy Position Reducer market freshness provider must be a function")
    }
    marketPriceFreshness = isMarketPriceFresh
  }
  dispatch.getSellPlan = (input = {}) => {
    const runtime = runtimeEvaluators.get(input.symbol)
    const runtimeInput = runtime?.input ?? input
    const prices = new Map(runtimeInput.state?.prices ?? [])
    for (const [priceSymbol, price] of input.state?.prices ?? []) {
      prices.set(priceSymbol, price)
    }
    const state = {
      ...runtimeInput.state,
      ...input.state,
      prices,
    }
    const evaluator = runtime?.evaluator ?? createEvaluator({
      ...input,
      isStopping: input.isStopping ?? (() => false),
      hasBlockingOpenOrdersForSymbol: input.hasBlockingOpenOrdersForSymbol ?? (() => false),
      submitLegacyPositionReducerOrder: rejectShutdownPreviewSubmission,
    })
    return evaluator.getSellPlan({
      ...runtimeInput,
      ...input,
      state,
    })
  }
  return dispatch
}
