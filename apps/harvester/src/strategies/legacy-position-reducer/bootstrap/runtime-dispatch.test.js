import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  createLegacyPositionReducerRuntimeDispatch,
  rejectShutdownPreviewSubmission,
} from "./runtime-dispatch.js"

const symbol = "ZROUSDT"
const marketPrice = Object.freeze({
  symbol,
  price: "12.3",
})
const marketMetadata = Object.freeze({
  market: Object.freeze({
    symbol,
  }),
})
const pairConfig = Object.freeze({})
const accountSnapshot = Object.freeze({
  balances: Object.freeze([]),
})
const stopState = Object.freeze({
  status: "RUNNING",
  decision: null,
})

function createLegacyPositionReducerWorkflow({ onSnapshot } = {}) {
  return {
    getTransitionSnapshot: (input) => {
      onSnapshot(input)
      return Object.freeze({
        cycleState: Object.freeze({
          cycleId: "rs-cycle-1",
          positionId: "rs-position-1",
          status: "ACCUMULATING",
        }),
        recoveryPosition: undefined,
        planInput: Object.freeze({
          recoveryQuantity: "0",
          configuredLegacyQuantity: "0",
          legacyRemainingQuantity: "0",
          verifiedUnreservedLegacyQuantity: "0",
          recoveryCostBasis: "0",
          legacyAverageCost: "0",
          thirdAssetFeeQuoteValue: "0",
        }),
        cumulativeNetSellProceeds: "0",
        pendingBuyCommitment: "0",
        activeOrders: Object.freeze([]),
        lastBuyPrice: undefined,
        stopState: input.stopState,
        strategyStopped: input.strategyStopped,
        buyAdmissionBlocked: input.buyAdmissionBlocked,
        sellAdmissionBlocked: input.sellAdmissionBlocked,
        marketPaused: input.marketPaused,
        reconciliationComplete: input.reconciliationComplete,
      })
    },
  }
}

function createLegacyPositionReducerStopWorkflow({
  onLatch,
  latchResult,
  latchError,
} = {}) {
  return {
    getState: async () => stopState,
    isBuyAdmissionBlocked: () => false,
    isSellAdmissionBlocked: () => false,
    latch: async () => {
      onLatch()
      if (latchError) {
        throw latchError
      }
      return latchResult ?? {
        ok: true,
        data: { durable: true },
      }
    },
  }
}

function createDispatchFixture({
  evaluateBuyDecision,
  evaluateSellDecision,
  onSubmit,
  latchResult,
  latchError,
} = {}) {
  let snapshotInput
  let submissionInput
  let latchCount = 0
  const dispatch = createLegacyPositionReducerRuntimeDispatch({
    legacyPositionReducerWorkflow: createLegacyPositionReducerWorkflow({
      onSnapshot: (input) => {
        snapshotInput = input
      },
    }),
    legacyPositionReducerStopWorkflow: createLegacyPositionReducerStopWorkflow({
      onLatch: () => {
        latchCount += 1
      },
      latchResult,
      latchError,
    }),
    legacyPositionReducerPairs: {
      [symbol]: pairConfig,
    },
    getLegacyPositionReducerMarketMetadata: async () => marketMetadata,
    getAccountSnapshot: async () => accountSnapshot,
    evaluateBuyDecision,
    evaluateSellDecision,
  })
  return {
    dispatch,
    getSnapshotInput: () => snapshotInput,
    getSubmissionInput: () => submissionInput,
    getLatchCount: () => latchCount,
    setSubmissionInput: (value) => {
      submissionInput = value
    },
    onSubmit,
  }
}

function createDispatch(options = {}) {
  const { onMarketPriceFresh, ...fixtureOptions } = options
  const fixture = createDispatchFixture(fixtureOptions)
  return {
    dispatch: (input = {}) => fixture.dispatch({
      symbol,
      state: {
        prices: new Map([[symbol, marketPrice]]),
        paused: new Set(),
        durablePausedMarkets: new Set(),
        operatorPausedMarkets: new Set(),
      },
      isMarketPriceFresh: (price) => {
        onMarketPriceFresh?.(price)
        return true
      },
      isStopping: () => false,
      hasBlockingOpenOrdersForSymbol: () => false,
      submitLegacyPositionReducerOrder: async (submission) => {
        fixture.setSubmissionInput(submission)
        return fixture.onSubmit
          ? fixture.onSubmit(submission)
          : {
            ok: true,
            data: { submitted: false },
          }
      },
      ...input,
    }),
    getSellPlan: (input = {}) => fixture.dispatch.getSellPlan({
      symbol,
      ...input,
    }),
    setMarketPriceFreshness: (provider) => fixture.dispatch.setMarketPriceFreshness(provider),
    getSnapshotInput: fixture.getSnapshotInput,
    getSubmissionInput: fixture.getSubmissionInput,
    getLatchCount: fixture.getLatchCount,
  }
}

test("composes runtime dependencies and returns the shared result contract", async () => {
  const runtime = createDispatch({
    evaluateBuyDecision: () => ({
      decision: Object.freeze({
        outcome: "WAIT",
        reasonCode: "TEST_WAIT",
        explanation: "No order is eligible.",
      }),
    }),
  })
  const result = await runtime.dispatch()
  const snapshotInput = runtime.getSnapshotInput()

  assert.equal(result.ok, true, "The production dispatch must return the shared result envelope.")
  assert.equal(result.data.decision.outcome, "WAIT", "The dispatch must preserve the pure policy decision.")
  assert.equal(snapshotInput.marketMetadata, marketMetadata, "The evaluator must use canonical market metadata.")
  assert.equal(snapshotInput.accountSnapshot, accountSnapshot, "The evaluator must use the shared account snapshot.")
  assert.equal(snapshotInput.stopState, stopState, "The evaluator must use the durable STOP snapshot.")
  assert.equal(snapshotInput.reconciliationComplete, true, "The evaluator must require reconciled runtime state.")
})

test("routes eligible LPR actions through the engine-owned submitter with immutable ownership", async () => {
  const runtime = createDispatch({
    evaluateBuyDecision: () => ({
      decision: Object.freeze({
        outcome: "SUBMIT",
        reasonCode: "TEST_SUBMIT",
        explanation: "Test-only order.",
      }),
      action: Object.freeze({
        side: "BUY",
        purpose: "RECOVERY_BUY",
        cycleId: "rs-cycle-1",
        positionId: "rs-position-1",
        quantity: "1",
        price: "10",
      }),
    }),
    onSubmit: async () => ({
      ok: true,
      data: { submitted: true },
    }),
  })
  let authorizationInput
  let authorizationSnapshot
  let authorizedAction
  const result = await runtime.dispatch({
    authorizeLegacyPositionReducerAction: async ({ action, snapshot, input }) => {
      authorizedAction = action
      authorizationSnapshot = snapshot
      authorizationInput = input
      return {
        ok: true,
        data: { allowed: true },
      }
    },
  })
  const submission = runtime.getSubmissionInput()

  assert.equal(result.ok, true, "The shared order submitter result must be preserved.")
  assert.equal(result.data.submitted, true, "The LPR action must reach the engine-owned submitter.")
  assert.equal(authorizationInput.symbol, symbol, "Authorization must retain the symbol from the current transition.")
  assert.equal(authorizationInput.marketPrice, marketPrice, "Authorization must receive the enriched current market price.")
  assert.equal(authorizationInput.marketMetadata, marketMetadata, "Authorization must receive canonical market metadata.")
  assert.equal(authorizationInput.pairConfig, pairConfig, "Authorization must receive the configured LPR pair.")
  assert.equal(authorizationSnapshot.planInput.recoveryQuantity, "0", "Authorization must receive the snapshot that produced the action.")
  assert.equal(authorizedAction.strategyId, StrategyId.LEGACY_POSITION_REDUCER, "Authorization must receive the LPR-owned action.")
  assert.equal(runtime.getLatchCount(), 0, "A successful authorization must not latch durable STOP.")
  assert.equal(submission.action.strategyId, StrategyId.LEGACY_POSITION_REDUCER, "The submitted action must retain LPR ownership.")
  assert.equal(submission.action.cycleId, "rs-cycle-1", "The submitted action must retain its cycle identity.")
})

test("retains market runtime dependencies for the post-fill SELL-plan preview", async () => {
  let checkedMarketPrice
  const runtime = createDispatch({
    evaluateBuyDecision: () => ({
      decision: Object.freeze({
        outcome: "WAIT",
        reasonCode: "TEST_WAIT",
        explanation: "No order is eligible.",
      }),
    }),
    evaluateSellDecision: () => ({
      decision: Object.freeze({
        outcome: "WAIT",
        reasonCode: "TEST_SELL_PREVIEW",
        explanation: "The preview fixture does not submit an order.",
      }),
    }),
    onMarketPriceFresh: (price) => {
      checkedMarketPrice = price
    },
  })
  await runtime.dispatch()

  const result = await runtime.getSellPlan({
    state: {
      paused: new Set(),
      prices: new Map(),
    },
  })

  assert.equal(result.ok, true)
  assert.equal(checkedMarketPrice, marketPrice,
    "The SELL preview must retain the last market price and freshness provider from the runtime evaluation.")
})

test("builds a shutdown SELL-plan preview without a prior runtime evaluation", async () => {
  const runtime = createDispatch({
    evaluateBuyDecision: () => ({
      decision: Object.freeze({
        outcome: "WAIT",
        reasonCode: "TEST_WAIT",
        explanation: "No order is eligible.",
      }),
    }),
    evaluateSellDecision: () => ({
      decision: Object.freeze({
        outcome: "WAIT",
        reasonCode: "TEST_SHUTDOWN_SELL_PREVIEW",
        explanation: "The shutdown preview does not submit an order.",
      }),
    }),
  })

  const result = await runtime.getSellPlan({
    isMarketPriceFresh: () => true,
    state: {
      prices: new Map([[symbol, marketPrice]]),
      paused: new Set(),
      durablePausedMarkets: new Set(),
      operatorPausedMarkets: new Set(),
    },
  })

  assert.equal(result.ok, true, "Shutdown must be able to preview a canonical LPR sell plan before any runtime dispatch.")
  assert.equal(
    result.data.snapshot.marketId,
    marketMetadata.market.id,
    "The on-demand preview must use canonical market metadata.",
  )
  assert.equal(
    result.data.sellDecision.decision.outcome,
    "WAIT",
    "The on-demand preview must return the pure sell decision without submitting an order.",
  )
  assert.equal(runtime.getSubmissionInput(), undefined, "A shutdown plan preview must never submit an order.")
})

test("uses the production market freshness provider when dispatch callers omit a per-event override", async () => {
  let freshnessChecks = 0
  const runtime = createDispatch({
    evaluateBuyDecision: () => ({
      decision: Object.freeze({
        outcome: "WAIT",
        reasonCode: "TEST_WAIT",
        explanation: "No order is eligible.",
      }),
    }),
  })
  runtime.setMarketPriceFreshness((price) => {
    freshnessChecks += 1
    return price === marketPrice
  })

  const result = await runtime.dispatch({
    isMarketPriceFresh: undefined,
  })

  assert.equal(result.ok, true, "The shared runtime freshness provider must satisfy the LPR evaluator contract.")
  assert.ok(freshnessChecks > 0, "The LPR evaluator must check the current market price through the shared provider.")
})

test("reports a durable STOP failure when the missing authorizer latch throws", async () => {
  const runtime = createDispatch({
    evaluateBuyDecision: () => ({
      decision: Object.freeze({
        outcome: "SUBMIT",
        reasonCode: "TEST_SUBMIT",
        explanation: "Test-only order.",
      }),
      action: Object.freeze({
        side: "BUY",
        purpose: "RECOVERY_BUY",
        cycleId: "rs-cycle-1",
        positionId: "rs-position-1",
        quantity: "1",
        price: "10",
      }),
    }),
    latchError: new Error("STOP storage unavailable"),
  })

  const result = await runtime.dispatch()

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /could not be latched/)
  assert.equal(runtime.getSubmissionInput(), undefined)
})

test("reports a non-durable STOP acknowledgement when the missing authorizer cannot confirm persistence", async () => {
  const runtime = createDispatch({
    evaluateBuyDecision: () => ({
      decision: Object.freeze({
        outcome: "SUBMIT",
        reasonCode: "TEST_SUBMIT",
        explanation: "Test-only order.",
      }),
      action: Object.freeze({
        side: "BUY",
        purpose: "RECOVERY_BUY",
        cycleId: "rs-cycle-1",
        positionId: "rs-position-1",
        quantity: "1",
        price: "10",
      }),
    }),
    latchResult: {
      ok: false,
      errors: [new Error("durable STOP rejected")],
    },
  })

  const result = await runtime.dispatch()

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /STOP could not be confirmed/)
  assert.equal(runtime.getSubmissionInput(), undefined)
})

test("rejects any attempt to submit an order from the shutdown SELL-plan preview", async () => {
  const result = await rejectShutdownPreviewSubmission()

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /preview cannot submit orders/)
})

test("rejects a non-function market-price freshness provider", () => {
  const runtime = createDispatch()
  assert.throws(
    () => runtime.setMarketPriceFreshness(true),
    /freshness provider must be a function/,
  )
})

test("latches STOP and withholds an LPR order when the shared reservation allocator is missing", async () => {
  const runtime = createDispatch({
    evaluateBuyDecision: () => ({
      decision: Object.freeze({
        outcome: "SUBMIT",
        reasonCode: "TEST_SUBMIT",
        explanation: "Test-only order.",
      }),
      action: Object.freeze({
        side: "BUY",
        purpose: "RECOVERY_BUY",
        cycleId: "rs-cycle-1",
        positionId: "rs-position-1",
        quantity: "1",
        price: "10",
      }),
    }),
  })
  const result = await runtime.dispatch()

  assert.equal(result.ok, false, "An LPR order must fail closed without account-wide reservation authorization.")
  assert.equal(runtime.getLatchCount(), 1, "Missing reservation authorization must durably latch STOP.")
  assert.equal(runtime.getSubmissionInput(), undefined, "The broker submitter must not be called without authorization.")
})
