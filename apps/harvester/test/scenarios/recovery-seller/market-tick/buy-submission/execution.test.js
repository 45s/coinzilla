import assert from "node:assert/strict"
import test from "node:test"

import { executeWithHsr } from "../../../shared/hsr.js"
import { getRecoverySellerRunnerCatalog } from "../../runner-adapter.js"
import { recoverySellerGraphMarketTickScenario as scenario } from "./scenario.js"

test("RS-RUNTIME-GRAPH-001 proves the production initial BUY decision and resulting state", async () => {
  const [catalogEntry] = getRecoverySellerRunnerCatalog({
    scenarioDefinitions: [scenario],
  })
  assert.equal(catalogEntry.executable, true,
    `The canonical graph must be discoverable as executable: ${JSON.stringify(catalogEntry.readinessReasons)}`)

  const result = await executeWithHsr({
    strategyId: "RS",
    scenario,
  })

  assert.equal(result.status, "Completed",
    "The HSR worker must complete the canonical graph run.")
  assert.equal(result.output.status, "COMPLETED",
    "The selected production event must advance the graph to its terminal state.")
  assert.equal(result.output.passed, true,
    `The production graph behavior must satisfy its independent assertions: ${JSON.stringify(result.output.assertions)}`)
  for (const [key, expected] of Object.entries(scenario.then)) {
    assert.deepEqual(result.output.output[key], expected,
      `The actual production business state must satisfy Then.${key}.`)
  }

  assert.equal(result.output.history.length, 1,
    "The graph must execute one market event after its configuration-only root.")
  assert.equal(result.output.history[0].event.type, "MARKET_TICK")
  assert.equal(result.output.history[0].event.symbol, "ARBUSDT",
    "The event must target the market configured by this scenario.")
  assert.equal(result.output.history[0].event.price, "1",
    "The first market-price event must trigger the initial BUY decision.")

  assert.deepEqual(result.output.history[0].evidence.orders, scenario.then.orders,
    "The captured production broker orders must exactly match the scenario's independent expected orders.")
  assert.deepEqual(result.output.output.orders, scenario.then.orders,
    "The final graph business state must expose the same exact order evidence.")
  assert.deepEqual(result.output.output.positions, [],
    "An OPEN unfilled BUY must not create a production Portfolio position.")
  assert.deepEqual(result.output.output.brokerFillIds, [],
    "No broker fill may exist before the simulated exchange reports a fill.")
  assert.deepEqual(result.output.output.portfolioAppliedFillIds, [],
    "No fill may be applied to the production Portfolio before a fill event.")
  assert.equal(result.output.output.sellOrderSubmitted, false,
    "The initial BUY event must not submit a SELL order.")
  assert.equal(result.output.output.sellOrderStatus, "NOT_SUBMITTED",
    "No recovery SELL may exist before the BUY is filled.")
  assert.ok(result.output.assertions.every((assertion) =>
    assertion.passed === true &&
    typeof assertion.name === "string" &&
    Object.hasOwn(assertion, "actual") &&
    Object.hasOwn(assertion, "expected")),
  "Every production graph assertion must expose actual and expected values.")
})
