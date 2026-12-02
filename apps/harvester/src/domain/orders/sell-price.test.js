import assert from "node:assert/strict"
import test from "node:test"
import {
  calculateFeeAdjustedSellQuantity,
  calculateMinimumSellPrice,
} from "./sell-price.js"

test("reserves base-asset fee and rounds SELL quantity down to the exchange step", () => {
  const quantity = calculateFeeAdjustedSellQuantity({
    activeQuantity: "99",
    keepQuantity: "0",
    feeRate: "0.001",
    quantityStepSize: "0.1",
  })

  assert.equal(quantity, "98.9")
})

test("returns zero when the fee-adjusted residual is below one quantity step", () => {
  const quantity = calculateFeeAdjustedSellQuantity({
    activeQuantity: "1.1",
    keepQuantity: "1",
    feeRate: "0.01",
    quantityStepSize: "0.1",
  })

  assert.equal(quantity, "0")
})

test("calculates the minimum net-proceeds price and rounds upward only when needed", () => {
  const exactTick = calculateMinimumSellPrice({
    quantity: "99",
    requiredNetProceeds: "9.9",
    feeRate: "0",
    priceTickSize: "0.001",
  })
  const aboveTick = calculateMinimumSellPrice({
    quantity: "99",
    requiredNetProceeds: "9.9000001",
    feeRate: "0",
    priceTickSize: "0.001",
  })

  assert.equal(exactTick, "0.1")
  assert.equal(aboveTick, "0.101")
})

test("protects net quote proceeds against the configured SELL fee rate", () => {
  const price = calculateMinimumSellPrice({
    quantity: "10",
    requiredNetProceeds: "100",
    feeRate: "0.01",
    priceTickSize: "0.01",
  })

  assert.equal(price, "10.11")
})

test("rejects invalid quantity, proceeds, fee rate, and exchange increments", () => {
  assert.throws(() => calculateFeeAdjustedSellQuantity({
    activeQuantity: "1",
    keepQuantity: "0",
    feeRate: "1",
    quantityStepSize: "0.1",
  }))
  assert.throws(() => calculateFeeAdjustedSellQuantity({
    activeQuantity: "1",
    keepQuantity: "-1",
    feeRate: "0",
    quantityStepSize: "0.1",
  }))
  assert.throws(() => calculateMinimumSellPrice({
    quantity: "0",
    requiredNetProceeds: "1",
    feeRate: "0",
    priceTickSize: "0.01",
  }))
  assert.throws(() => calculateMinimumSellPrice({
    quantity: "1",
    requiredNetProceeds: "1",
    feeRate: "1",
    priceTickSize: "0.01",
  }))
})
