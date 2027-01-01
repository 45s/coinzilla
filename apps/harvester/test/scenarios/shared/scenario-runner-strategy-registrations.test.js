import assert from "node:assert/strict"
import test from "node:test"
import { getScenarioRunnerStrategyRegistrations } from "./scenario-runner-strategy-registrations.js"

test("publishes Legacy Position Reducer identity in the generic DSR strategy catalogue", () => {
  const registrations = getScenarioRunnerStrategyRegistrations()
  const lpr = registrations.find(({ strategyKey }) => strategyKey === "LPR")

  assert.ok(lpr, "DSR must publish the LPR strategy registration.")
  assert.equal(lpr.strategyId, "legacy-position-reducer")
  assert.equal(lpr.strategyName, "Legacy Position Reducer")
  assert.equal(
    registrations.some(({ strategyKey }) => strategyKey === "RS"),
    false,
    "The former RS strategy key must not remain in the current DSR catalogue.",
  )
})

test("publishes the canonical Aggressive strategy and its shared ownership HSR scenario", () => {
  const registrations = getScenarioRunnerStrategyRegistrations()
  const aggressive = registrations.find(({ strategyKey }) => strategyKey === "GC_AGGRESSIVE")

  assert.ok(aggressive, "DSR must publish the Aggressive strategy registration.")
  assert.equal(aggressive.strategyId, "GC-aggressive")
  assert.equal(aggressive.strategyName, "Aggressive")
  assert.deepEqual(
    aggressive.scenarios.map(({ id }) => id),
    ["GC-AGGRESSIVE-SUBMISSION-OWNERSHIP-001"],
  )
})


test("publishes Grid with its executable lifecycle scenario", () => {
  const registrations = getScenarioRunnerStrategyRegistrations()
  const grid = registrations.find(({ strategyKey }) => strategyKey === "GRID")

  assert.ok(grid, "DSR must publish the Grid strategy registration.")
  assert.equal(grid.strategyId, "grid")
  assert.equal(grid.strategyName, "Grid")
  assert.deepEqual(
    grid.scenarios.map(({ id }) => id),
    ["GRID-LIFECYCLE-001"],
  )
})
