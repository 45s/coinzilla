import assert from "node:assert/strict"
import test from "node:test"
import { getCgConservativeScenarioRegistration } from "./registry/dsr-catalog.js"
import { conservativeScenarioRegistry } from "./registry/index.js"
import { createScenarioExecutorRegistry } from "../shared/execution-contract.js"

const EXECUTABLE_CONSERVATIVE_SCENARIO_IDS = new Set([
  "CON-RECOVERY-002",
  "CON-RECOVERY-003",
  "CON-RECOVERY-004",
  "CON-SELL-001",
  "CON-SELL-002",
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
  "executionStatus",
  "readinessReasons",
  "defaultInput",
]

test("publishes every existing Conservative domain scenario under the CG-conservative strategy ID", () => {
  const registration = getCgConservativeScenarioRegistration()

  assert.equal(registration.strategyId, "CG-conservative",
    "The public Conservative scenario strategy ID must be CG-conservative, reserving GC for the future aggressive strategy.")
  assert.equal(registration.strategyName, "Conservative",
    "The Dashboard catalogue must display the Conservative strategy name.")
  assert.equal(registration.scenarios.length, 23,
    "All twenty-two registry-backed scenarios plus the reviewed filter-lifecycle scenario must be exposed for inspection.")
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
      if (sourceScenario.id === "CON-FILTER-002" || sourceScenario.id === "CON-SELL-002") {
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


test("Conservative DSR projection blocks definitions whose executor ID has no registered binding", () => {
  const registration = getCgConservativeScenarioRegistration({
    executorRegistry: createScenarioExecutorRegistry(),
  })
  const executableDeclarations = conservativeScenarioRegistry.filter((scenario) => scenario.executable === true)
  assert.ok(executableDeclarations.length > 0,
    "The regression must exercise at least one canonical Conservative executable declaration.")
  for (const definition of executableDeclarations) {
    const projected = registration.scenarios.find((scenario) => scenario.id === definition.id)
    assert.equal(projected.executable, false,
      `Conservative scenario ${definition.id} must not be advertised as executable when its declared executor is unresolved.`)
    assert.equal(projected.executionStatus, "BLOCKED",
      `Conservative scenario ${definition.id} must fail closed in the public DSR catalogue when its executor is missing.`)
    assert.ok(projected.readinessReasons.some((reason) => reason.includes("executor")),
      `Conservative scenario ${definition.id} must explain that its executor binding is unavailable.`)
  }
})
