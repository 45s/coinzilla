import test from "node:test"
import assert from "node:assert/strict"
import {
  createJsonDigest,
  createReplayBlockDiagnostic,
  createScenarioIdentity,
  normalizeExecutionPayload,
  normalizeReplayProvenance,
} from "./replay-provenance.js"

test("scenario execution payload accepts JSON records and clones the input", () => {
  const input = {
    nested: [1, true, null],
  }
  const result = normalizeExecutionPayload({ execution: input })

  assert.deepEqual(result, input)
  assert.notEqual(result, input)
  assert.notEqual(result.nested, input.nested)
})

test("scenario execution payload rejects non-JSON values and cycles", () => {
  assert.throws(
    () => normalizeExecutionPayload({
      execution: { value: undefined },
    }),
    (error) => error.status === 400 &&
      error.code === "SCENARIO_RUNNER_EXECUTION_INVALID",
  )

  const cyclic = {}
  cyclic.self = cyclic
  assert.throws(
    () => normalizeExecutionPayload({ execution: cyclic }),
    (error) => error.status === 400 &&
      error.code === "SCENARIO_RUNNER_EXECUTION_INVALID",
  )
})

test("scenario replay identity uses stable JSON digests and canonical identifiers", () => {
  assert.equal(
    createJsonDigest({ value: 1 }),
    createJsonDigest({ value: 1 }),
  )
  assert.notEqual(
    createJsonDigest({ value: 1 }),
    createJsonDigest({ value: 2 }),
  )
  assert.equal(
    createScenarioIdentity({
      strategyId: "conservative",
      scenarioId: "buy",
    }),
    "conservative/buy",
  )
})

test("caller-supplied replay verification is never trusted", () => {
  const provenance = normalizeReplayProvenance({
    replayProvenance: {
      verified: true,
      identity: {},
    },
    sourceRevision: "abc",
  })

  assert.equal(provenance.verified, false)
  assert.ok(provenance.missing.includes(
    "caller-supplied verified replay provenance claim is not trusted",
  ))
})

test("exact replay remains blocked when source provenance or payload identity differs", () => {
  const diagnostic = createReplayBlockDiagnostic({
    original: {
      strategyId: "conservative",
      scenarioId: "buy",
      input: {},
      execution: {},
    },
    context: {
      replayProvenance: {
        verified: false,
        missing: ["runtime identity is unavailable"],
      },
    },
  })

  assert.match(diagnostic, /Exact replay is blocked/)
  assert.match(diagnostic, /runtime identity is unavailable/)
})
