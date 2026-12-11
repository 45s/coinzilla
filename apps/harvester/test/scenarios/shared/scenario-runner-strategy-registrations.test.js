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
