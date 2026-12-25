import assert from "node:assert/strict"
import test from "node:test"
import { validateLegacyPositionReducerScenarioRegistry } from "./validate-registry.js"

function createRuntimeScenario({ subcaseId }) {
  return {
    id: "RS-RUNTIME-GRAPH-002",
    family: "LPR-RUNTIME",
    name: "Concurrent strategy graph",
    priority: "P1",
    authority: ["owner-approved graph contract"],
    layer: "APPLICATION",
    configFields: [],
    covers: {
      rules: [],
      decisions: [],
      states: [],
      transitions: [],
      invariants: [],
    },
    given: {},
    when: [{ type: "MARKET_TICK" }],
    then: {},
    mustNot: [],
    subcases: [{
      id: subcaseId,
      description: "A runtime graph subcase",
      status: "PARTIAL",
      test: null,
      evidence: null,
    }],
    implementation: ["apps/harvester/src/bootstrap/start-harvester.js"],
    test: null,
    status: "PARTIAL",
    evidence: null,
  }
}

test("runtime scenario subcases use the parent runtime ID plus one letter", () => {
  const result = validateLegacyPositionReducerScenarioRegistry({
    scenarios: [createRuntimeScenario({ subcaseId: "RS-RUNTIME-GRAPH-002-A" })],
  })
  assert.equal(
    result.valid,
    true,
    `Runtime graph subcases must follow their parent ID; errors: ${result.errors.join("; ")}`,
  )
})

test("runtime scenario subcases reject missing or multi-character suffixes", () => {
  for (const subcaseId of ["RS-RUNTIME-GRAPH-002", "RS-RUNTIME-GRAPH-002-AB"]) {
    const result = validateLegacyPositionReducerScenarioRegistry({
      scenarios: [createRuntimeScenario({ subcaseId })],
    })
    assert.equal(
      result.valid,
      false,
      `Runtime graph subcase ID ${subcaseId} must fail the one-letter suffix contract.`,
    )
  }
})
