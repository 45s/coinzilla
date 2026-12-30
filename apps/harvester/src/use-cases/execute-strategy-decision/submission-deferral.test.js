import assert from "node:assert/strict"
import test from "node:test"
import { deferAfterDurableSubmissionIntent,
  deferRegisteredSubmission,
  deferUnregisteredSubmission,
  hasConflictingSubmissionOwnership,
  createSubmissionCandidateWithRegisteredOwnership,
  handlePostRegistrationDeferral } from "./submission-deferral.js"

const candidate = { pendingOrder: { clientOrderId: "client-1",
  side: "BUY" },
  purpose: "CONSERVATIVE_BUY",
  ownership: { strategyId: "CG_coinGrabber",
  positionId: "position-1" } }
function context(overrides = {}) {
  return { onSubmissionDeferred: async () => {},
    onSubmissionFailure: async () => {},
    onDurableSubmissionOutcome: async () => ({ ok: true,
    data: { durable: true } }),
    getSubmissionDeferral: () => null,
    ...overrides }
}

test("records durable, registered and unregistered deferrals", async () => {
  const ctx = context()
  assert.equal((await deferAfterDurableSubmissionIntent({ context: ctx,
    candidate,
    deferral: { reason: "SUBMISSION_GATE_ERROR" } })).data.deferred, true)
  assert.equal((await deferRegisteredSubmission({ context: ctx,
    candidate,
    errors: [],
    reason: "DURABLE_SUBMISSION_INTENT_NOT_COMMITTED" })).data.deferred, true)
  assert.equal((await deferUnregisteredSubmission({ context: ctx,
    candidate,
    deferral: { reason: "SUBMISSION_GATE_ERROR" } })).data.deferred, true)
})

test("handles durable outcome failure and deferral evidence publication failure", async () => {
  let failures = 0
  const failed = context({ onDurableSubmissionOutcome: async () => ({ ok: false,
    errors: [new Error("append failed")] }),
    onSubmissionFailure: async () => { failures += 1 } })
  assert.equal((await deferAfterDurableSubmissionIntent({ context: failed,
    candidate,
    deferral: { reason: "DURABLE_SUBMISSION_INTENT_NOT_COMMITTED" } })).ok, false)
  assert.equal(failures, 1)
  const evidence = context({ onSubmissionDeferred: async () => { throw new Error("publish failed") } })
  const result = await deferRegisteredSubmission({ context: evidence,
    candidate,
    errors: [],
    reason: "SUBMISSION_GATE_ERROR" })
  assert.equal(result.data.deferred, false)
  assert.equal(result.errors[0].message, "publish failed")
})

test("detects ownership conflicts and preserves registered ownership", () => {
  assert.equal(hasConflictingSubmissionOwnership({ candidate,
    registeredOwnership: candidate.ownership }), false)
  assert.equal(hasConflictingSubmissionOwnership({ candidate: { ...candidate,
    strategyId: "OTHER" },
    registeredOwnership: { strategyId: "CG_coinGrabber" } }), true)
  assert.equal(hasConflictingSubmissionOwnership({}), false)
  assert.equal(createSubmissionCandidateWithRegisteredOwnership({ candidate }).purpose, candidate.purpose)
  const merged = createSubmissionCandidateWithRegisteredOwnership({ candidate: { pendingOrder: candidate.pendingOrder },
    registeredOwnership: candidate.ownership })
  assert.equal(merged.purpose, undefined)
  assert.equal(merged.ownership, candidate.ownership)
})

test("handles absent, present and throwing post-registration gates", async () => {
  assert.equal(await handlePostRegistrationDeferral({ context: context(),
    candidate }), null)
  const deferred = await handlePostRegistrationDeferral({ context: context({ getSubmissionDeferral: () => ({ reason: "SUBMISSION_GATE_ERROR" }) }),
    candidate })
  assert.equal(deferred.data.deferred, true)
  const failed = await handlePostRegistrationDeferral({ context: context({ getSubmissionDeferral: () => { throw new Error("gate failed") } }),
    candidate })
  assert.equal(failed.ok, false)
})


test("preserves already-prefixed explanations and derives validation and unknown-outcome metadata", async () => {
  const events = []
  const ctx = context({ onSubmissionDeferred: async (event) => events.push(event) })
  const prefixed = await deferUnregisteredSubmission({
    context: ctx,
    candidate,
    deferral: { reason: "CUSTOM",
      explanation: "REASON: already explained" },
  })
  assert.equal(prefixed.data.explanation, "REASON: already explained")
  const plain = await deferUnregisteredSubmission({
    context: ctx,
    candidate,
    deferral: { reason: "CUSTOM",
      explanation: "plain explanation" },
  })
  assert.equal(plain.data.explanation, "REASON: plain explanation")
  const validation = await deferRegisteredSubmission({
    context: ctx,
    candidate,
    errors: [{ failureClass: "VALIDATION",
      retrySafe: true,
      outcomeUnknown: true,
      message: "invalid" }],
    reason: "CUSTOM",
  })
  assert.equal(validation.data.failureClass, "VALIDATION")
  assert.equal(validation.data.retrySafe, true)
  assert.equal(validation.data.outcomeUnknown, true)
  assert.equal(events.length, 3)
})

test("returns the original durable-intent error after recording a successful durable rejection outcome", async () => {
  const expected = new Error("strategy rejected")
  let deferredEvent
  const ctx = context({ onSubmissionDeferred: async (event) => { deferredEvent = event } })
  const result = await deferAfterDurableSubmissionIntent({
    context: ctx,
    candidate,
    deferral: { reason: "SUBMISSION_GATE_ERROR",
      explanation: "REASON: gate closed" },
    error: expected,
  })
  assert.equal(result.ok, false)
  assert.equal(result.errors[0], expected)
  assert.equal(deferredEvent.explanation, "REASON: gate closed")
})


test("explains uncertain durable-intent commits without authorizing a broker retry", async () => {
  const result = await deferUnregisteredSubmission({
    context: context(),
    candidate,
    deferral: { reason: "DURABLE_SUBMISSION_INTENT_COMMIT_UNKNOWN" },
  })
  assert.match(result.data.explanation, /outcome is uncertain/)
  assert.match(result.data.explanation, /must not be retried/)
})


test("persists a durable REJECTED outcome before cleaning up a post-registration stale-price deferral", async () => {
  const outcomes = []
  const deferredEvents = []
  const ctx = context({
    getSubmissionDeferral: () => ({
      reason: "MARKET_PRICE_STALE",
      explanation: "REASON: Market price became stale after registration; broker placement was not attempted.",
    }),
    onDurableSubmissionOutcome: async (event) => {
      outcomes.push(event)
      return {
        ok: true,
        data: { durable: true },
      }
    },
    onSubmissionDeferred: async (event) => deferredEvents.push(event),
  })

  const result = await handlePostRegistrationDeferral({
    context: ctx,
    candidate,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.deferred, true)
  assert.deepEqual(outcomes.map(({ outcome }) => outcome), ["REJECTED"],
    "A post-registration gate deferral must close the durable intent with a known REJECTED/not-sent outcome.")
  assert.equal(deferredEvents.length, 1)
  assert.equal(deferredEvents[0].registered, true)
  assert.equal(deferredEvents[0].brokerRequestAttempted, false)
})

test("durably closes a post-registration gate exception before returning the original error", async () => {
  const gateError = new Error("freshness resolver failed")
  const outcomes = []
  const deferredEvents = []
  const ctx = context({
    getSubmissionDeferral: () => { throw gateError },
    onDurableSubmissionOutcome: async (event) => {
      outcomes.push(event)
      return {
        ok: true,
        data: { durable: true },
      }
    },
    onSubmissionDeferred: async (event) => deferredEvents.push(event),
  })

  const result = await handlePostRegistrationDeferral({
    context: ctx,
    candidate,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0], gateError)
  assert.deepEqual(outcomes.map(({ outcome }) => outcome), ["REJECTED"])
  assert.equal(deferredEvents[0].brokerRequestAttempted, false)
})
