import assert from "node:assert/strict"
import test from "node:test"
import { executeConservativeScenario } from "./runner-adapter.js"
import { getCgConservativeScenarioRegistration } from "./registry/dsr-catalog.js"

function findScenario({ registration, scenarioId }) {
  const scenario = registration.scenarios.find((item) => item.id === scenarioId)
  assert.ok(scenario, `Canonical Conservative scenario ${scenarioId} must be registered.`)
  assert.equal(scenario.executable, true,
    `Scenario ${scenarioId} must be promoted only after its production executor and input contract are registered.`)
  assert.equal(scenario.executionStatus, "EXECUTABLE",
    `Scenario ${scenarioId} must be executable in DSR only when its production executor is resolved.`)
  return scenario
}


test("CON-ACCOUNTING-001 reconciles multi-price BUYs and a partial SELL from canonical fills", async () => {
  const registration = getCgConservativeScenarioRegistration()
  findScenario({
    registration,
    scenarioId: "CON-ACCOUNTING-001",
  })

  const result = await executeConservativeScenario({
    runId: "run-con-accounting-001",
    scenarioId: "CON-ACCOUNTING-001",
  })

  assert.equal(result.passed, true,
    `Portfolio and RecoveryLedger must agree after each canonical fill: ${JSON.stringify(result.assertions)}`)
  assert.equal(result.source, "production-domain-function",
    "The accounting scenario must call production Portfolio and RecoveryLedger projections.")
  assert.deepEqual(result.output.afterFirstBuy, {
    quantity: "10",
    spent: "20.2",
    quoteNetCashFlow: "-20.2",
    buyCost: "20.2",
    netSellProceeds: "0",
  }, "The first BUY must include its actual quote commission in both accounting projections.")
  assert.deepEqual(result.output.afterSecondBuy, {
    quantity: "14.9",
    spent: "35.2",
    quoteNetCashFlow: "-35.2",
    buyCost: "35.2",
    netSellProceeds: "0",
  }, "The second BUY must subtract its actual base commission from inventory without changing quote cost.")
  assert.deepEqual(result.output.afterPartialSell, {
    quantity: "10.9",
    spent: "35.2",
    quoteNetCashFlow: "-19.36",
    buyCost: "35.2",
    netSellProceeds: "15.84",
    outstandingRecoveryAmount: "19.36",
    realizedNetProfit: "-19.36",
    appliedFillCount: 3,
  }, "The partial SELL must use actual net proceeds while preserving the authoritative cycle cost basis.")
  assert.ok(result.trace.some((step) => step.source === "Portfolio.applyFill"),
    "The scenario trace must identify the production Portfolio fill projection.")
  assert.ok(result.trace.some((step) => step.source === "RecoveryLedger.applyFill"),
    "The scenario trace must identify the production RecoveryLedger fill projection.")
})

test("CON-DECISION-001 executes permitted BUY, blocked duplicate BUY, and recovery SELL decisions through the production policy", async () => {
  const registration = getCgConservativeScenarioRegistration()
  findScenario({
    registration,
    scenarioId: "CON-DECISION-001",
  })

  const result = await executeConservativeScenario({
    runId: "run-con-decision-001",
    scenarioId: "CON-DECISION-001",
  })

  assert.equal(result.passed, true,
    `The production Conservative policy must satisfy every decision assertion: ${JSON.stringify(result.assertions)}`)
  assert.equal(result.source, "production-domain-function",
    "The decision scenario must call the production Conservative evaluator, not reimplement its decision rules.")
  assert.deepEqual(result.output.initialBuy, {
    side: "BUY",
    price: "0.099",
    quantity: "100",
    reason: "INITIAL_BUY",
  }, "An empty portfolio with valid filters must produce the correctly rounded initial BUY.")
  assert.deepEqual(result.output.activeBuyDecision, {
    action: "NO_ACTION",
    actions: [],
  }, "An existing active BUY must suppress a duplicate BUY intent.")
  assert.deepEqual(result.output.recoverySell, {
    side: "SELL",
    purpose: "RECOVERY_SELL",
    price: "0.102",
    quantity: "99",
    reason: "RECOVER_INVESTED_CAPITAL_AND_MIN_PROFIT",
  }, "An active recovery Position must produce only the correctly priced recovery SELL and never a new BUY.")
  assert.deepEqual(result.output.trailingBuy, {
    belowThreshold: {
      shouldReplace: false,
      adjustmentThreshold: "100.05",
    },
    atThreshold: {
      shouldReplace: true,
      adjustmentThreshold: "100.05",
    },
  }, "Trailing BUY repricing must wait for one full configured price step.")
  assert.deepEqual(result.output.investmentCapDecision, {
    action: "NO_ACTION",
    actions: [],
  }, "The investment cap must prevent an unaffordable initial BUY.")
  assert.deepEqual(result.output.safetyGate, {
    allowed: false,
    reason: "OPERATOR_MARKET_PAUSED",
  }, "The final production submission gate must block BUY while the market is operator-paused.")
  assert.ok(result.trace.some((step) => step.source === "evaluateConservativeStrategy"),
    "The scenario trace must identify the production Conservative strategy evaluator.")
})


test("CON-FILTER-001 executes price, quantity, minimum and maximum filter decisions through the production policy", async () => {
  const registration = getCgConservativeScenarioRegistration()
  findScenario({
    registration,
    scenarioId: "CON-FILTER-001",
  })

  const result = await executeConservativeScenario({
    runId: "run-con-filter-001",
    scenarioId: "CON-FILTER-001",
  })

  assert.equal(result.passed, true,
    `The production Conservative filter assertions must all pass: ${JSON.stringify(result.assertions)}`)
  assert.equal(result.source, "production-domain-function",
    "The filter scenario must use the production Conservative evaluator and normalized market rules.")
  assert.deepEqual(result.output.validSell, {
    quantity: "99",
    price: "0.102",
  }, "A valid recovery SELL must preserve exact tick/step rounding.")
  assert.deepEqual(result.output.maximumQuantitySell, {
    quantity: "50",
    price: "0.102",
  }, "MAX_QUANTITY must cap the current SELL without discarding the remaining inventory.")
  assert.deepEqual(result.output.maximumNotionalSell, {
    quantity: "50",
    price: "0.102",
  }, "MAX_NOTIONAL must cap the current SELL at the largest valid quantity step.")
  assert.equal(result.output.minimumQuantityDisposition.reason, "MIN_QUANTITY",
    "A candidate below minimum quantity must be rejected with the exact minimum-quantity reason.")
  assert.equal(result.output.minimumNotionalDisposition.reason, "MIN_NOTIONAL",
    "A quantity-valid candidate below minimum notional must be rejected with the exact minimum-notional reason.")
  assert.deepEqual(result.output.minimumPriceSell, {
    quantity: "99",
    price: "0.103",
  }, "MIN_PRICE must be rounded upward to a valid tick.")
  assert.deepEqual(result.output.maximumPriceDisposition, {
    status: "PRICE_FILTER_BLOCKED",
    reason: "MAX_PRICE",
  }, "MAX_PRICE must block an unplaceable recovery SELL.")
  assert.ok(result.trace.some((step) => step.source === "evaluateConservativeStrategy"),
    "The scenario trace must identify the production Conservative strategy evaluator.")
})
