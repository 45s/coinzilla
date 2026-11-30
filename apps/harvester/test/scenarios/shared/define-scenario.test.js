import assert from "node:assert/strict"
import test from "node:test"
import { defineScenario } from "./define-scenario.js"

function validScenario(overrides = {}) {
  return {
    id: "RS-TEST-FACTORY-001",
    family: "RS-TEST",
    name: "a valid shared scenario definition",
    priority: "P1",
    authority: ["test/domain-contract.md"],
    layer: "APPLICATION",
    configFields: ["RS_PAIR.orderQuantity"],
    covers: {
      rules: ["RS_TEST_RULE"],
      decisions: [],
      states: [],
      transitions: [],
      invariants: [],
    },
    given: { startingBalance: "10" },
    when: [{ type: "evaluate", inputKey: "startingBalance" }],
    then: { accepted: true },
    mustNot: ["mutate authoritative state during a pure evaluation"],
    subcases: [],
    implementation: ["src/example.js"],
    test: { file: "test/example.test.js", title: "runs the example" },
    status: "TEST-MAPPED",
    evidence: null,
    ...overrides,
  }
}

test("defineScenario returns a deeply immutable plain definition without freezing caller input", () => {
  const source = validScenario({ nested: { facts: ["one"] } })
  const definition = defineScenario(source)
  assert.equal(Object.isFrozen(definition), true)
  assert.equal(Object.isFrozen(definition.given), true)
  assert.equal(Object.isFrozen(definition.when), true)
  assert.equal(Object.isFrozen(definition.when[0]), true)
  assert.equal(Object.isFrozen(definition.nested.facts), true)
  assert.equal(Object.isFrozen(source), false)
  assert.equal(Object.isFrozen(source.nested), false)
  source.nested.facts.push("two")
  assert.deepEqual(definition.nested.facts, ["one"])
})

test("defineScenario normalizes Conservative aliases into the shared canonical envelope", () => {
  const definition = defineScenario({
    id: "CON-TEST-001",
    family: "CG-conservative",
    title: "a Conservative definition using the shared contract",
    priority: "P0",
    authority: ["apps/harvester/docs/domain/CONSERVATIVE_DOMAIN_SPECIFICATION.md"],
    layer: "APPLICATION",
    configFields: [],
    covers: { requirements: [], criticalBehaviors: [], rules: [], decisions: [], states: [], transitions: [], invariants: [] },
    category: "test",
    preconditions: ["the market is available"],
    initialState: { portfolio: "empty" },
    inputEvents: [{ eventType: "MARKET_SNAPSHOT" }],
    expectedState: { portfolio: "unchanged" },
    expectedSideEffects: { brokerSubmission: false },
    invariants: ["evaluation is side-effect free"],
    subcases: [],
    implementation: [],
    test: null,
    evidence: null,
    status: "SPECIFIED",
  })
  assert.equal(definition.id, "CON-TEST-001")
  assert.equal(definition.name, definition.title)
  assert.deepEqual(definition.given, definition.initialState)
  assert.deepEqual(definition.when, definition.inputEvents)
  assert.deepEqual(definition.then, definition.expectedState)
  assert.deepEqual(definition.mustNot, definition.invariants)
  assert.equal(Object.isFrozen(definition), true)
})

test("defineScenario rejects malformed identity, metadata and behavior contract", () => {
  assert.throws(() => defineScenario(null), /plain object/)
  assert.throws(() => defineScenario([]), /plain object/)
  assert.throws(() => defineScenario(validScenario({ id: "bad id" })), /stable uppercase identifier/)
  assert.throws(() => defineScenario(validScenario({ name: "" })), /non-empty name/)
  assert.throws(() => defineScenario(validScenario({ family: "" })), /family identifier/)
  assert.throws(() => defineScenario(validScenario({ authority: [] })), /authority/)
  assert.throws(() => defineScenario(validScenario({ layer: "application" })), /layer/)
  assert.throws(() => defineScenario(validScenario({ priority: "P9" })), /priority/)
  assert.throws(() => defineScenario(validScenario({ when: [] })), /non-empty When/)
  assert.throws(() => defineScenario(validScenario({ then: null })), /Then object/)
  assert.throws(() => defineScenario(validScenario({ mustNot: [""] })), /mustNot/)
  assert.throws(() => defineScenario(validScenario({ covers: { rules: ["bad id"] } })), /covers.rules/)
  assert.throws(() => defineScenario(validScenario({ subcases: [{ id: "dup", description: "one" }, { id: "dup", description: "two" }] })), /unique valid id/)
})

test("defineScenario validates execution declarations and readiness consistency", () => {
  assert.throws(() => defineScenario(validScenario({ executable: true })), /resolved executor/)
  assert.throws(() => defineScenario(validScenario({ execution: { executorId: "" } })), /valid executorId/)
  assert.throws(() => defineScenario(validScenario({ execution: { executorId: "valid.id", extra: true } })), /only a valid executorId/)
  assert.throws(() => defineScenario(validScenario({ executable: false })), /readinessReasons/)
  assert.throws(() => defineScenario(validScenario({
    executable: true,
    execution: { executorId: "example.executor" },
    readinessReasons: ["still blocked"],
  })), /non-blocked readiness/)
  const blocked = defineScenario(validScenario({
    executable: false,
    execution: { executorId: "example.executor" },
    readinessReasons: ["missing isolated persistence adapter"],
  }))
  assert.equal(blocked.executable, false)
})

test("defineScenario validates JSON Schema and default input", () => {
  const schema = {
    type: "object",
    required: ["quantity"],
    additionalProperties: false,
    properties: {
      quantity: { type: "string", pattern: "^[0-9]+$" },
    },
  }
  assert.throws(() => defineScenario(validScenario({ inputSchema: { type: "object" } })), /properties/)
  assert.throws(() => defineScenario(validScenario({ inputSchema: { type: "object", required: [], additionalProperties: false, properties: { rows: { type: "array", items: { type: "string", pattern: "[" } } } } })), /regular expression/)
  assert.throws(() => defineScenario(validScenario({ inputSchema: schema, defaultInput: { quantity: "x" } })), /pattern/)
  assert.throws(() => defineScenario(validScenario({ defaultInput: { quantity: "1" } })), /requires inputSchema/)
  const valid = defineScenario(validScenario({ inputSchema: schema, defaultInput: { quantity: "10" } }))
  assert.deepEqual(valid.defaultInput, { quantity: "10" })
})

test("defineScenario rejects executable values, accessors and non-plain nested objects", () => {
  assert.throws(() => defineScenario(validScenario({ nested: { callback() {} } })), /declarative data/)
  assert.throws(() => defineScenario(validScenario({ nested: new Date() })), /plain objects and arrays/)
  const accessor = validScenario()
  Object.defineProperty(accessor, "computed", { enumerable: true, get: () => "unsafe" })
  assert.throws(() => defineScenario(accessor), /data properties/)
})

test("defineScenario preserves optional undefined facts and safely clones cyclic declarative facts", () => {
  const facts = {}
  facts.self = facts
  const definition = defineScenario(validScenario({ optionalFact: undefined, facts }))
  assert.equal(Object.hasOwn(definition, "optionalFact"), true)
  assert.equal(definition.optionalFact, undefined)
  assert.equal(Object.isFrozen(definition.facts), true)
  assert.equal(definition.facts.self, definition.facts)
})
