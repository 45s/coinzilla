import assert from "node:assert/strict"
import test from "node:test"
import { normalizeFinancialConfiguration } from "./financial-configuration.js"

test("normalizes shared quote budget, base quantity, and fractional fee rates without unit conversion", () => {
  assert.deepEqual(normalizeFinancialConfiguration({
    investmentLimit: "100.00",
    orderQuantity: "2.500",
    fees: {
      makerRate: "0.001",
      takerRate: "0.00075",
    },
  }), {
    investmentLimit: "100.00",
    orderQuantity: "2.500",
    fees: {
      makerRate: "0.001",
      takerRate: "0.00075",
    },
  }, "The common contract must preserve exact decimal text and fractional fee-rate units.")
})

test("accepts a zero maker rate for post-only order configurations", () => {
  assert.deepEqual(normalizeFinancialConfiguration({
    investmentLimit: "100",
    orderQuantity: "1",
    fees: {
      makerRate: "0",
      takerRate: "0.00075",
    },
  }).fees, {
    makerRate: "0",
    takerRate: "0.00075",
  }, "A zero maker rate is valid and must not be confused with a missing fee configuration.")
})

test("preserves fractional fee-rate units without interpreting them as percentages", () => {
  assert.deepEqual(normalizeFinancialConfiguration({
    investmentLimit: "100",
    orderQuantity: "1",
    fees: {
      makerRate: "0.1",
      takerRate: "0.001",
    },
  }).fees, {
    makerRate: "0.1",
    takerRate: "0.001",
  }, "A rate of 0.1 means 10%; the contract must not silently convert or infer percentage units.")
})

test("rejects missing or malformed financial configuration fields", () => {
  for (const configuration of [
    {
      investmentLimit: "100",
      orderQuantity: "1",
      fees: {
        makerRate: "0.001",
      },
    },
    {
      investmentLimit: "0",
      orderQuantity: "1",
      fees: {
        makerRate: "0.001",
        takerRate: "0.001",
      },
    },
    {
      investmentLimit: "100",
      orderQuantity: "0",
      fees: {
        makerRate: "0.001",
        takerRate: "0.001",
      },
    },
    {
      investmentLimit: "100",
      orderQuantity: "1",
      fees: {
        makerRate: "-0.001",
        takerRate: "0.001",
      },
    },
    {
      investmentLimit: "100",
      orderQuantity: "1",
      fees: {
        makerRate: "0.001",
        takerRate: "1",
      },
    },
    {
      investmentLimit: 100,
      orderQuantity: "1",
      fees: {
        makerRate: "0.001",
        takerRate: "0.001",
      },
    },
  ]) {
    assert.throws(() => normalizeFinancialConfiguration(configuration),
      "Malformed financial configuration must be rejected before strategy evaluation.")
  }
})

test("rejects legacy financial aliases even when the new contract is also present", () => {
  assert.throws(() => normalizeFinancialConfiguration({
    investmentLimit: "100",
    orderQuantity: "1",
    fees: {
      makerRate: "0.001",
      takerRate: "0.001"
    },
    makerPercent: "0.1",
    takerPercent: "0.1",
  }), /legacy field makerPercent/i, "Legacy percentage fields must be rejected even if the new fee object is also supplied.")
})
