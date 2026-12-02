import test from "node:test"
import assert from "node:assert/strict"
import {
  SCENARIO_WORKER_ADAPTERS,
  getScenarioRunnerStrategyRegistrations,
} from "./worker-adapters.js"

test("DSR and HSR registrations derive from the same strategy-owned worker bindings", () => {
  const registrations = getScenarioRunnerStrategyRegistrations()
  const registeredStrategyIds = registrations.map((registration) => registration.strategyId)
  const workerStrategyIds = SCENARIO_WORKER_ADAPTERS.map((adapter) => adapter.strategyId)

  assert.deepEqual(registeredStrategyIds, workerStrategyIds,
    "The public DSR catalogue and isolated HSR worker must expose the same strategy bindings in the same order.")
  assert.ok(registrations.every((registration) =>
    Array.isArray(registration.scenarios) && registration.scenarios.length > 0),
  "Every shared strategy binding must resolve its canonical scenario registry before either host is composed.")

  for (const registration of registrations) {
    const scenarioIds = registration.scenarios.map((scenario) => scenario.id)
    assert.equal(new Set(scenarioIds).size, scenarioIds.length,
      `The canonical ${registration.strategyId} registration must not contain duplicate scenario IDs.`)
  }
})
