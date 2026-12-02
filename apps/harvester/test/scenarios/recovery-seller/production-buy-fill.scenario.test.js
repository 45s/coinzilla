import test from "node:test"
import assert from "node:assert/strict"
import {
  executeRecoverySellerRunnerScenario,
} from "./runner-adapter.js"
import { recoverySellerProductionBuyFillScenarios } from "./scenarios/production-buy-fill.js"

async function runCanonicalBuyFillScenario({ scenario }) {
  return executeRecoverySellerRunnerScenario({
    runId: `run-${scenario.id.toLowerCase()}`,
    scenarioId: scenario.id,
    input: scenario.given.input,
  })
}

test("RS-002-022: the canonical DSR scenario durably records an owned BUY Fill before Portfolio commit", async () => {
  const scenario = recoverySellerProductionBuyFillScenarios.find(({ id }) => id === "RS-002-022")
  const result = await runCanonicalBuyFillScenario({ scenario })
  assert.equal(result.passed, true,
    `The real production BUY workflow must satisfy every independent assertion: ${JSON.stringify(result.assertions)}`)
  assert.deepEqual(result.output, scenario.then,
    "The canonical production BUY scenario must preserve ownership, commission evidence, exact accounting and durable-before-projection ordering.")
})

test("RS-002-023: the canonical DSR scenario keeps Portfolio unchanged when durable BUY Fill append fails", async () => {
  const scenario = recoverySellerProductionBuyFillScenarios.find(({ id }) => id === "RS-002-023")
  const result = await runCanonicalBuyFillScenario({ scenario })
  assert.equal(result.passed, true,
    `A failed durable append must satisfy every fail-closed assertion: ${JSON.stringify(result.assertions)}`)
  assert.deepEqual(result.output, scenario.then,
    "The failed production BUY Fill append must create no durable Fill fact and leave Portfolio unchanged.")
})
