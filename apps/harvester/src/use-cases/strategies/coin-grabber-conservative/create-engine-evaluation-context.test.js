import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  createEngineRecoverySellerActionAuthorizer,
  createLatestTransitionEvaluatorDependencies,
} from "./create-engine-evaluation-context.js"

nodeTest("does not create a Recovery Seller authorizer when no Recovery Seller markets are configured", () => {
  const result = createEngineRecoverySellerActionAuthorizer({
    context: {
      state: {},
    },
    dependencies: {
      recoverySellerPairs: {},
    },
  })
  assert.equal(result, undefined, "Conservative-only composition must not create a Recovery Seller authorizer.")
})

function createEvaluatorFixture() {
  const state = {
    registry: {},
  }
  const context = {
    state,
    pairs: {
      ADAUSDT: {
        enabled: true,
      },
    },
    settings: {
      investment: "100",
    },
    isVolatilityProtectionEnabledForSymbol: () => true,
    hasBlockingOpenOrdersForSymbol: () => false,
    nextEvaluationId: () => 7,
    submit: () => ({ ok: true }),
    evaluateLatestTransition: () => ({ ok: true }),
    shutdownRecoverySubmission: {
      allowed: false,
    },
    aggressiveStoppedMarkets: new Set(),
  }
  const dependencies = {
    logger: {},
    recoverySellerLogger: {},
    canTrade: () => true,
    isStopping: () => false,
    isMarketPriceFresh: () => true,
    isMarketBookFresh: () => true,
    getVolatilityData: () => ({ ok: true }),
    getPortfolio: () => ({}),
    getRecoveryLedger: () => ({}),
    strategyPolicy: () => ({ action: "NO_ACTION" }),
    recoverySellerPairs: {},
    aggressivePairs: {},
  }
  return {
    state,
    context,
    dependencies,
  }
}

function assertTransitionDelegation({ context, evaluatorDependencies }) {
  const transitionOptions = {
    symbol: "ADAUSDT",
  }
  const transitionResult = {
    ok: true,
    data: {
      evaluated: true,
    },
  }
  const calls = []
  context.evaluateLatestTransition = (options) => {
    calls.push(options)
    return transitionResult
  }
  assert.equal(
    evaluatorDependencies.evaluateLatestTransition(transitionOptions),
    transitionResult,
    "The evaluator wrapper must delegate to the current transition function.",
  )
  assert.deepEqual(calls, [transitionOptions], "The evaluator wrapper must preserve the transition input.")
  assert.equal(typeof evaluatorDependencies.setShutdownRecoverySubmissionAllowed, "function")
}

nodeTest("passes current runtime state and injected safety capabilities to the evaluator", () => {
  const { state, context, dependencies } = createEvaluatorFixture()
  const evaluatorDependencies = createLatestTransitionEvaluatorDependencies({
    context,
    dependencies,
  })

  assert.equal(evaluatorDependencies.state, state, "The evaluator must use the live runtime state.")
  assert.equal(evaluatorDependencies.pairs, context.pairs, "The evaluator must use configured Conservative markets.")
  assert.equal(evaluatorDependencies.logger, dependencies.logger, "The evaluator must use the strategy logger.")
  assert.equal(evaluatorDependencies.isVolatilityProtectionEnabledForSymbol, context.isVolatilityProtectionEnabledForSymbol)
  assertTransitionDelegation({
    context,
    evaluatorDependencies,
  })
})
