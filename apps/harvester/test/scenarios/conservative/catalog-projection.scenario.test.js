import assert from "node:assert/strict"
import test from "node:test"
import { getCgConservativeScenarioRegistration } from "./registry/dsr-catalog.js"
import { conservativeScenarioRegistry } from "./registry/index.js"

const EXECUTABLE_CONSERVATIVE_SCENARIO_IDS = new Set([
  "CON-RECOVERY-002",
  "CON-RECOVERY-003",
  "CON-RECOVERY-004",
  "CON-SELL-001",
])

const INSPECTED_SCENARIO_FIELDS = [
  "id",
  "title",
  "category",
  "priority",
  "description",
  "tags",
  "preconditions",
  "initialState",
  "inputEvents",
  "expectedState",
  "expectedOrders",
  "expectedAccounting",
  "expectedSideEffects",
  "invariants",
  "relatedRequirements",
  "relatedCriticalBehaviors",
  "relatedSourceFiles",
  "relatedExistingTests",
  "coverageStatus",
  "coverageReason",
  "name",
  "family",
  "authority",
  "layer",
  "configFields",
  "covers",
  "given",
  "when",
  "then",
  "mustNot",
  "subcases",
  "implementation",
  "test",
  "status",
  "evidence",
  "executable",
  "executionStatus",
  "readinessReasons",
  "execution",
  "inputSchema",
  "input",
  "defaultInput",
]

test("publishes every existing Conservative domain scenario under the CG-conservative strategy ID", () => {
  const registration = getCgConservativeScenarioRegistration()

  assert.equal(registration.strategyId, "CG-conservative",
    "The public Conservative scenario strategy ID must be CG-conservative, reserving GC for the future aggressive strategy.")
  assert.equal(registration.strategyName, "Conservative",
    "The Dashboard catalogue must display the Conservative strategy name.")
  assert.equal(registration.scenarios.length, 22,
    "All twenty-one registry-backed scenarios plus the reviewed filter-lifecycle scenario must be exposed for inspection.")
  assert.deepEqual(
    registration.scenarios.map((scenario) => scenario.id).sort(),
    conservativeScenarioRegistry.map((scenario) => scenario.id).sort(),
    "The public Dashboard catalogue must not omit, duplicate, rename or invent a Conservative scenario ID.",
  )

  for (const sourceScenario of conservativeScenarioRegistry) {
    const publicScenario = registration.scenarios.find((scenario) => scenario.id === sourceScenario.id)
    assert.ok(publicScenario,
      `Conservative scenario ${sourceScenario.id} must be present in the public runner catalogue.`)
    assert.equal(publicScenario.name, sourceScenario.title,
      `Conservative scenario ${sourceScenario.id} must keep its source registry title.`)
    assert.equal(publicScenario.status, sourceScenario.coverageStatus,
      `Conservative scenario ${sourceScenario.id} must retain its real domain coverage status.`)
    const shouldExecute = EXECUTABLE_CONSERVATIVE_SCENARIO_IDS.has(sourceScenario.id) || sourceScenario.id === "CON-FILTER-002"
    assert.equal(publicScenario.executable, shouldExecute,
      `Conservative scenario ${sourceScenario.id} must expose only the recovery-dust application scenarios backed by the isolated production-flow adapter.`)
    assert.equal(publicScenario.executionStatus, shouldExecute ? "EXECUTABLE" : "BLOCKED",
      `Conservative scenario ${sourceScenario.id} must report execution readiness independently from test-mapping status.`)
    if (shouldExecute) {
      assert.equal(publicScenario.inputSchema?.type, "object",
        `Executable Conservative scenario ${sourceScenario.id} must publish a validated JSON input schema.`)
      if (sourceScenario.id === "CON-FILTER-002") {
        assert.deepEqual(publicScenario.input, {},
          "The filter lifecycle scenario must publish deterministic empty input for its fixed production-function fixture.")
      } else {
        assert.equal(typeof publicScenario.input?.caseId, "string",
          `Executable Conservative scenario ${sourceScenario.id} must publish a default subcase for Dashboard execution.`)
      }
      assert.deepEqual(publicScenario.readinessReasons, [],
        `Executable Conservative scenario ${sourceScenario.id} must not retain stale inspection-only blockers.`)
    } else {
      assert.ok(publicScenario.readinessReasons.length > 0,
        `Non-executable Conservative scenario ${sourceScenario.id} must explain its execution blocker.`)
    }

    const expectedDetails = Object.fromEntries(INSPECTED_SCENARIO_FIELDS
      .filter((field) => Object.hasOwn(sourceScenario, field))
      .map((field) => [field, sourceScenario[field]]))
    assert.deepEqual(publicScenario.details, expectedDetails,
      `Conservative scenario ${sourceScenario.id} must preserve its declared domain inputs, expected outcomes, invariants and coverage notes.`)
  }
})
