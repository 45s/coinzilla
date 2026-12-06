import assert from "node:assert/strict"
import test from "node:test"

import { executeWithHsr } from "../../../shared/hsr.js"
import { recoverySellerGraphMarketTickScenario as scenario } from "./scenario.js"

test("RS-RUNTIME-GRAPH-001 loads RS configuration without orders and submits one BUY on the first market tick", async () => {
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
      `The production graph business state must satisfy Then.${key}.`)
  }
  assert.equal(result.output.history.length, 1,
    "HSR must replay the accepted event prefix in a fresh production runtime before applying the selected event.")
  assert.equal(result.output.history[0].event.type, "MARKET_TICK")
  assert.equal(result.output.history[0].event.price, "2",
    "The first market-price event after configuration loading must trigger the BUY.")
  assert.equal(result.output.history[0].evidence.orders.some(({ side }) => side === "BUY"), true,
    "Graph evidence must contain the actual BUY submitted by production Harvester.")
  assert.ok(result.output.assertions.every((assertion) =>
    assertion.passed === true &&
    typeof assertion.name === "string" &&
    Object.hasOwn(assertion, "actual") &&
    Object.hasOwn(assertion, "expected")),
  "Every production graph assertion must expose actual and expected values.")
})
