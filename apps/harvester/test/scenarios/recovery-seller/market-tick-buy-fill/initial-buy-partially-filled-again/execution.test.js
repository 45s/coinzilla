import assert from "node:assert/strict"
import test from "node:test"
import { subtractDecimal } from "@coinzilla/utils"

import { executeWithHsr } from "../../../shared/hsr.js"
import { getScenarioRunnerStrategyRegistrations } from "../../../shared/scenario-runner-strategy-registrations.js"
import { recoverySellerScenarioRegistry } from "../../registry/index.js"
import { recoverySellerGraphBuyPartiallyFilledAgainScenario as scenario } from "./scenario.js"

function assertScenarioPublishedForDsr({ scenarioDefinition }) {
  const registration = getScenarioRunnerStrategyRegistrations().find(
    ({ strategyId }) => strategyId === "RS",
  )
  assert.ok(registration,
    "The Recovery Seller strategy registration must be available to the DSR catalogue.")
  const publishedScenario = registration.scenarios.find(
    ({ id }) => id === scenarioDefinition.id,
  )
  assert.ok(publishedScenario,
    "DSR must publish the exact canonical GRAPH-005 definition.")
  assert.equal(publishedScenario.executable, true,
    "DSR must expose GRAPH-005 as executable through the production HSR executor.")
  assert.equal(publishedScenario.status, "PARTIAL",
    "Runtime graph executability must not claim complete RS domain coverage.")
  const previousScenario = registration.scenarios.find(
    ({ id }) => id === "RS-RUNTIME-GRAPH-004",
  )
  assert.deepEqual(previousScenario?.nextScenarioIds, [scenarioDefinition.id],
    "GRAPH-004 must offer GRAPH-005 as its next graph without replacing earlier navigation.")
}

function assertCompletedGraph({ result }) {
  assert.equal(result.status, "Completed",
    "The process-backed HSR worker must complete the canonical second-partial-fill graph.")
  assert.equal(result.output.status, "COMPLETED",
    "The second partial-fill event must reach its declared terminal graph state.")
  assert.equal(result.output.passed, true,
    `Every production graph assertion must pass: ${JSON.stringify(result.output.assertions)}`)
  assert.equal(result.output.currentNodeId, "second-partial-fill",
    "The second partial fill must advance the production graph to its terminal node.")
  assert.equal(result.output.history.length, 3,
    "The graph must replay one initial market tick and two ordered partial-fill events.")
}

function assertPartialFillEvents({ result }) {
  const [marketTick, firstFill, secondFill] = result.output.history
  assert.equal(marketTick.event.type, "MARKET_TICK",
    "The first event must submit the original production BUY through market data.")
  for (const fillStep of [firstFill, secondFill]) {
    assert.equal(fillStep.event.type, "BUY_PARTIAL_FILL",
      "Each execution event must report a partial fill against the same BUY.")
    assert.equal(fillStep.event.quantity, "40",
      "Each exchange report must confirm exactly 40 ARB.")
  }
  return {
    firstFill,
    secondFill,
  }
}

function assertFirstPartialFillState({ firstFill }) {
  const { businessState } = firstFill.evidence
  assert.equal(businessState.buyOrderStatus, "PARTIALLY_FILLED",
    "The first fill must leave the original BUY nonterminal.")
  assert.equal(businessState.buyExecutedQuantity, "40",
    "The first partial fill must record only 40 executed ARB.")
  assert.deepEqual(businessState.positionQuantities, ["40"],
    "After the first event, Portfolio inventory must contain only 40 ARB.")
  assert.deepEqual(businessState.positionSpentAmounts, ["39.88"],
    "After the first event, Portfolio cost must be exactly 39.88 USDT.")
  assert.equal(businessState.brokerFillCount, 1,
    "The first event must create exactly one broker fill.")
  assert.equal(businessState.portfolioAppliedFillCount, 1,
    "The first event must apply exactly one fill to Portfolio.")
  assert.equal(businessState.sellOrderSubmitted, false,
    "The first partial fill must not submit a recovery SELL.")
  assert.ok(firstFill.evidence.assertions.every(({ passed }) => passed === true),
    "All first-fill production ownership, exact-once and isolation assertions must pass.")
}

function assertFillEvidence({ firstFill, secondFill }) {
  assert.equal(firstFill.evidence.trace[0].fillQuantity, "40",
    "The production user-data handler must receive the first 40 ARB fill.")
  assert.equal(firstFill.evidence.trace[0].fillQuoteQuantity, "39.88",
    "The first fill quote cost must equal 40 ARB multiplied by 0.997 USDT.")
  assert.equal(secondFill.evidence.trace[0].fillQuantity, "40",
    "The production user-data handler must receive the second 40 ARB fill.")
  assert.equal(secondFill.evidence.trace[0].fillQuoteQuantity, "39.88",
    "The second fill quote cost must independently equal 40 ARB multiplied by 0.997 USDT.")
  assert.ok(secondFill.evidence.assertions.every(({ passed }) => passed === true),
    "All second-fill production ownership, exact-once and isolation assertions must pass.")
}

function assertCumulativeBusinessState({ result, secondFill }) {
  const { businessState } = secondFill.evidence
  assert.equal(businessState.orders.length, 1,
    "Both partial fills must update one accepted BUY order rather than creating a replacement order.")
  const [buyOrder] = businessState.orders
  assert.equal(buyOrder.side, "BUY",
    "The only submitted order must remain the original BUY.")
  assert.equal(buyOrder.price, "0.997",
    "The original BUY limit price must remain unchanged across both partial fills.")
  assert.equal(buyOrder.quantity, "100",
    "The original accepted BUY quantity must remain 100 ARB.")
  assert.equal(buyOrder.executedQuantity, "80",
    "The same BUY order must accumulate both confirmed fills to 80 ARB.")
  assert.equal(buyOrder.status, "PARTIALLY_FILLED",
    "The BUY must remain nonterminal while 20 ARB are still unfilled.")
  assert.equal(
    subtractDecimal({
      left: buyOrder.quantity,
      right: buyOrder.executedQuantity,
    }),
    "20",
    "Exactly 20 ARB must remain on the original open BUY order.",
  )
  assert.deepEqual(businessState.positionQuantities, ["80"],
    "The production Portfolio must contain only the cumulative 80 confirmed ARB.")
  assert.deepEqual(businessState.positionSpentAmounts, ["79.76"],
    "The production Portfolio cost basis must equal 39.88 USDT for each of the two fills.")
  assert.equal(businessState.brokerFillCount, 2,
    "The simulated exchange history must contain exactly two canonical fills.")
  assert.equal(businessState.portfolioAppliedFillCount, 2,
    "The production Portfolio must apply each of the two canonical fills exactly once.")
  assert.equal(new Set(businessState.brokerFillIds).size, 2,
    "The two partial executions must have distinct canonical fill identities.")
  assert.deepEqual(businessState.portfolioAppliedFillIds, businessState.brokerFillIds,
    "The two broker fill identities must match the two fills applied to the production Portfolio.")
  assert.equal(businessState.sellOrderSubmitted, false,
    "A still-open partial BUY must not cause Recovery Seller to submit a recovery SELL.")
  assert.equal(businessState.sellOrderStatus, "NOT_SUBMITTED",
    "No recovery SELL order may exist before the BUY becomes terminal.")
  assert.equal(result.output.output.orders.length, 1,
    "The final production state must contain one BUY order and no duplicate BUY or SELL.")
  assert.ok(result.output.assertions.every(({ passed }) => passed === true),
    "Every captured HSR production assertion must pass for both partial-fill transitions.")
}

test("RS-RUNTIME-GRAPH-005 proves a second partial BUY fill accumulates on the same production order", async () => {
  const registeredScenario = recoverySellerScenarioRegistry.find(
    ({ id }) => id === scenario.id,
  )
  assert.ok(registeredScenario,
    "The registry must discover the sibling canonical scenario definition.")
  assert.equal(registeredScenario.id, scenario.id,
    "The discovered registry entry must retain the sibling scenario ID.")
  assert.deepEqual(registeredScenario.when, scenario.when,
    "The registry must preserve the canonical sequence of production events.")
  assert.deepEqual(registeredScenario.graph, scenario.graph,
    "The registry must preserve the canonical graph nodes and transitions.")
  assert.deepEqual(registeredScenario.then, scenario.then,
    "The registry must preserve the canonical exact financial outcomes.")
  assertScenarioPublishedForDsr({
    scenarioDefinition: scenario,
  })
  const result = await executeWithHsr({
    strategyId: "RS",
    scenario,
  })
  assertCompletedGraph({ result })
  const { firstFill, secondFill } = assertPartialFillEvents({ result })
  assertFillEvidence({
    firstFill,
    secondFill,
  })
  assertFirstPartialFillState({ firstFill })
  assertCumulativeBusinessState({
    result,
    secondFill,
  })
})
