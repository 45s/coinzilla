import assert from "node:assert/strict"
import test from "node:test"
import { calculateAggressiveRecoverySellPlan } from "./aggressive-recovery-sell-plan.js"

const basePlan = {
  activeBaseQuantity: "2",
  marketPrice: "45.001",
  activeOriginalBuyCostBasis: "100",
  activeConfirmedNetSaleProceeds: "20",
  keepQuantity: "0",
  minProfit: "1",
  feeRate: "0",
  priceTickSize: "0.01",
  quantityStepSize: "0.01",
}

test("plans one consolidated recovery SELL against active-lot cost and confirmed proceeds", () => {
  assert.deepEqual(calculateAggressiveRecoverySellPlan(basePlan), {
    quantity: "2",
    price: "40.5",
    requiredNetProceeds: "81",
  })
})

test("reserves configured keep quantity and exchange fee/filter increments", () => {
  assert.deepEqual(calculateAggressiveRecoverySellPlan({
    ...basePlan,
    activeBaseQuantity: "2.019",
    keepQuantity: "0.1",
    feeRate: "0.01",
    quantityStepSize: "0.01",
  }), {
    quantity: "1.9",
    price: "43.07",
    requiredNetProceeds: "81",
  })
})

test("does not require additional proceeds after active lots already meet recovery economics", () => {
  assert.deepEqual(calculateAggressiveRecoverySellPlan({
    ...basePlan,
    activeConfirmedNetSaleProceeds: "101",
  }), {
    quantity: "2",
    price: "45.01",
    requiredNetProceeds: "0",
  })
})

test("returns a non-executable quantity when keep quantity consumes sellable inventory", () => {
  assert.deepEqual(calculateAggressiveRecoverySellPlan({
    ...basePlan,
    activeBaseQuantity: "0.1",
    keepQuantity: "0.1",
    quantityStepSize: "0.1",
  }), {
    quantity: "0",
    price: null,
    requiredNetProceeds: "81",
  })
})

test("rejects incomplete, negative or invalid recovery inputs", () => {
  for (const invalid of [
    { activeBaseQuantity: "0" },
    { marketPrice: "0" },
    { activeOriginalBuyCostBasis: "-1" },
    { activeConfirmedNetSaleProceeds: "-1" },
    { keepQuantity: "-1" },
    { minProfit: "-1" },
    { minProfit: "0" },
    { feeRate: "1" },
    { priceTickSize: "0" },
    { quantityStepSize: "0" },
  ]) {
    const invalidPlan = {
      ...basePlan,
      ...invalid,
    }
    assert.throws(() => calculateAggressiveRecoverySellPlan(invalidPlan))
  }
})
