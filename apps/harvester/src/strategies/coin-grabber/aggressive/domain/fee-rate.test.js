import assert from "node:assert/strict"
import test from "node:test"
import {
  HarvesterFinancialConfigurationError,
  FINANCIAL_CONFIGURATION_ERROR_CODES,
} from "../../../../shared/domain/financial-configuration-error.js"
import { AGGRESSIVE_ORDER_TYPES, resolveAggressiveFeeRate } from "./fee-rate.js"

test("resolves the higher maker/taker estimate for ordinary Aggressive LIMIT orders", () => {
  assert.equal(resolveAggressiveFeeRate({
    fees: {
      makerRate: "0.0001",
      takerRate: "0.002",
    },
  }), "0.002", "Aggressive LIMIT orders must reserve the higher configured fee rate.")
  assert.equal(resolveAggressiveFeeRate({
    fees: {
      makerRate: "0.003",
      takerRate: "0.001",
    },
  }), "0.003", "The higher rate must be selected regardless of whether maker or taker is higher.")
})

test("accepts zero maker rate without changing fractional rate units", () => {
  assert.equal(resolveAggressiveFeeRate({
    fees: {
      makerRate: "0",
      takerRate: "0.00075",
    },
  }), "0.00075", "A zero maker estimate is valid and 0.00075 remains a 0.075% fractional rate.")
})

test("rejects missing or malformed Aggressive fee configuration with the shared typed error", () => {
  assert.throws(
    () => resolveAggressiveFeeRate({}),
    (error) => error instanceof HarvesterFinancialConfigurationError &&
      error.code === FINANCIAL_CONFIGURATION_ERROR_CODES.FEES_REQUIRED,
    "Missing fee estimates must fail closed with the shared configuration error.",
  )
  assert.throws(
    () => resolveAggressiveFeeRate({
      fees: {
        makerRate: "0.001",
        takerRate: "1",
      },
    }),
    (error) => error instanceof HarvesterFinancialConfigurationError &&
      error.code === FINANCIAL_CONFIGURATION_ERROR_CODES.INVALID_FEE_RATE &&
      error.context.field === "fees.takerRate",
    "Rates outside the fractional [0, 1) interval must be rejected.",
  )
})

test("uses only the maker estimate for an explicitly maker-only Aggressive order", () => {
  assert.equal(resolveAggressiveFeeRate({
    fees: {
      makerRate: "0.0001",
      takerRate: "0.002",
    },
    orderType: AGGRESSIVE_ORDER_TYPES.LIMIT_MAKER,
  }), "0.0001", "A maker-only order cannot execute as taker and must reserve only its maker fee.")
})
