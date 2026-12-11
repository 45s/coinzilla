import assert from "node:assert/strict"
import test from "node:test"
import {
  assertCanonicalLegacyPositionReducerBuyFillQuantities,
  calculateLegacyPositionReducerBuyExecutionVwap,
  isLegacyPositionReducerBuyExecutionIdentityCompatible,
} from "./legacy-position-reducer-buy-execution-calculations.js"

const baseAsset = { id: "asset:BTC" }
const quoteAsset = { id: "asset:USDT" }

function createFill() {
  return {
    market: {
      baseAsset,
      quoteAsset,
    },
    quantity: {
      amount: "3",
      asset: baseAsset,
    },
    quoteQuantity: {
      amount: "10",
      asset: quoteAsset,
    },
  }
}

test("accepts canonical BUY base and quote quantities", () => {
  assert.deepEqual(assertCanonicalLegacyPositionReducerBuyFillQuantities({
    fill: createFill(),
  }), {
    quantity: "3",
    quoteQuantity: "10",
  })
})

test("rejects BUY fills whose quantity assets do not match the canonical market", () => {
  const fill = createFill()
  fill.quoteQuantity.asset = { id: "asset:OTHER" }

  assert.throws(
    () => assertCanonicalLegacyPositionReducerBuyFillQuantities({ fill }),
    /requires canonical base and quote quantities/,
  )
})

test("accepts a new or matching cycle execution identity and rejects cross-market reuse", () => {
  const identity = {
    marketId: "market:BTCUSDT",
    positionId: "lpr:market:BTCUSDT",
    baseAssetId: baseAsset.id,
    quoteAssetId: quoteAsset.id,
  }

  assert.equal(isLegacyPositionReducerBuyExecutionIdentityCompatible({
    existing: undefined,
    identity,
  }), true)
  assert.equal(isLegacyPositionReducerBuyExecutionIdentityCompatible({
    existing: identity,
    identity,
  }), true)
  assert.equal(isLegacyPositionReducerBuyExecutionIdentityCompatible({
    existing: {
      ...identity,
      marketId: "market:ETHUSDT",
    },
    identity,
  }), false)
})

test("calculates exact BUY execution VWAP with the existing 18-place truncation rule", () => {
  assert.equal(calculateLegacyPositionReducerBuyExecutionVwap({
    execution: undefined,
  }), undefined)
  assert.equal(calculateLegacyPositionReducerBuyExecutionVwap({
    execution: {
      quantity: "3",
      quoteQuantity: "10",
    },
  }), "3.333333333333333333")
})
