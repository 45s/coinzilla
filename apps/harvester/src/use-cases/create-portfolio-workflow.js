import { compareDecimal, toResult } from "@coinzilla/utils"
import { Portfolio } from "../domain/portfolio/portfolio.js"
import { makeProcessMarketPrice } from "./process-market-price.js"

function enqueuePortfolioTransition({ state, transition }) {
  const task = state.updateQueue.then(transition)
  state.updateQueue = task.then(() => undefined, () => undefined)
  return task
}

function collectThirdAssetCommissions({ fill }) {
  const thirdAssetCommissions = new Map()
  for (const commission of fill.commissions ?? []) {
    const { amount } = commission
    if (amount.asset.id === fill.market.baseAsset.id ||
        amount.asset.id === fill.market.quoteAsset.id ||
        compareDecimal({ left: amount.amount, 
          right: "0" }) <= 0) {
      continue
    }
    const existingCode = thirdAssetCommissions.get(amount.asset.id)
    if (existingCode !== undefined && existingCode !== amount.asset.code) {
      return toResult({ error: new Error("Third-asset commission ID maps to contradictory asset codes") })
    }
    thirdAssetCommissions.set(amount.asset.id, amount.asset.code)
  }
  return thirdAssetCommissions
}

async function captureThirdAssetCommissionBaselines({ onCommissionAsset, logger, fill, commissions }) {
  if (commissions.size === 0) {
    return
  }
  try {
    if (typeof onCommissionAsset !== "function") {
      throw new Error("Third-asset commission baseline capture is unavailable")
    }
    for (const [assetId, assetCode] of commissions) {
      const baselineResult = await onCommissionAsset({ assetId, 
        assetCode })
      if (baselineResult?.ok !== true) {
        throw baselineResult?.errors?.[0] ?? new Error(`Unable to persist the third-asset commission baseline for ${assetCode}`)
      }
    }
  } catch (error) {
    logger.warning?.({
      message: "third-asset commission baseline was not persisted; account reconciliation will fail closed",
      executionId: fill.id,
      tradeId: fill.tradeId,
      symbol: fill.market.symbol,
      errors: [{ name: error?.name, 
        message: error?.message ?? String(error) }],
    })
  }
}

function validateSharedPortfolioWorkflowState({
  sharedState,
  initialPortfolio,
  initialRecoveryLedgers,
} = {}) {
  if (sharedState === undefined) {
    return
  }
  if (!sharedState) {
    throw new TypeError("sharedState must be an account workflow state object")
  }
  if (!(sharedState.portfolio instanceof Portfolio)) {
    throw new TypeError("sharedState.portfolio must be a Portfolio")
  }
  if (!(sharedState.recoveryLedgers instanceof Map)) {
    throw new TypeError("sharedState.recoveryLedgers must be a Map")
  }
  if (typeof sharedState.updateQueue?.then !== "function") {
    throw new TypeError("sharedState.updateQueue must be a Promise-like queue")
  }
  if (initialPortfolio !== undefined && initialPortfolio !== sharedState.portfolio) {
    throw new TypeError("initialPortfolio must match sharedState.portfolio")
  }
  if (initialRecoveryLedgers !== undefined && initialRecoveryLedgers !== sharedState.recoveryLedgers) {
    throw new TypeError("initialRecoveryLedgers must match sharedState.recoveryLedgers")
  }
}

function createPortfolioWorkflowState({
  sharedState,
  initialPortfolio,
  initialRecoveryLedgers,
} = {}) {
  validateSharedPortfolioWorkflowState({
    sharedState,
    initialPortfolio,
    initialRecoveryLedgers,
  })
  if (initialPortfolio !== undefined && !(initialPortfolio instanceof Portfolio)) {
    throw new TypeError("initialPortfolio must be a Portfolio")
  }
  if (initialRecoveryLedgers !== undefined && !(initialRecoveryLedgers instanceof Map)) {
    throw new TypeError("initialRecoveryLedgers must be a Map")
  }
  return sharedState ?? {
    portfolio: initialPortfolio ?? new Portfolio(),
    recoveryLedgers: new Map(initialRecoveryLedgers ?? []),
    updateQueue: Promise.resolve(),
  }
}

function validatePortfolioWorkflowCallbacks({
  onOperationalStateExecutionFill,
  onOperationalStateRecoveryCycleCompleted,
  onRecoveryCycleCompleted,
  createPortfolioCapabilities,
} = {}) {
  if (createPortfolioCapabilities !== undefined && typeof createPortfolioCapabilities !== "function") {
    throw new TypeError("createPortfolioCapabilities must be a function")
  }
  if (onOperationalStateExecutionFill !== undefined && typeof onOperationalStateExecutionFill !== "function") {
    throw new TypeError("onOperationalStateExecutionFill must be a function")
  }
  if (onOperationalStateRecoveryCycleCompleted !== undefined && typeof onOperationalStateRecoveryCycleCompleted !== "function") {
    throw new TypeError("onOperationalStateRecoveryCycleCompleted must be a function")
  }
  if (onRecoveryCycleCompleted !== undefined && typeof onRecoveryCycleCompleted !== "function") {
    throw new TypeError("onRecoveryCycleCompleted must be a function")
  }
}

function createPortfolioMarketPriceOperation({
  state,
  evaluateStrategy,
  portfolioCapabilities = {},
} = {}) {
  const processMarketPrice = makeProcessMarketPrice({
    evaluateStrategy: portfolioCapabilities.evaluateStrategy ?? evaluateStrategy,
  })
  return (input = {}) => processMarketPrice({
    ...input,
    portfolio: state.portfolio,
  })
}

function createPortfolioReadOperations({ state } = {}) {
  return {
    getPortfolio: () => state.portfolio,
  }
}

function createPortfolioWorkflowApi({
  state,
  evaluateStrategy,
  portfolioCapabilities = {},
}) {
  return {
    processMarketPrice: createPortfolioMarketPriceOperation({
      state,
      evaluateStrategy,
      portfolioCapabilities,
    }),
    ...createPortfolioReadOperations({ state }),
    ...portfolioCapabilities,
  }
}

export const createPortfolioWorkflow = (input = {}) => {
  validatePortfolioWorkflowCallbacks(input)
  const state = createPortfolioWorkflowState(input)
  const portfolioCapabilities = input.createPortfolioCapabilities?.({
    state,
    enqueueTransition: (transition) => enqueuePortfolioTransition({
      state,
      transition,
    }),
    collectThirdAssetCommissions,
    captureThirdAssetCommissionBaselines,
    evaluateStrategy: input.evaluateStrategy,
    logger: input.logger,
    onCommissionAsset: input.onCommissionAsset,
    onOperationalStateExecutionFill: input.onOperationalStateExecutionFill,
    onOperationalStateRecoveryCycleCompleted: input.onOperationalStateRecoveryCycleCompleted,
    onRecoveryCycleCompleted: input.onRecoveryCycleCompleted,
    onOperationalStateRecoveryCycleNotCompleted: input.onOperationalStateRecoveryCycleNotCompleted,
  })
  if (portfolioCapabilities !== undefined &&
      (!portfolioCapabilities || typeof portfolioCapabilities !== "object" || Array.isArray(portfolioCapabilities))) {
    throw new TypeError("createPortfolioCapabilities must return a capability object")
  }
  return createPortfolioWorkflowApi({
    ...input,
    state,
    portfolioCapabilities,
  })
}
