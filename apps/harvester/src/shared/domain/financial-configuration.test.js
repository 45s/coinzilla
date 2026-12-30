import assert from "node:assert/strict"
import test from "node:test"
import { normalizeFinancialConfiguration } from "./financial-configuration.js"
import {
  HarvesterFinancialConfigurationError,
  FINANCIAL_CONFIGURATION_ERROR_CODES,
} from "./financial-configuration-error.js"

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


test("reports invalid shared financial configuration with owner-specific codes and preserved causes", () => {
  assert.throws(
    () => normalizeFinancialConfiguration({
      investmentLimit: "0",
      orderQuantity: "1",
      fees: {
        makerRate: "0.001",
        takerRate: "0.001",
      },
    }),
    (error) => error instanceof HarvesterFinancialConfigurationError &&
      error.code === FINANCIAL_CONFIGURATION_ERROR_CODES.INVALID_AMOUNT &&
      error.context.field === "investmentLimit",
  )
  assert.throws(
    () => normalizeFinancialConfiguration({
      investmentLimit: "100",
      orderQuantity: "1",
      fees: {
        makerRate: "not-a-decimal",
        takerRate: "0.001",
      },
    }),
    (error) => error instanceof HarvesterFinancialConfigurationError &&
      error.code === FINANCIAL_CONFIGURATION_ERROR_CODES.INVALID_FEE_RATE &&
      error.context.field === "fees.makerRate" &&
      error.cause instanceof Error,
  )
  assert.throws(
    () => normalizeFinancialConfiguration({
      investmentLimit: "100",
      orderQuantity: "1",
      fees: {
        makerRate: "0.001",
        takerRate: "0.001",
      },
      investment: "100",
    }),
    (error) => error instanceof HarvesterFinancialConfigurationError &&
      error.code === FINANCIAL_CONFIGURATION_ERROR_CODES.LEGACY_FIELD &&
      error.context.field === "investment",
  )
})

test("rejects missing fee objects and unsupported fee fields with typed configuration errors", () => {
  assert.throws(
    () => normalizeFinancialConfiguration({
      investmentLimit: "100",
      orderQuantity: "1",
    }),
    (error) => error instanceof HarvesterFinancialConfigurationError &&
      error.code === FINANCIAL_CONFIGURATION_ERROR_CODES.FEES_REQUIRED &&
      error.context.field === "fees",
    "The common financial contract requires both maker and taker estimates.",
  )
  assert.throws(
    () => normalizeFinancialConfiguration({
      investmentLimit: "100",
      orderQuantity: "1",
      fees: {
        makerRate: "0.001",
        takerRate: "0.001",
        feeRate: "0.001",
      },
    }),
    (error) => error instanceof HarvesterFinancialConfigurationError &&
      error.code === FINANCIAL_CONFIGURATION_ERROR_CODES.UNSUPPORTED_FEE_FIELD &&
      error.context.field === "fees.feeRate",
    "The common fee object must not silently accept a legacy scalar fee field.",
  )
})

test("rejects non-object financial configuration with its shared typed error", () => {
  assert.throws(
    () => normalizeFinancialConfiguration(null),
    (error) => error instanceof HarvesterFinancialConfigurationError &&
      error.code === FINANCIAL_CONFIGURATION_ERROR_CODES.INVALID_CONFIGURATION,
    "Non-object configuration must be rejected at the shared contract boundary.",
  )
})
