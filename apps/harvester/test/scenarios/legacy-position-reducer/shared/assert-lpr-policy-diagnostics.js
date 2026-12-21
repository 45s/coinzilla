import assert from "node:assert/strict"

export function assertLprDiagnosticConfiguration({ records } = {}) {
  const configuration = records.find((record) =>
    record.message === "LPR_ORDER_TRACE diagnostics.configuration")
  assert.equal(configuration?.level, "warn",
    "The production runtime must confirm that DEBUG_LPR_SELL_ORDER is enabled.")
  assert.equal(configuration?.outcome, "ENABLED")
  assert.ok(records.every((record) => record.level !== "debug"),
    "DEBUG_LPR_SELL_ORDER=enabled must promote every LPR trace to WARN.")
}

function assertBuyMarketAndSizing({ input } = {}) {
  assert.ok(input?.marketPrice?.price && input?.pairConfig?.orderQuantity,
    "The production BUY trace must expose market price and configured sizing.")
}

function assertBuyMarketRules({ input, expectedBranch } = {}) {
  assert.ok(input?.marketMetadata && typeof input.tradingRulesValid === "boolean" &&
    Number.isInteger(input.tradingRuleCount),
  "The production BUY trace must expose market metadata and exchange-rule validity, including missing data.")
  assert.ok(input?.pairConfig &&
    Object.hasOwn(input.pairConfig, "externalOrdersPolicy"),
  "The production BUY trace must expose the configured external-order policy or explicit absence.")
  if (expectedBranch === "ELIGIBLE_BUY") {
    assert.ok(input.marketMetadata.marketId && input.tradingRulesValid &&
      input.tradingRuleCount > 0 && input.supportedOrderTypesValid === true &&
      input.supportedOrderTypeCount > 0,
    "An eligible BUY must have canonical market identity and complete exchange rules.")
  }
}

function assertBuyPositionContext({ input } = {}) {
  assert.ok(input?.legacyPosition,
    "The production BUY trace must expose the configured legacy Position inputs.")
  assert.ok(input?.cycleState?.cycleId && Object.hasOwn(input, "recoveryPosition"),
    "The production BUY trace must expose cycle and recovery Position inputs.")
}

function assertBuyReadiness({ input } = {}) {
  assert.ok(input?.readiness,
    "The production BUY trace must expose every readiness gate.")
}

function assertLprBuyPolicyInputValues({ input, expectedBranch } = {}) {
  assertBuyMarketAndSizing({ input })
  assertBuyMarketRules({
    input,
    expectedBranch,
  })
  assertBuyPositionContext({ input })
  assertBuyReadiness({ input })
}
function assertLprBuyPolicyExpectedOutcome({
  records,
  expectedReconciliationComplete,
  expectedOutcome,
  expectedReasonCode,
  expectedBranch,
} = {}) {
  const input = records.find((record) =>
    record.message === "LPR_ORDER_TRACE buy_decision.input")
  if (expectedReconciliationComplete !== undefined) {
    assert.equal(input.readiness.reconciliationComplete, expectedReconciliationComplete)
  }
  const output = records.find((record) =>
    record.message === "LPR_ORDER_TRACE buy_decision.output")
  const branch = records.find((record) =>
    record.message === "LPR_ORDER_TRACE buy_decision.branch")
  if (expectedOutcome !== undefined) {
    assert.equal(output?.buyDecision?.outcome, expectedOutcome)
  }
  if (expectedReasonCode !== undefined) {
    assert.equal(output?.buyDecision?.reasonCode, expectedReasonCode)
  }
  if (expectedBranch !== undefined) {
    assert.equal(branch?.branch, expectedBranch)
  }
}

export function assertLprBuyPolicyInput({
  records,
  expectedReconciliationComplete,
  expectedOutcome,
  expectedReasonCode,
  expectedBranch,
} = {}) {
  const input = records.find((record) =>
    record.message === "LPR_ORDER_TRACE buy_decision.input")
  assertLprBuyPolicyInputValues({
    input,
    expectedBranch,
  })
  assertLprBuyPolicyExpectedOutcome({
    records,
    expectedReconciliationComplete,
    expectedOutcome,
    expectedReasonCode,
    expectedBranch,
  })
}
function getSellTraceTradingRules({ input } = {}) {
  return Array.isArray(input?.tradingRules)
    ? input.tradingRules
    : input?.tradingRules?.constraints
}

function assertSellTraceExchangeRulesAndReadiness({ input } = {}) {
  const tradingRules = getSellTraceTradingRules({ input })
  assert.ok(Array.isArray(tradingRules) && tradingRules.length > 0 && input?.readiness,
    `The production SELL trace must expose exchange rules and readiness gates: ${JSON.stringify({
      tradingRules,
      tradingRuleCount: input?.tradingRuleCount,
      readiness: input?.readiness,
    })}`)
}

export function assertLprSellPolicyInput({ records } = {}) {
  const input = records.find((record) =>
    record.message === "LPR_ORDER_TRACE sell_decision.input")
  const branch = records.find((record) =>
    record.message === "LPR_ORDER_TRACE sell_decision.branch")
  assert.ok(input?.planInput?.recoveryQuantity && input?.recoveryPosition?.quantity,
    "The production SELL trace must expose recovery Position and complete planner inputs.")
  assertSellTraceExchangeRulesAndReadiness({ input })
  assert.equal(branch?.branch, "ELIGIBLE_SELL",
    "The production SELL trace must identify the eligible SELL branch.")
}

export function assertVisibleLprDecisionDiagnostics({ execution, symbol } = {}) {
  const diagnosticStep = execution.trace.find((step) =>
    step.step === "lpr-decision-diagnostics")
  assert.ok(diagnosticStep, "The production HSR result must expose LPR decision diagnostics.")
  const records = diagnosticStep.output
  assert.ok(records.length > 0, "The production LPR runtime must emit bounded decision traces.")
  assert.ok(records.some((record) =>
    record.message === "LPR_ORDER_TRACE transition.input"),
  "The production trace must capture every transition input before validation.")
  assert.ok(records.some((record) =>
    record.message === "LPR_ORDER_TRACE snapshot.input"),
  "The production trace must capture the raw snapshot before validation.")
  assertLprDiagnosticConfiguration({ records })
  for (const message of [
    "LPR_ORDER_TRACE buy_decision.output",
    "LPR_ORDER_TRACE sell_decision.output",
    "LPR_ORDER_TRACE authorization.output",
    "LPR_ORDER_TRACE submission.result",
  ]) {
    assert.ok(records.some((record) => record.message === message),
      `The production trace must include ${message}.`)
  }
  assertLprBuyPolicyInput({
    records,
    expectedBranch: "ELIGIBLE_BUY",
  })
  assertLprSellPolicyInput({ records })
  assert.ok(records.some((record) =>
    record.symbol === symbol &&
    (Number.isSafeInteger(record.marketEventId) ||
      (typeof record.marketEventId === "string" && record.marketEventId.length > 0))),
  `Decision traces must retain symbol and market-event correlation: ${JSON.stringify(records)}`)
}
