import assert from "node:assert/strict"
import test from "node:test"

import { executeWithHsr } from "../../../shared/hsr.js"
import { getScenarioRunnerStrategyRegistrations } from "../../../shared/scenario-runner-strategy-registrations.js"
import { recoverySellerGraphBuyFilledScenario as scenario } from "./scenario.js"

function assertScenarioPublishedForDsr({ scenarioDefinition }) {
  const recoverySellerRegistration = getScenarioRunnerStrategyRegistrations().find(
    ({ strategyId }) => strategyId === "legacy-position-reducer",
  )
  assert.ok(recoverySellerRegistration,
    "The canonical Legacy Position Reducer strategy must be published to the DSR catalogue.")
  const publishedScenario = recoverySellerRegistration.scenarios.find(
    ({ id }) => id === scenarioDefinition.id,
  )
  assert.ok(publishedScenario,
    "The full-fill graph must be discoverable in the same canonical catalogue consumed by DSR.")
  assert.equal(publishedScenario.executable, true,
    `The DSR catalogue must publish the full-fill graph as HSR-executable: ${JSON.stringify(publishedScenario.readinessReasons)}`)
  const initialBuyScenario = recoverySellerRegistration.scenarios.find(
    ({ id }) => id === "RS-RUNTIME-GRAPH-001",
  )
  assert.equal(initialBuyScenario?.nextScenarioId, scenarioDefinition.id,
    "The initial-BUY graph must link directly to the published full-fill scenario.")
}

test("RS-RUNTIME-GRAPH-003 proves a full BUY fill is processed and applied by the production Harvester runtime", async () => {
  assertScenarioPublishedForDsr({ scenarioDefinition: scenario })

  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })

  assert.equal(result.status, "Completed",
    "The HSR worker must complete the full BUY fill graph.")
  assert.equal(result.output.status, "COMPLETED",
    "The production BUY fill event must advance the graph to its terminal state.")
  assert.equal(result.output.passed, true,
    `The production BUY fill behavior must satisfy its independent assertions: ${JSON.stringify(result.output.assertions)}`)
  for (const [key, expected] of Object.entries(scenario.then)) {
    assert.deepEqual(result.output.output[key], expected,
      `The actual production business state must satisfy Then.${key}.`)
  }

  assert.equal(result.output.currentNodeId, "buy-filled",
    "The full-fill event must reach the terminal BUY-filled node.")
  assert.equal(result.output.history.length, 2,
    "The graph must submit the BUY before processing exactly one full-fill event.")
  const [submissionStep, fillStep] = result.output.history
  assert.equal(submissionStep.event.type, "MARKET_TICK",
    "The first graph event must create the real production BUY order.")
  assert.equal(fillStep.event.type, "BUY_FILL",
    "The second graph event must report the full BUY fill.")
  assert.equal(fillStep.event.strategyId, "legacy-position-reducer",
    "The fill event must target the LPR-owned BUY order.")
  assert.equal(fillStep.evidence.trace[0].fillQuantity, "100",
    "The production user-data handler must receive the full remaining BUY quantity.")
  assert.equal(fillStep.evidence.trace[0].fillPrice, "0.997",
    "The simulated exchange report must retain the BUY order limit price.")
  assert.equal(fillStep.evidence.trace[0].fillQuoteQuantity, "99.7",
    "The production fill must retain the exact quote quantity.")
  assert.equal(fillStep.evidence.businessState.buyOrderStatus, "FILLED",
    "The captured production broker order must be terminal FILLED.")
  assert.equal(fillStep.evidence.businessState.buyExecutedQuantity, "100",
    "The captured production order must show its full original quantity executed.")
  assert.equal(fillStep.evidence.businessState.sellOrderSubmitted, true,
    "The confirmed full BUY fill must trigger immediate recovery SELL evaluation.")
  const activeSells = fillStep.evidence.businessState.orders.filter((order) =>
    order.side === "SELL" && ["OPEN", "PARTIALLY_FILLED"].includes(order.status))
  assert.equal(activeSells.length, 1,
    "The Position must have exactly one active recovery SELL after the full BUY fill.")
  assert.equal(activeSells[0].quantity, "101",
    "The recovery SELL must cover the full 100 ARB confirmed inventory.")
  assert.equal(fillStep.evidence.businessState.positions[0].quantity.amount, "100",
    "The production Portfolio must contain the full net base quantity from the BUY fill.")
  assert.equal(fillStep.evidence.businessState.positions[0].spent.amount, "99.7",
    "The production Portfolio must use the fill's actual quote quantity as its cost basis.")
  assert.ok(fillStep.evidence.assertions.every((assertion) => assertion.passed === true),
    "The graph evidence must prove exact-once fill application, ownership consistency and broker isolation.")
})
