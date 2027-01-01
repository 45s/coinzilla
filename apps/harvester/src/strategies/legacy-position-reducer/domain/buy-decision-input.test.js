import assert from "node:assert/strict"
import test from "node:test"

import { validateBuyDecisionInput } from "./buy-decision-input.js"
import { createLegacyPositionReducerCycleState } from "./cycle-state.js"

const marketPrice = {
  symbol: "ZROUSDT",
  price: "2",
}

const pairConfig = {
  orderQuantity: "5",
  priceStepPercent: "0.05",
  investmentLimit: "100",
  fees: {
    makerRate: "0",
    takerRate: "0.001",
  },
}

const constraints = [
  "PRICE_INCREMENT",
  "QUANTITY_INCREMENT",
  "MIN_QUANTITY",
  "MIN_NOTIONAL",
  "MIN_PRICE",
  "MAX_PRICE",
  "MAX_QUANTITY",
  "MAX_NOTIONAL",
].map((type) => ({
  type,
  status: "SUPPORTED",
  value: { amount: "0.01" },
}))

const marketMetadata = {
  market: {
    id: "binance:ZROUSDT",
    symbol: "ZROUSDT",
  },
  orderType: "LIMIT_MAKER",
  tradingRules: { constraints },
}

function validate(overrides = {}) {
  return validateBuyDecisionInput({
    marketPrice,
    pairConfig,
    marketMetadata,
    cycleState: createLegacyPositionReducerCycleState({
      cycleId: "rs-cycle-1",
      positionId: "rs-position-1",
    }),
    activeOrders: [],
    strategyStopped: false,
    marketPaused: false,
    reconciliationComplete: true,
    cumulativeNetSellProceeds: "0",
    pendingBuyCommitment: "0",
    ...overrides,
  })
}

test("allows absent or unsupported optional exchange constraints", () => {
  const optional = new Set(["MIN_PRICE", "MAX_PRICE", "MAX_QUANTITY", "MAX_NOTIONAL"])
  const result = validate({
    marketMetadata: {
      ...marketMetadata,
      tradingRules: {
        constraints: constraints.filter((rule) => !optional.has(rule.type)),
      },
    },
  })
  assert.equal(result.minPrice, undefined)
  assert.equal(result.maxPrice, undefined)
  assert.equal(result.maxQuantity, undefined)
  assert.equal(result.maxNotional, undefined)
})

test("rejects ambiguous, unavailable and malformed required exchange rules", () => {
  const duplicateConstraints = [...constraints, constraints[0]]
  const unavailableConstraints = constraints.map((rule) => {
    if (rule.type !== "MIN_NOTIONAL") {
      return rule
    }
    return {
      ...rule,
      status: "UNSUPPORTED",
    }
  })
  const malformedConstraints = constraints.map((rule) => {
    if (rule.type !== "MIN_NOTIONAL") {
      return rule
    }
    return {
      ...rule,
      value: {},
    }
  })

  assert.throws(
    () => validate({
      marketMetadata: {
        ...marketMetadata,
        tradingRules: {
          constraints: duplicateConstraints,
        },
      },
    }),
    /ambiguous/,
  )
  assert.throws(
    () => validate({
      marketMetadata: {
        ...marketMetadata,
        tradingRules: {
          constraints: unavailableConstraints,
        },
      },
    }),
    /Required exchange trading rule is unavailable/,
  )
  assert.throws(
    () => validate({
      marketMetadata: {
        ...marketMetadata,
        tradingRules: {
          constraints: malformedConstraints,
        },
      },
    }),
    /has no amount/,
  )
})

test("rejects malformed position, market, pair and canonical market snapshots", () => {
  assert.throws(
    () => validate({
      cycleState: {
        ...createLegacyPositionReducerCycleState({
          cycleId: "rs-cycle-1",
          positionId: "rs-position-1",
        }),
        positionId: "",
      },
    }),
    /stable positionId/,
  )
  assert.throws(
    () => validate({
      marketPrice: {
        ...marketPrice,
        symbol: "",
      },
    }),
    /market symbol/,
  )
  assert.throws(
    () => validate({
      marketPrice: {
        ...marketPrice,
        price: "0",
      },
    }),
    /greater than zero/,
  )
  assert.throws(
    () => validate({
      pairConfig: {
        ...pairConfig,
        priceStepPercent: "100",
      },
    }),
    /less than 100/,
  )
  assert.throws(
    () => validate({
      marketMetadata: {
        ...marketMetadata,
        market: { symbol: "BTCUSDT" },
      },
    }),
    /matching canonical market metadata/,
  )
})

test("requires explicit readiness flags and an array of active orders", () => {
  assert.throws(
    () => validate({ strategyStopped: undefined }),
    /explicit strategy, market and reconciliation readiness flags/,
  )
  assert.throws(
    () => validate({ activeOrders: null }),
    /activeOrders must be an array/,
  )
})

test("rejects inconsistent recovery ownership, negative amounts and unsupported proceeds", () => {
  assert.throws(
    () => validate({
      recoveryPosition: {
        positionId: "other-position",
        quantity: "1",
        spent: "1",
      },
    }),
    /identity does not match/,
  )
  assert.throws(
    () => validate({ cumulativeNetSellProceeds: "-1" }),
    /must be non-negative/,
  )
  assert.throws(
    () => validate({ pendingBuyCommitment: "-1" }),
    /must be non-negative/,
  )
  assert.throws(
    () => validate({ cumulativeNetSellProceeds: "1" }),
    /SELL proceeds without a recovery Position/,
  )
  assert.throws(
    () => validate({
      recoveryPosition: {
        positionId: "rs-position-1",
        quantity: "1",
        spent: "1",
      },
      cumulativeNetSellProceeds: "1",
    }),
    /accumulating cycle cannot already contain SELL proceeds/,
  )
})
