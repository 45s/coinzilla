import assert from "node:assert/strict"
import test from "node:test"
import { compareDecimal } from "@coinzilla/utils"
import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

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
    "The production runtime must submit the exact independently specified BUY and SELL orders.",
  )
  assert.deepEqual(
    output.buyFill,
    scenario.then.buyFill,
    "The canonical BUY Fill must preserve the configured gross quantity and actual base-asset commission.",
  )
  assert.deepEqual(
    output.action,
    scenario.then.action,
    "The production action must be the exact independently specified profitable SELL.",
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

function assertVisibleLprDecisionDiagnostics({ execution }) {
  const diagnosticStep = execution.trace.find((step) =>
    step.step === "lpr-decision-diagnostics")
  assert.ok(diagnosticStep, "The production HSR result must expose LPR decision diagnostics.")
  const records = diagnosticStep.output
  assert.ok(records.length > 0, "The production LPR runtime must emit bounded decision traces.")
  const configuration = records.find((record) =>
    record.message === "LPR_ORDER_TRACE diagnostics.configuration")
  assert.equal(configuration?.level, "warn",
    "The production runtime must confirm that DEBUG_LPR_SELL_ORDER is enabled.")
  assert.equal(configuration?.outcome, "ENABLED")
  assert.ok(records.every((record) => record.level !== "debug"),
    `DEBUG_LPR_SELL_ORDER=enabled must promote DEBUG traces; DEBUG records: ${JSON.stringify(records.filter((record) => record.level === "debug"))}`)
  for (const message of [
    "LPR_ORDER_TRACE buy_decision.output",
    "LPR_ORDER_TRACE authorization.output",
    "LPR_ORDER_TRACE submission.result",
  ]) {
    assert.ok(records.some((record) => record.message === message),
      `The production trace must include ${message}.`)
  }
  const buyInput = records.find((record) =>
    record.message === "LPR_ORDER_TRACE buy_decision.input")
  assert.ok(buyInput?.marketPrice?.price && buyInput?.pairConfig?.orderQuantity,
    "The production BUY trace must expose all configured market and sizing inputs.")
  assert.ok(buyInput?.tradingRules?.constraints?.length > 0 &&
    buyInput?.readiness && buyInput?.cycleState,
  "The production BUY trace must expose exchange rules, lifecycle state and readiness gates.")
  const sellInput = records.find((record) =>
    record.message === "LPR_ORDER_TRACE sell_decision.input")
  const sellBranch = records.find((record) =>
    record.message === "LPR_ORDER_TRACE sell_decision.branch")
  assert.ok(sellInput?.planInput?.recoveryQuantity && sellInput?.recoveryPosition?.quantity,
    "The production SELL trace must expose the complete recovery planner and Position inputs.")
  assert.ok(sellInput?.tradingRules?.constraints?.length > 0 && sellInput?.readiness,
    "The production SELL trace must expose exchange rules and every readiness gate.")
  assert.equal(sellBranch?.branch, "ELIGIBLE_SELL",
    "The production SELL trace must identify the eligible SELL branch.")
  assert.ok(records.some((record) =>
    record.symbol === scenario.input.symbol &&
    (Number.isSafeInteger(record.marketEventId) ||
      (typeof record.marketEventId === "string" && record.marketEventId.length > 0))),
  `Decision traces must retain symbol and market-event correlation: ${JSON.stringify(records)}`)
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
    "the canonical BUY Fill records the configured base-asset commission exactly",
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

test("RS-RUNTIME-LINEA-PRODUCTION-CONFIG-SELL-001 executes the real startHarvester BUY-fill event and submits its first profitable SELL", async () => {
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
  assertVisibleLprDecisionDiagnostics({ execution })
  assert.ok(
    compareDecimal({
      left: output.action.price,
      right: scenario.input.marketPrice,
    }) > 0,
    "A market price below the profitability floor must leave a profitable resting SELL, not suppress it.",
  )
})
