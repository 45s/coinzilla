import assert from "node:assert/strict"
import test from "node:test"

import {
  getBuyEvidenceSignatureFromState,
  getMarketOrderOwnershipEvidence,
  getOrderOwnership,
} from "./shutdown-safety-order-evidence.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"

function createState({ orders, ownershipByClientOrderId }) {
  const getOwnership = ({ clientOrderId }) => ownershipByClientOrderId.get(clientOrderId)
  return {
    registry: {
      orders,
      getActiveOrders: () => orders.filter((order) => ["OPEN", "PARTIALLY_FILLED"].includes(order.status)),
      getOwnership,
    },
  }
}

test("separates Conservative-owned, other-strategy and unverified market orders", () => {
  const owned = {
    clientOrderId: "owned",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "BTCUSDT" },
  }
  const other = {
    clientOrderId: "other",
    side: "SELL",
    status: "OPEN",
    market: { symbol: "BTCUSDT" },
  }
  const unknown = {
    clientOrderId: "unknown",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "BTCUSDT" },
  }
  const state = createState({
    orders: [owned, other, unknown],
    ownershipByClientOrderId: new Map([
      ["owned", { strategyId: StrategyId.COIN_GRABBER }],
      ["other", { strategyId: StrategyId.LEGACY_POSITION_REDUCER }],
    ]),
  })

  const evidence = getMarketOrderOwnershipEvidence({
    state,
    symbol: "BTCUSDT",
  })
  assert.deepEqual(evidence.conservativeOwnedOrders, [owned], "Conservative evidence must contain only orders attributed to Conservative.")
  assert.deepEqual(evidence.otherStrategyOrderFacts.map(({ order }) => order), [other], "Other strategy orders must remain separately attributable.")
  assert.deepEqual(evidence.ownershipUnverifiedOrders, [unknown], "Orders without ownership evidence must remain explicitly unverified.")
  assert.deepEqual(evidence.activeConservativeOwnedOrders, [owned], "Active Conservative orders must preserve their original order identity.")
  assert.deepEqual(evidence.ownershipUnverifiedActiveOrders, [unknown], "Active orders without ownership evidence must remain visible for shutdown safety.")
})

test("returns undefined when order ownership lookup fails", () => {
  const ownership = getOrderOwnership({
    state: { registry: { getOwnership: () => { throw new Error("lookup failed") } } },
    order: { clientOrderId: "owned" },
  })
  assert.equal(ownership, undefined, "A failed ownership lookup must not invent strategy attribution.")
})

test("creates a stable buy evidence signature independent of registry order", () => {
  const first = {
    clientOrderId: "buy-1",
    side: "BUY",
    market: { symbol: "BTCUSDT" },
    executedQuantity: { amount: "1" },
  }
  const second = {
    clientOrderId: "buy-2",
    side: "BUY",
    market: { symbol: "BTCUSDT" },
    executedQuantity: { amount: "2" },
  }
  const ownership = new Map([
    ["buy-1", { strategyId: StrategyId.COIN_GRABBER }],
    ["buy-2", { strategyId: StrategyId.COIN_GRABBER }],
  ])
  const a = getBuyEvidenceSignatureFromState({
    state: createState({
      orders: [first, second],
      ownershipByClientOrderId: ownership,
    }),
    symbol: "BTCUSDT",
  })
  const b = getBuyEvidenceSignatureFromState({
    state: createState({
      orders: [second, first],
      ownershipByClientOrderId: ownership,
    }),
    symbol: "BTCUSDT",
  })
  assert.equal(a, b, "Equivalent BUY evidence must produce the same signature regardless of registry insertion order.")
})
