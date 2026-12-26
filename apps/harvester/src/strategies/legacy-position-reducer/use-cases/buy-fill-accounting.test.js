import assert from "node:assert/strict"
import test from "node:test"

import { applyLegacyPositionReducerBuyFillTransition } from "./buy-fill-accounting.js"

test("rejects non-canonical BUY fills before mutating shared accounting state", async () => {
  const portfolio = Object.freeze({
    identity: "unchanged-portfolio",
  })
  const orderRegistry = Object.freeze({
    identity: "unchanged-order-registry",
  })
  const state = {
    portfolio,
    orderRegistry,
  }

  await assert.rejects(
    () => applyLegacyPositionReducerBuyFillTransition({
      state,
      fill: {},
    }),
    {
      name: "TypeError",
      message: "Legacy Position Reducer BUY accounting requires a canonical BUY Fill",
    },
    "invalid BUY input must be rejected before any shared accounting projection is changed",
  )

  assert.strictEqual(
    state.portfolio,
    portfolio,
    "invalid BUY input must preserve the shared Portfolio reference",
  )
  assert.strictEqual(
    state.orderRegistry,
    orderRegistry,
    "invalid BUY input must preserve the shared OrderRegistry reference",
  )
})
