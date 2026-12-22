import assert from "node:assert/strict"
import test from "node:test"
import { addAmount, requireAmount } from "./recovered-audit-decimals.js"

test("recovery audit decimal primitives preserve exact addition", () => {
  const amounts = new Map([["USDT", "0.1"]])
  addAmount({
    amounts,
    asset: "USDT",
    amount: "0.02",
  })
  addAmount({
    amounts,
    asset: "BTC",
    amount: "0.00000001",
  })
  assert.equal(amounts.get("USDT"), "0.12")
  assert.equal(amounts.get("BTC"), "0.00000001")
})

test("recovery audit decimal primitives reject numeric evidence", () => {
  assert.throws(
    () => requireAmount({
      value: 1,
      field: "balance",
    }),
    /balance must be an exact decimal string/,
  )
})
