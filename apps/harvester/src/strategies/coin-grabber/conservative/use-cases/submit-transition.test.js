import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  handleEvaluationFailure,
  submitConservativeTransition,
} from "./submit-transition.js"

function createState() {
  return {
    lastBuyPrices: new Map([["ADAUSDT", "0.49"]]),
    buyReferenceOverrides: new Map([["ADAUSDT", "0.48"]]),
    lastAdjustmentPrices: new Map(),
    registry: {
      getActiveOrders: () => [],
    },
  }
}

function createDependencies({ state, calls }) {
  return {
    state,
    logger: {
      debug: () => undefined,
    },
    submit: async (input) => {
      calls.submit.push(input)
      return {
        ok: true,
        data: {
          submittedOrders: [{
            side: "BUY",
            clientOrderId: "conservative-buy-1",
          }],
        },
      }
    },
    setShutdownRecoverySubmissionAllowed: (allowed) => {
      calls.shutdownRecoveryAllowed.push(allowed)
    },
    pause: async (input) => {
      calls.pauses.push(input)
    },
  }
}

function createContext() {
  return {
    evaluationId: "evaluation-1",
    symbol: "ADAUSDT",
    decision: {
      actions: [{
        side: "BUY",
      }],
    },
    metadata: {
      market: {
        id: "ada-usdt",
        baseAsset: { id: "ada" },
        quoteAsset: { id: "usdt" },
      },
    },
    marketPrice: {
      price: "0.5",
    },
    operatorSuppressedActions: [],
  }
}

function createHarness() {
  const calls = {
    submit: [],
    shutdownRecoveryAllowed: [],
    pauses: [],
  }
  const state = createState()
  return {
    calls,
    state,
    dependencies: createDependencies({
      state,
      calls,
    }),
    context: createContext(),
    allocation: {
      executableActions: [{
        side: "BUY",
      }],
      deferredActions: [],
    },
    balances: {
      accountSnapshot: {
        sourceTime: 1,
        getFreeBalance: () => ({
          amount: "10",
        }),
      },
      quoteCashFlow: "0",
      portfolioQuoteCashFlow: "0",
      quoteCashFlowBaseline: "0",
      committedQuote: "0",
      committedQuoteBalance: "0",
      committedBase: "0",
      committedBaseBalance: "0",
      portfolioBaseBalance: "0",
    },
  }
}



nodeTest("submits the allocated executable decision and restores the shutdown recovery gate", async () => {
  const harness = createHarness()

  const result = await submitConservativeTransition({
    dependencies: harness.dependencies,
    context: harness.context,
    allocation: harness.allocation,
    balances: harness.balances,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.submittedOrders.length, 1)
  assert.deepEqual(harness.calls.shutdownRecoveryAllowed, [undefined, false])
  assert.equal(harness.calls.submit.length, 1)
  assert.equal(harness.state.lastAdjustmentPrices.get("ADAUSDT"), "0.48")
  assert.equal(harness.state.buyReferenceOverrides.has("ADAUSDT"), false)
})

nodeTest("does not change the BUY reference when the executable decision submits only a SELL", async () => {
  const harness = createHarness()
  harness.context.decision.actions = [{ side: "SELL" }]
  harness.allocation.executableActions = [{ side: "SELL" }]
  harness.dependencies.submit = async (input) => {
    harness.calls.submit.push(input)
    return {
      ok: true,
      data: {
        submittedOrders: [{
          side: "SELL",
          clientOrderId: "conservative-sell-1",
        }],
      },
    }
  }

  const result = await submitConservativeTransition({
    dependencies: harness.dependencies,
    context: harness.context,
    allocation: harness.allocation,
    balances: harness.balances,
  })

  assert.equal(result.ok, true, "A valid SELL-only transition must complete successfully.")
  assert.equal(harness.state.lastAdjustmentPrices.has("ADAUSDT"), false, "A SELL-only submission must not update the BUY adjustment reference.")
  assert.equal(harness.state.buyReferenceOverrides.get("ADAUSDT"), "0.48", "A SELL-only submission must preserve the existing BUY reference override.")
})

nodeTest("returns a failed preflight result without submitting when no replacement BUY exists", async () => {
  const harness = createHarness()
  harness.context.preflightOnly = true
  harness.context.decision.actions = []
  harness.allocation.executableActions = []

  const result = await submitConservativeTransition({
    dependencies: harness.dependencies,
    context: harness.context,
    allocation: harness.allocation,
    balances: harness.balances,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.preflightValid, false)
  assert.equal(result.data.reason, "NO_REPLACEMENT_BUY")
  assert.equal(harness.calls.submit.length, 0)
})

nodeTest("preserves the original cause for recovery evidence persistence failures", async () => {
  const harness = createHarness()
  const cause = new Error("recovery evidence journal write failed")
  const error = new Error("recovery decision evidence persistence failed", {
    cause,
  })
  error.code = "RECOVERY_DECISION_EVIDENCE_PERSISTENCE_FAILED"

  const result = await handleEvaluationFailure({
    dependencies: harness.dependencies,
    symbol: "ADAUSDT",
    error,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0], cause)
  assert.equal(harness.calls.pauses.length, 1)
  assert.equal(harness.calls.pauses[0].reason, "RECOVERY_DECISION_EVIDENCE_PERSISTENCE_FAILED")
  assert.equal(harness.calls.pauses[0].error, cause)
})

nodeTest("pauses only the affected market when strategy evaluation fails", async () => {
  const harness = createHarness()
  const error = new Error("strategy evaluation failed")

  const result = await handleEvaluationFailure({
    dependencies: harness.dependencies,
    symbol: "ADAUSDT",
    error,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0], error)
  assert.equal(harness.calls.pauses.length, 1)
  assert.equal(harness.calls.pauses[0].symbol, "ADAUSDT")
  assert.equal(harness.calls.pauses[0].reason, "STRATEGY_EVALUATION_FAILED")
  assert.equal(harness.calls.pauses[0].error, error)
})

nodeTest("validates an executable replacement BUY during preflight without submitting it", async () => {
  const harness = createHarness()
  harness.context.preflightOnly = true
  const validatedOrders = [{
    side: "BUY",
    clientOrderId: "replacement-buy-1",
  }]
  const validationCalls = []
  harness.dependencies.submit.validate = async (input) => {
    validationCalls.push(input)
    return {
      ok: true,
      data: { validatedOrders },
    }
  }

  const result = await submitConservativeTransition({
    dependencies: harness.dependencies,
    context: harness.context,
    allocation: harness.allocation,
    balances: harness.balances,
  })

  assert.equal(result.ok, true, "A valid replacement BUY must complete preflight successfully.")
  assert.equal(result.data.preflightValid, true, "A valid executable replacement BUY must be marked preflight-valid.")
  assert.deepEqual(result.data.validatedOrders, validatedOrders, "Preflight must return the exact validated replacement orders.")
  assert.equal(validationCalls.length, 1, "Preflight must validate the executable decision exactly once.")
  assert.equal(validationCalls[0].notifyValidationFailure, false, "Preflight validation must not publish a duplicate failure notification.")
  assert.equal(harness.calls.submit.length, 0, "Preflight must never submit an exchange order.")
})

nodeTest("returns a replacement BUY validation failure without submitting it", async () => {
  const harness = createHarness()
  harness.context.preflightOnly = true
  const validationError = new Error("replacement BUY violates current trading rules")
  const validationResult = {
    ok: false,
    errors: [validationError],
  }
  harness.dependencies.submit.validate = async () => validationResult

  const result = await submitConservativeTransition({
    dependencies: harness.dependencies,
    context: harness.context,
    allocation: harness.allocation,
    balances: harness.balances,
  })

  assert.equal(result, validationResult, "Preflight must preserve the original replacement BUY validation failure.")
  assert.equal(harness.calls.submit.length, 0, "A failed replacement BUY preflight must not submit an order.")
})

nodeTest("reports unavailable market data when replacement BUY preflight is deferred", async () => {
  const harness = createHarness()
  harness.context.preflightOnly = true
  harness.dependencies.submit.validate = async () => ({
    ok: true,
    data: { deferred: true },
  })

  const result = await submitConservativeTransition({
    dependencies: harness.dependencies,
    context: harness.context,
    allocation: harness.allocation,
    balances: harness.balances,
  })

  assert.equal(result.ok, true, "Deferred preflight is a valid non-error result.")
  assert.equal(result.data.preflightValid, false, "Unavailable market data must not validate the replacement BUY.")
  assert.equal(result.data.reason, "REPLACEMENT_MARKET_DATA_UNAVAILABLE", "Deferred preflight must expose its stable reason.")
  assert.equal(harness.calls.submit.length, 0, "Deferred preflight must not submit an exchange order.")
})


nodeTest("retains the recovery persistence wrapper when its cause is not an Error", async () => {
  const harness = createHarness()
  const error = new Error("recovery decision evidence persistence failed", {
    cause: "journal returned a non-Error failure",
  })
  error.code = "RECOVERY_DECISION_EVIDENCE_PERSISTENCE_FAILED"

  const result = await handleEvaluationFailure({
    dependencies: harness.dependencies,
    symbol: "ADAUSDT",
    error,
  })

  assert.equal(result.ok, false, "A recovery evidence persistence failure must remain a failed evaluation.")
  assert.equal(result.errors[0], error, "A non-Error cause must not replace the original persistence error.")
  assert.equal(harness.calls.pauses.length, 1, "The affected market must still be paused exactly once.")
  assert.equal(harness.calls.pauses[0].reason, "RECOVERY_DECISION_EVIDENCE_PERSISTENCE_FAILED", "The recovery evidence failure must retain its specific pause reason.")
  assert.equal(harness.calls.pauses[0].error, error, "The pause must receive the original persistence error when its cause is not an Error.")
})


nodeTest("preserves a post-registration submission deferral without changing the BUY reference", async () => {
  const harness = createHarness()
  harness.dependencies.submit = async (input) => {
    harness.calls.submit.push(input)
    return {
      ok: true,
      data: {
        deferred: true,
        reason: "POST_REGISTRATION_MARKET_DATA_GATE",
        details: { ageMs: 2500 },
        submittedOrders: [],
      },
    }
  }

  const result = await submitConservativeTransition({
    dependencies: harness.dependencies,
    context: harness.context,
    allocation: harness.allocation,
    balances: harness.balances,
  })

  assert.equal(result.ok, true, "A valid post-registration deferral is not a submission failure.")
  assert.equal(result.data.deferred, true, "The final result must retain its deferred state.")
  assert.equal(result.data.reason, "POST_REGISTRATION_MARKET_DATA_GATE",
    "The final result must retain the actionable deferral reason.")
  assert.deepEqual(result.data.deferralDetails, { ageMs: 2500 },
    "The final result must preserve safe deferral details.")
  assert.equal(harness.state.lastAdjustmentPrices.has("ADAUSDT"), false,
    "A deferred BUY must not advance the BUY adjustment reference.")
})

nodeTest("returns a failed submission result without changing the BUY reference", async () => {
  const harness = createHarness()
  const error = new Error("broker rejected the executable transition")
  const failedResult = {
    ok: false,
    errors: [error],
  }
  harness.dependencies.submit = async (input) => {
    harness.calls.submit.push(input)
    return failedResult
  }

  const result = await submitConservativeTransition({
    dependencies: harness.dependencies,
    context: harness.context,
    allocation: harness.allocation,
    balances: harness.balances,
  })

  assert.equal(result, failedResult, "A failed broker submission must be returned unchanged.")
  assert.deepEqual(harness.calls.shutdownRecoveryAllowed, [undefined, false],
    "The shutdown recovery submission gate must be restored after a failed submission.")
  assert.equal(harness.state.lastAdjustmentPrices.has("ADAUSDT"), false,
    "A failed BUY submission must not advance the BUY adjustment reference.")
  assert.equal(harness.state.buyReferenceOverrides.get("ADAUSDT"), "0.48",
    "A failed BUY submission must preserve the existing BUY reference override.")
})

nodeTest("submits a valid transition when optional diagnostics logging is unavailable", async () => {
  const harness = createHarness()
  harness.dependencies.logger = undefined

  const result = await submitConservativeTransition({
    dependencies: harness.dependencies,
    context: harness.context,
    allocation: harness.allocation,
    balances: harness.balances,
  })

  assert.equal(result.ok, true)
  assert.equal(harness.calls.submit.length, 1)
  assert.equal(harness.state.lastAdjustmentPrices.get("ADAUSDT"), "0.48")
})

nodeTest("supports a configured logger without an optional debug method", async () => {
  const harness = createHarness()
  harness.dependencies.logger = {}

  const result = await submitConservativeTransition({
    dependencies: harness.dependencies,
    context: harness.context,
    allocation: harness.allocation,
    balances: harness.balances,
  })

  assert.equal(result.ok, true)
  assert.equal(harness.calls.submit.length, 1)
  assert.equal(harness.state.lastAdjustmentPrices.get("ADAUSDT"), "0.48")
})

nodeTest("uses the default deferral reason and null details when a deferred submission omits them", async () => {
  const harness = createHarness()
  harness.dependencies.submit = async (input) => {
    harness.calls.submit.push(input)
    return {
      ok: true,
      data: {
        deferred: true,
        submittedOrders: [],
      },
    }
  }

  const result = await submitConservativeTransition({
    dependencies: harness.dependencies,
    context: harness.context,
    allocation: harness.allocation,
    balances: harness.balances,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.deferred, true)
  assert.equal(result.data.reason, "SUBMISSION_NOT_ALLOWED")
  assert.equal(result.data.deferralDetails, null)
  assert.equal(harness.state.lastAdjustmentPrices.has("ADAUSDT"), false)
})
nodeTest("uses the last confirmed BUY price when no explicit reference override exists", async () => {
  const harness = createHarness()
  harness.state.buyReferenceOverrides.delete("ADAUSDT")

  const result = await submitConservativeTransition({
    dependencies: harness.dependencies,
    context: harness.context,
    allocation: harness.allocation,
    balances: harness.balances,
  })

  assert.equal(result.ok, true)
  assert.equal(harness.state.lastAdjustmentPrices.get("ADAUSDT"), "0.49")
  assert.equal(harness.state.buyReferenceOverrides.has("ADAUSDT"), false)
})

nodeTest("uses the current market price when no BUY reference has been recorded", async () => {
  const harness = createHarness()
  harness.state.buyReferenceOverrides.delete("ADAUSDT")
  harness.state.lastBuyPrices.delete("ADAUSDT")

  const result = await submitConservativeTransition({
    dependencies: harness.dependencies,
    context: harness.context,
    allocation: harness.allocation,
    balances: harness.balances,
  })

  assert.equal(result.ok, true)
  assert.equal(harness.state.lastAdjustmentPrices.get("ADAUSDT"), "0.5")
  assert.equal(harness.state.buyReferenceOverrides.has("ADAUSDT"), false)
})


nodeTest("logs missing free balances as null without blocking a valid transition", async () => {
  const harness = createHarness()
  harness.balances.accountSnapshot.getFreeBalance = () => undefined

  const result = await submitConservativeTransition({
    dependencies: harness.dependencies,
    context: harness.context,
    allocation: harness.allocation,
    balances: harness.balances,
  })

  assert.equal(result.ok, true, "Absent free-balance entries must not block an otherwise valid transition.")
  assert.equal(harness.calls.submit.length, 1, "The diagnostics fallback must not prevent the executable decision from reaching submission.")
  assert.equal(harness.state.lastAdjustmentPrices.get("ADAUSDT"), "0.48", "A successful BUY must retain the existing reference-selection behavior.")
})
