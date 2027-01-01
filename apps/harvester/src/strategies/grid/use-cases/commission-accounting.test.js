import assert from "node:assert/strict"
import test from "node:test"
import { resolveGridFillCommissionAccounting } from "./commission-accounting.js"
import { GRID_CALCULATION_ERROR_CODES } from "../domain/calculation-error.js"

function createFill({ commissions = [], quoteQuantity = "123.45" } = {}) {
  return {
    market: {
      baseAsset: { id: "HYPE" },
      quoteAsset: { id: "USDT" },
    },
    quoteQuantity: { amount: quoteQuantity },
    commissions,
  }
}

test("aggregates exact base- and quote-asset commissions from canonical fills", () => {
  const accounting = resolveGridFillCommissionAccounting(createFill({
    commissions: [
      {
        amount: {
          asset: { id: "HYPE" },
          amount: "0.01",
        },
      },
      {
        amount: {
          asset: { id: "USDT" },
          amount: "0.02",
        },
      },
      {
        amount: {
          asset: { id: "HYPE" },
          amount: "0.005",
        },
      },
    ],
  }))

  assert.deepEqual(accounting, {
    baseCommission: "0.015",
    quoteCommission: "0.02",
    quoteQuantity: "123.45",
  })
})

test("returns exact zero commissions when the canonical fill has none", () => {
  assert.deepEqual(resolveGridFillCommissionAccounting(createFill()), {
    baseCommission: "0",
    quoteCommission: "0",
    quoteQuantity: "123.45",
  })
})

test("rejects unsupported, negative, malformed commissions and invalid quote notional", () => {
  const invalidFills = [
    createFill({
      commissions: [{
        amount: {
          asset: { id: "BNB" },
          amount: "0.01",
        },
      }],
    }),
    createFill({
      commissions: [{
        amount: {
          asset: { id: "HYPE" },
          amount: "-0.01",
        },
      }],
    }),
    createFill({
      commissions: [{
        amount: {
          asset: { id: "USDT" },
          amount: "not-a-decimal",
        },
      }],
    }),
    createFill({ quoteQuantity: "0" }),
  ]

  for (const fill of invalidFills) {
    assert.throws(
      () => resolveGridFillCommissionAccounting(fill),
      (error) => error.code === GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION ||
        error.code === GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_QUANTITY,
    )
  }
})
