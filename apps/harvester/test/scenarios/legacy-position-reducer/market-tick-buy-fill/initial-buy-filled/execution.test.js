import assert from "node:assert/strict"
import test from "node:test"

import { executeWithHsr } from "../../../shared/hsr.js"
import { getScenarioRunnerStrategyRegistrations } from "../../../shared/scenario-runner-strategy-registrations.js"
import { legacyPositionReducerGraphBuyFilledScenario as scenario } from "./scenario.js"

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

function assertCompletedGraph({ result, scenarioDefinition }) {
  assert.equal(result.status, "Completed",
    "The HSR worker must complete the full BUY fill graph.")
  assert.equal(result.output.status, "COMPLETED",
    "The production BUY fill event must advance the graph to its terminal state.")
  assert.equal(result.output.passed, true,
    `The production BUY fill behavior must satisfy its independent assertions: ${JSON.stringify(result.output.assertions)}`)
  for (const [key, expected] of Object.entries(scenarioDefinition.then)) {
    assert.deepEqual(result.output.output[key], expected,
      `The actual production business state must satisfy Then.${key}.`)
  }
  assert.equal(result.output.currentNodeId, "buy-filled",
    "The full-fill event must reach the terminal BUY-filled node.")
  assert.equal(result.output.history.length, 2,
    "The graph must submit the BUY before processing exactly one full-fill event.")
  const [submissionStep, fillStep] = result.output.history
  assert.equal(submissionStep.event.type, "MARKET_TICK",
    "The graph must create the real production BUY order through the market-data path.")
  assert.equal(submissionStep.event.price, "0.5",
    "The market at the production BUY-fill event must remain at 0.5; no later market tick follows the BUY fill.")
  assert.equal(fillStep.event.type, "BUY_FILL",
    "The second graph event must report the full BUY fill; no market tick follows the fill.")
  return fillStep
}

function assertBuyFillEvidence({ fillStep }) {
  assert.equal(fillStep.event.strategyId, "legacy-position-reducer",
    "The fill event must target the LPR-owned BUY order.")
  assert.equal(fillStep.evidence.trace[0].fillQuantity, "100",
    "The production user-data handler must receive the full remaining BUY quantity.")
  assert.equal(fillStep.evidence.trace[0].fillPrice, "0.4985",
    "The simulated exchange report must retain the BUY order limit price derived from the 0.5 market.")
  assert.equal(fillStep.evidence.trace[0].fillQuoteQuantity, "49.85",
    "The production fill must retain the exact quote quantity.")
  assert.equal(fillStep.evidence.businessState.buyOrderStatus, "FILLED",
    "The captured production broker order must be terminal FILLED.")
  assert.equal(fillStep.evidence.businessState.buyExecutedQuantity, "100",
    "The captured production order must show its full original quantity executed.")
  assert.equal(fillStep.evidence.businessState.sellOrderSubmitted, true,
    "The confirmed full BUY fill must trigger immediate recovery SELL evaluation.")
}

function assertSellSubmissionEvidence({ fillStep }) {
  const activeSells = fillStep.evidence.businessState.orders.filter((order) =>
    order.side === "SELL" && ["OPEN", "PARTIALLY_FILLED"].includes(order.status))
  assert.equal(activeSells.length, 1,
    "The Position must have exactly one active recovery SELL after the full BUY fill.")
  assert.equal(activeSells[0].quantity, "101",
    "The recovery SELL must cover the full 100 ARB confirmed inventory plus the authorized one-unit legacy slice.")
  assert.equal(activeSells[0].price, "0.5",
    "The broker-acknowledged SELL must use the current market price because it already meets the recovery and combined-cycle floor; legacy break-even is not an independent veto.")
  assert.equal(activeSells[0].strategyId, "legacy-position-reducer",
    "The actual SELL submission must retain canonical LPR strategy ownership.")
  assert.equal(fillStep.evidence.submissionCount, 2,
    "The simulated broker must receive exactly two placement calls: the initial BUY and the recovery SELL.")
  assert.equal(fillStep.evidence.businessState.brokerSubmissionCallCount, 2,
    "The captured production business state must report the actual broker placement-call count.")
  assert.equal(fillStep.evidence.businessState.sellSubmissionCallCount, 1,
    "Exactly one SELL placement call must occur during the BUY-fill event.")
  assert.equal(fillStep.evidence.businessState.sellOrderPrice, "0.5",
    "The canonical Then oracle must require the profitable mixed SELL price selected by the combined-cycle policy.")
  assert.equal(fillStep.evidence.businessState.sellOrderQuantity, "101",
    "The canonical Then oracle must require the full recovery plus authorized legacy quantity.")
  assert.equal(fillStep.evidence.businessState.sellOrderStrategyId, "legacy-position-reducer",
    "The canonical Then oracle must require LPR ownership on the broker-facing SELL.")
}

function assertPortfolioFillEvidence({ fillStep }) {
  assert.equal(fillStep.evidence.businessState.positions[0].quantity.amount, "100",
    "The production Portfolio must contain the full net base quantity from the BUY fill.")
  assert.equal(fillStep.evidence.businessState.positions[0].spent.amount, "49.85",
    "The production Portfolio must use the fill's actual quote quantity as its cost basis.")
  assert.ok(fillStep.evidence.assertions.every((assertion) => assertion.passed === true),
    "The graph evidence must prove exact-once fill application, ownership consistency and broker isolation.")
}

test("RS-RUNTIME-GRAPH-003 proves the production BUY-fill event submits one profitable SELL when market meets the combined-cycle floor", async () => {
  assertScenarioPublishedForDsr({ scenarioDefinition: scenario })
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })
  const fillStep = assertCompletedGraph({
    result,
    scenarioDefinition: scenario,
  })
  assertBuyFillEvidence({ fillStep })
  assertSellSubmissionEvidence({ fillStep })
  assertPortfolioFillEvidence({ fillStep })
})
