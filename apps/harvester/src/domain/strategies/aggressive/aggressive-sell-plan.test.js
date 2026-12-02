import assert from "node:assert/strict"
import test from "node:test"
import { calculateAggressiveSellPlan } from "./aggressive-sell-plan.js"

const basePlan = {
  remainingBaseQuantity: "0.75",
  originalQuoteCost: "100",
  confirmedNetSaleProceeds: "30",
  minProfit: "1",
  feeRate: "0",
  priceTickSize: "0.01",
  quantityStepSize: "0.01",
}

test("prices remaining per-BUY SELL against total cost and already confirmed net proceeds", () => {
  const plan = calculateAggressiveSellPlan(basePlan)

  assert.deepEqual(plan, {
    quantity: "0.75",
    price: "94.67",
    requiredNetProceeds: "71",
  })
})

test("reserves base and quote SELL fees and rounds to exchange increments", () => {
  const plan = calculateAggressiveSellPlan({
    remainingBaseQuantity: "1",
    originalQuoteCost: "10",
    confirmedNetSaleProceeds: "0",
    minProfit: "0.01",
    feeRate: "0.01",
    priceTickSize: "0.01",
    quantityStepSize: "0.1",
  })

  assert.deepEqual(plan, {
    quantity: "0.9",
    price: "11.24",
    requiredNetProceeds: "10.01",
  })
})

test("leaves market-price fallback to the strategy evaluator when confirmed proceeds cover the lot target", () => {
  const plan = calculateAggressiveSellPlan({
    ...basePlan,
    confirmedNetSaleProceeds: "101",
  })

  assert.deepEqual(plan, {
    quantity: "0.75",
    price: null,
    requiredNetProceeds: "0",
  })
})

test("returns no executable SELL when fee reserve rounds remaining quantity below one step", () => {
  const plan = calculateAggressiveSellPlan({
    remainingBaseQuantity: "0.1",
    originalQuoteCost: "1",
    confirmedNetSaleProceeds: "0",
    minProfit: "0.01",
    feeRate: "0.01",
    priceTickSize: "0.01",
    quantityStepSize: "0.1",
  })

  assert.deepEqual(plan, {
    quantity: "0",
    price: null,
    requiredNetProceeds: "1.01",
  })
})

test("rejects invalid per-BUY basis, proceeds, fee and exchange increments", () => {
  assert.throws(() => calculateAggressiveSellPlan({
    ...basePlan,
    remainingBaseQuantity: "0",
  }))
  assert.throws(() => calculateAggressiveSellPlan({
    ...basePlan,
    originalQuoteCost: "-1",
  }))
  assert.throws(() => calculateAggressiveSellPlan({
    ...basePlan,
    confirmedNetSaleProceeds: "-1",
  }))
  assert.throws(() => calculateAggressiveSellPlan({
    ...basePlan,
    minProfit: "0",
  }))
  assert.throws(() => calculateAggressiveSellPlan({
    ...basePlan,
    feeRate: "1",
  }))
  assert.throws(() => calculateAggressiveSellPlan({
    ...basePlan,
    priceTickSize: "0",
  }))
})
