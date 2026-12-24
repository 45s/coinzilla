import assert from "node:assert/strict"
import test from "node:test"
import { compareDecimal } from "@coinzilla/utils"
import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"
import { assertVisibleLprDecisionDiagnostics } from "../../shared/assert-lpr-policy-diagnostics.js"

function assertExecutionPassed({ execution, result }) {
  assert.equal(
    execution?.passed,
    true,
    `The real startHarvester BUY-fill event must submit the profitable SELL for ${scenario.id}: ${JSON.stringify({
      diagnostics: result.diagnostics,
      output: execution,
    })}`,
  )
  assert.equal(
    execution.output.productionAssertionsPass,
    true,
    "Every production lifecycle, persistence, ownership and broker-boundary assertion must pass.",
  )
}

function assertCanonicalOrders({ output }) {
  assert.deepEqual(
    output.orders,
    scenario.then.orders,
    "The production runtime must submit the configuration-derived BUY and independently priced SELL orders.",
  )
  assert.deepEqual(
    output.buyFill,
    scenario.then.buyFill,
    "The canonical BUY Fill must preserve the configured gross quantity and actual commission asset and amount.",
  )
  assert.deepEqual(
    output.action,
    scenario.then.action,
    "The production action must match the independently calculated configuration-derived profitable SELL.",
  )
}

function assertSellLifecycle({ output }) {
  assert.equal(
    output.sellSubmittedByBuyFillEvent,
    scenario.then.sellSubmittedByBuyFillEvent,
    "The confirmed BUY-fill user-data event itself must submit the first recovery SELL.",
  )
  assert.equal(
    output.sellRemainedSingleAndUnrepricedAfterMarketTick,
    scenario.then.sellRemainedSingleAndUnrepricedAfterMarketTick,
    "A later market tick must not duplicate or reprice the already-reserved profitable SELL.",
  )
  assert.equal(
    output.buySubmissionCallCount,
    scenario.then.buySubmissionCallCount,
    "The production runtime must make exactly one configured recovery BUY submission.",
  )
  assert.equal(
    output.sellSubmissionCallCount,
    scenario.then.sellSubmissionCallCount,
    "The production BUY-fill event must create exactly one recovery SELL submission.",
  )
  assert.equal(
    output.brokerSubmissionCallCount,
    scenario.then.brokerSubmissionCallCount,
    "The production BUY and SELL must be the only broker placement calls in this scenario.",
  )
}

function assertDurableSellOwnership({ execution, output }) {
  assert.equal(
    output.durableSellIntentRecorded,
    scenario.then.durableSellIntentRecorded,
    "The SELL intent must be durably recorded before the broker placement side effect.",
  )
  assert.equal(
    output.sellReservationGatePassed,
    scenario.then.sellReservationGatePassed,
    "The acknowledged SELL must retain the exact registered Position/cycle ownership from its durable intent.",
  )
  assert.equal(
    output.stopFactAppended,
    scenario.then.stopFactAppended,
    "A valid first profitable SELL must not latch a safety STOP.",
  )
  assert.equal(
    output.userDataQueueDrained,
    scenario.then.userDataQueueDrained,
    "The confirmed BUY-fill event must be fully processed before the scenario evaluates the SELL.",
  )
  for (const assertionName of [
    "the canonical BUY Fill records the configured commission asset and amount exactly",
    "the BUY-fill user-data event submits the profitable resting SELL before any later market tick",
    "the SELL intent is recorded before broker acknowledgement",
    "the SELL outcome is recorded after broker acknowledgement",
    "the durable SELL intent, registered cycle ownership and acknowledged outcome identify the same order",
  ]) {
    assert.ok(
      execution.assertions.some((assertion) =>
        assertion.name === assertionName && assertion.passed),
      `Production HSR assertion failed: ${assertionName}`,
    )
  }
}

test("RS-RUNTIME-LINEA-PRODUCTION-CONFIG-SELL-001 executes the real startHarvester BUY-fill event and submits its first profitable SELL using a test-owned strategy fixture", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })
  const execution = result.output
  const output = execution?.output

  assertExecutionPassed({
    execution,
    result,
  })
  assertCanonicalOrders({ output })
  assertSellLifecycle({ output })
  assertDurableSellOwnership({
    execution,
    output,
  })
  assertVisibleLprDecisionDiagnostics({
    execution,
    symbol: scenario.input.symbol,
  })
  assert.ok(
    compareDecimal({
      left: output.action.price,
      right: scenario.input.marketPrice,
    }) > 0,
    "A market price below the profitability floor must leave a profitable resting SELL, not suppress it.",
  )
})
