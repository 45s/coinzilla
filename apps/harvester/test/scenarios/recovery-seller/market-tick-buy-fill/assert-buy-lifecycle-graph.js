import assert from "node:assert/strict"
import { executeWithHsr } from "../../shared/hsr.js"
import { getScenarioRunnerStrategyRegistrations } from "../../shared/scenario-runner-strategy-registrations.js"

function getRecoverySellerRegistration() {
  const registration = getScenarioRunnerStrategyRegistrations().find(
    (item) => item.strategyId === "legacy-position-reducer",
  )
  assert.ok(registration, "Legacy Position Reducer must be present in the canonical strategy catalogue consumed by DSR.")
  return registration
}

function assertScenarioPublishedAndLinked({
    scenario,
    registration,
  }) {
  const published = registration.scenarios.find((item) => item.id === scenario.id)
  assert.ok(published, `DSR must discover canonical BUY lifecycle scenario ${scenario.id}.`)
  assert.equal(published.executable, true, `DSR must publish ${scenario.id} as HSR-executable: ${JSON.stringify(published.readinessReasons)}`)
  assert.equal(published.status, "PARTIAL", "An executable application graph must not falsely promote domain coverage to VERIFIED.")
  const priorId = scenario.id === "RS-RUNTIME-GRAPH-006" ? "RS-RUNTIME-GRAPH-005" : "RS-RUNTIME-GRAPH-004"
  const prior = registration.scenarios.find((item) => item.id === priorId)
  assert.ok(prior?.nextScenarioIds?.includes(scenario.id), `DSR navigation from ${priorId} must publish ${scenario.id} as a valid next lifecycle branch.`)
}

function assertGraphCompleted({
    result,
    scenario,
    expectedEvents,
    terminalNodeId,
  }) {
  assert.equal(result.status, "Completed", `HSR must complete ${scenario.id} using the production Harvester composition.`)
  assert.equal(result.output.status, "COMPLETED", `The production event sequence for ${scenario.id} must reach its terminal graph state.`)
  assert.equal(result.output.passed, true, `Every independent production evidence assertion for ${scenario.id} must pass: ${JSON.stringify({
    assertions: result.output.assertions,
    history: result.output.history.map((step) => ({
      event: step.event?.type ?? step.event,
      trace: step.evidence?.trace,
      businessState: {
        positionQuantities: step.evidence?.businessState?.positionQuantities,
        positionSpentAmounts: step.evidence?.businessState?.positionSpentAmounts,
        orders: step.evidence?.businessState?.orders,
        brokerFillCount: step.evidence?.businessState?.brokerFillCount,
        portfolioAppliedFillCount: step.evidence?.businessState?.portfolioAppliedFillCount,
      },
    })),
  })}`)
  for (const [key, expected] of Object.entries(scenario.then)) {
    assert.deepEqual(result.output.output[key], expected, `Actual production state for ${scenario.id} must satisfy canonical Then.${key}.`)
  }
  assert.equal(result.output.currentNodeId, terminalNodeId, `The ordered BUY lifecycle events must reach terminal node ${terminalNodeId}.`)
  assert.deepEqual(
    result.output.history.map((step) => step.event.type),
    expectedEvents,
    "HSR history must preserve the exact ordered market and exchange user-data events defined by this scenario.",
  )
}

function assertOrderIdentityAndExactOnceAccounting({ result, expectedBrokerFillCount }) {
  const firstState = result.output.history[0].evidence.businessState
  const finalState = result.output.history.at(-1).evidence.businessState
  const firstOrder = firstState.orderIdentities.find((order) =>
    order.side === "BUY" && order.strategyId === "legacy-position-reducer")
  const finalOrder = finalState.orderIdentities.find((order) =>
    order.side === "BUY" && order.strategyId === "legacy-position-reducer")
  assert.ok(firstOrder?.brokerOrderId && finalOrder?.brokerOrderId, "The production evidence must expose the accepted brokerOrderId.")
  assert.ok(firstOrder?.clientOrderId && finalOrder?.clientOrderId, "The production evidence must expose the original clientOrderId.")
  assert.equal(finalOrder.brokerOrderId, firstOrder.brokerOrderId, "Every fill and terminal report must retain the accepted brokerOrderId.")
  assert.equal(finalOrder.clientOrderId, firstOrder.clientOrderId, "Every event must retain the original BUY client correlation ID.")
  for (const step of result.output.history) {
    const identity = step.evidence.businessState.orderIdentities.find((order) =>
      order.side === "BUY" && order.strategyId === "legacy-position-reducer")
    assert.equal(identity?.brokerOrderId, firstOrder.brokerOrderId, "Every lifecycle checkpoint must preserve the accepted brokerOrderId.")
    assert.equal(identity?.clientOrderId, firstOrder.clientOrderId, "Every lifecycle checkpoint must preserve the original clientOrderId.")
  }
  assert.equal(finalState.sellOrderSubmitted, true,
    "Confirmed BUY inventory must retain recovery SELL coverage while the BUY remains open or terminal.")
  const activeSells = finalState.orders.filter((order) =>
    order.side === "SELL" && ["OPEN", "PARTIALLY_FILLED"].includes(order.status))
  assert.equal(activeSells.length, 1,
    "An LPR Position must have exactly one active recovery SELL after every confirmed BUY fill.")
  assert.equal(finalState.brokerFillIds.length, expectedBrokerFillCount, "Broker history must contain exactly the expected number of distinct BUY fills.")
  assert.equal(finalState.portfolioAppliedFillIds.length, expectedBrokerFillCount, "Every confirmed BUY fill must be applied to Portfolio exactly once.")
  assert.deepEqual(finalState.brokerFillIds, finalState.portfolioAppliedFillIds, "Broker fill history and Portfolio-applied fill identities must match exactly.")
  assert.ok(
    result.output.history.every((step) => step.evidence.assertions.every((assertion) => assertion.passed === true)),
    "Every graph transition must retain passing production assertions for event injection, exact-once accounting, ownership and broker isolation.",
  )
  return finalState
}

function assertIncrementalFillFacts({
    result,
    expectedFills,
  }) {
  const fillSteps = result.output.history.filter((step) =>
    step.event.type === "BUY_PARTIAL_FILL" || step.event.type === "BUY_FILL")
  assert.equal(fillSteps.length, expectedFills.length, "The graph must contain exactly the expected number of confirmed BUY execution reports.")
  for (const [index, step] of fillSteps.entries()) {
    assert.equal(step.evidence.trace[0].fillQuantity, expectedFills[index].quantity, `BUY fill ${index + 1} must report only its independently specified incremental base quantity.`)
    assert.equal(step.evidence.trace[0].fillQuoteQuantity, expectedFills[index].quoteQuantity, `BUY fill ${index + 1} must retain the exact independently calculated quote cost.`)
    assert.equal(step.evidence.businessState.brokerFillCount, index + 1, `After BUY fill ${index + 1}, broker history must contain that fill exactly once.`)
    assert.equal(step.evidence.businessState.portfolioAppliedFillCount, index + 1, `After BUY fill ${index + 1}, Portfolio must have applied that fill exactly once.`)
  }
}

export async function executeWithHsrAndAssertBuyLifecycleGraph({ scenario, expectedEvents, expectedFills, terminalNodeId, expectedBrokerFillCount }) {
  const registration = getRecoverySellerRegistration()
  assertScenarioPublishedAndLinked({
    scenario,
    registration,
  })
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })
  assertGraphCompleted({
    result,
    scenario,
    expectedEvents,
    terminalNodeId,
  })
  const finalBusinessState = assertOrderIdentityAndExactOnceAccounting({
    result,
    expectedBrokerFillCount,
  })
  assertIncrementalFillFacts({
    result,
    expectedFills,
  })
  const finalBuyOrder = finalBusinessState.orders.find((order) =>
    order.side === "BUY" && order.strategyId === "legacy-position-reducer")
  return {
    finalBusinessState,
    finalBuyOrder,
  }
}
