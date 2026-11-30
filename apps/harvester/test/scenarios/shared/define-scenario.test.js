import assert from "node:assert/strict"
import test from "node:test"
import { defineScenario } from "./define-scenario.js"

function validScenario(overrides = {}) {
  return {
    id: "RS-TEST-FACTORY-001",
    name: "a valid shared scenario definition",
    priority: "P1",
    given: {
      startingBalance: "10",
    },
    when: [{
      type: "evaluate",
      inputKey: "startingBalance",
    }],
    then: {
      accepted: true,
    },
    mustNot: [
      "mutate authoritative state during a pure evaluation",
    ],
    ...overrides,
  }
}

test("defineScenario returns a deeply immutable plain definition", () => {
  const definition = defineScenario(validScenario({
    nested: {
      facts: ["one"],
    },
  }))
  assert.equal(Object.isFrozen(definition), true)
  assert.equal(Object.isFrozen(definition.given), true)
  assert.equal(Object.isFrozen(definition.when), true)
  assert.equal(Object.isFrozen(definition.when[0]), true)
  assert.equal(Object.isFrozen(definition.nested.facts), true)
})

test("defineScenario accepts the shared Conservative Given/When/Then aliases", () => {
  const definition = defineScenario({
    id: "CON-TEST-001",
    title: "a Conservative definition using the shared contract",
    category: "test",
    preconditions: ["the market is available"],
    initialState: {
      portfolio: "empty",
    },
    inputEvents: [{
      eventType: "MARKET_SNAPSHOT",
    }],
    expectedState: {
      portfolio: "unchanged",
    },
    expectedSideEffects: {
      brokerSubmission: false,
    },
    invariants: ["evaluation is side-effect free"],
  })
  assert.equal(definition.id, "CON-TEST-001")
  assert.equal(Object.isFrozen(definition), true)
})

test("defineScenario rejects missing identity, name and behavior contract", () => {
  assert.throws(() => defineScenario(null), /plain object/)
  assert.throws(() => defineScenario([]), /plain object/)
  assert.throws(() => defineScenario(validScenario({ id: "bad id" })), /stable uppercase identifier/)
  assert.throws(() => defineScenario(validScenario({ name: "" })), /name or title/)
  assert.throws(() => defineScenario(validScenario({ when: [] })), /non-empty When/)
  assert.throws(() => defineScenario(validScenario({ then: null })), /Then\/expectedState/)
  assert.throws(() => defineScenario(validScenario({ mustNot: [""] })), /array of non-empty strings/)
})

test("defineScenario rejects executable definitions without an explicit executor ID", () => {
  assert.throws(
    () => defineScenario(validScenario({ executable: true })),
    /explicit execution\.executorId/,
  )
  assert.throws(
    () => defineScenario(validScenario({ execution: { executorId: "" } })),
    /execution\.executorId/,
  )
})

test("defineScenario rejects executable values and non-plain nested objects", () => {
  assert.throws(
    () => defineScenario(validScenario({ nested: { callback() {} } })),
    /declarative data only/,
  )
  assert.throws(
    () => defineScenario(validScenario({ nested: new Date() })),
    /plain objects and arrays only/,
  )
})

test("defineScenario preserves optional undefined facts without treating them as executable values", () => {
  const definition = defineScenario(validScenario({ optionalFact: undefined }))
  assert.equal(Object.hasOwn(definition, "optionalFact"), true)
  assert.equal(definition.optionalFact, undefined)
})

test("defineScenario safely freezes cyclic declarative facts", () => {
  const facts = {}
  facts.self = facts
  const definition = defineScenario(validScenario({ facts }))
  assert.equal(Object.isFrozen(definition.facts), true)
  assert.equal(definition.facts.self, definition.facts)
})
