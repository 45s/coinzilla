import assert from "node:assert/strict"
import test from "node:test"
import { subtractDecimal } from "@coinzilla/utils"

import { executeWithHsr } from "../../../shared/hsr.js"
import { getScenarioRunnerStrategyRegistrations } from "../../../shared/scenario-runner-strategy-registrations.js"
import { legacyPositionReducerGraphBuyPartiallyFilledScenario as scenario } from "./scenario.js"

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
    "The partial-fill graph must be discoverable in the same canonical catalogue consumed by DSR.")
  assert.equal(publishedScenario.executable, true,
    `The DSR catalogue must publish the partial-fill graph as HSR-executable: ${JSON.stringify(publishedScenario.readinessReasons)}`)
  assert.equal(publishedScenario.status, "PARTIAL",
    "HSR executability must not promote this APPLICATION graph to VERIFIED domain coverage.")

  const initialBuyScenario = recoverySellerRegistration.scenarios.find(
    ({ id }) => id === "RS-RUNTIME-GRAPH-001",
  )
  assert.equal(initialBuyScenario?.nextScenarioId, "RS-RUNTIME-GRAPH-003",
    "The initial-BUY graph must retain its existing full-fill continuation.")
  assert.deepEqual(initialBuyScenario?.nextScenarioIds, [scenarioDefinition.id],
    "The initial-BUY graph must publish the partial-fill graph as its second independent continuation.")
  assert.equal(Object.isFrozen(initialBuyScenario?.nextScenarioIds), true,
    "Canonical branch metadata must remain immutable after registry discovery.")
}

function assertCompletedGraph({ result }) {
  assert.equal(result.status, "Completed",
    "The HSR worker must complete the canonical partial BUY fill graph.")
  assert.equal(result.output.status, "COMPLETED",
    "The production partial-fill event must advance the graph to its terminal state.")
  assert.equal(result.output.passed, true,
    `The production partial-fill behavior must satisfy its independent assertions: ${JSON.stringify(result.output.assertions)}`)
  for (const [key, expected] of Object.entries(scenario.then)) {
    assert.deepEqual(result.output.output[key], expected,
      `The actual production business state must satisfy Then.${key}.`)
  }
  assert.equal(result.output.currentNodeId, "buy-partially-filled",
    "The partial-fill event must reach the partial BUY terminal node.")
  assert.equal(result.output.history.length, 2,
    "The graph must submit one BUY before processing exactly one partial-fill event.")
}

function assertPartialFillTrace({ result }) {
  const [submissionStep, partialFillStep] = result.output.history
  assert.equal(submissionStep.event.type, "MARKET_TICK",
    "The first graph event must create the real production BUY order.")
  assert.equal(partialFillStep.event.type, "BUY_PARTIAL_FILL",
    "The second graph event must report a partial BUY execution.")
  assert.equal(partialFillStep.event.strategyId, "legacy-position-reducer",
    "The partial fill must target the Legacy Position Reducer-owned BUY order.")
  assert.equal(partialFillStep.event.quantity, "40",
    "The simulated exchange report must contain only the confirmed partial quantity.")
  assert.equal(partialFillStep.evidence.trace[0].fillQuantity, "40",
    "The production user-data handler must receive the exact confirmed base quantity.")
  assert.equal(partialFillStep.evidence.trace[0].fillPrice, "0.997",
    "The partial fill must retain the acknowledged BUY limit price.")
  assert.equal(partialFillStep.evidence.trace[0].fillQuoteQuantity, "39.88",
    "The partial fill quote cost must be independently exact: 40 ARB multiplied by 0.997 USDT.")
}

function assertPartialBuyBusinessState({ result }) {
  const { businessState } = result.output.history[1].evidence
  const [buyOrder] = businessState.orders
  assert.equal(businessState.buyOrderStatus, "PARTIALLY_FILLED",
    "The production OrderRegistry projection must retain the BUY as nonterminal.")
  assert.equal(businessState.buyExecutedQuantity, "40",
    "The production order must record only the executed 40 ARB.")
  assert.equal(buyOrder.quantity, "100",
    "The open BUY must retain its original accepted quantity.")
  assert.equal(
    subtractDecimal({
      left: buyOrder.quantity,
      right: buyOrder.executedQuantity,
    }),
    "60",
    "The original BUY must retain exactly 60 ARB unfilled and open.",
  )
  assert.equal(businessState.sellOrderSubmitted, true,
    "Confirmed partial BUY inventory must receive a recovery SELL when all independent gates pass.")
  assert.equal(businessState.sellOrderStatus, "OPEN",
    "The recovery SELL must be active while the original BUY remains partially filled.")
  const activeSells = businessState.orders.filter((order) =>
    order.side === "SELL" && ["OPEN", "PARTIALLY_FILLED"].includes(order.status))
  assert.equal(activeSells.length, 1,
    "The Position must have exactly one active recovery SELL.")
  assert.equal(activeSells[0].quantity, "41",
    "The first SELL must cover 40 confirmed recovery ARB plus the configured 1 ARB legacy slice, not the unfilled BUY remainder.")
  assert.equal(businessState.positions[0].quantity.amount, "40",
    "The production Portfolio must contain only the confirmed 40 ARB, not the unfilled order remainder.")
  assert.equal(businessState.positions[0].spent.amount, "39.88",
    "The production Portfolio cost basis must use the actual 39.88 USDT partial-fill quote cost.")
  assert.deepEqual(businessState.brokerFillIds, businessState.portfolioAppliedFillIds,
    "The canonical broker fill history and production Portfolio must contain the same applied fill identity.")
  assert.equal(businessState.brokerFillIds.length, 1,
    "The simulated broker must record exactly one partial BUY fill.")
  assert.ok(result.output.history[1].evidence.assertions.every((assertion) => assertion.passed === true),
    "The captured production evidence must prove exact-once accounting, ownership consistency and broker isolation.")
}

test("RS-RUNTIME-GRAPH-004 proves a partial BUY fill updates only confirmed production inventory and leaves the BUY open", async () => {
  assertScenarioPublishedForDsr({ scenarioDefinition: scenario })
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })
  assertCompletedGraph({ result })
  assertPartialFillTrace({ result })
  assertPartialBuyBusinessState({ result })
})
