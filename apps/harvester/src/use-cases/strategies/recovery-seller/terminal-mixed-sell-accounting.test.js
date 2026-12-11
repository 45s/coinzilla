import assert from "node:assert/strict"
import test from "node:test"

import {
  isZeroFillRejectedTerminalMixedSell,
  isZeroFillUnfilledTerminalMixedSell,
} from "./terminal-mixed-sell-accounting.js"

test("classifies only authoritative zero-fill rejected terminal SELL evidence as rejected-unfilled", () => {
  const rejected = {
    terminalOrder: {
      status: "REJECTED",
      executedQuantity: {
        amount: "0",
      },
    },
    canonicalFills: [],
    canonicalFillAllocations: [],
  }

  assert.equal(
    isZeroFillRejectedTerminalMixedSell(rejected),
    true,
    "a rejected terminal SELL with zero execution and no canonical fills is the explicit rejected-unfilled case",
  )
  assert.equal(
    isZeroFillRejectedTerminalMixedSell({
      ...rejected,
      canonicalFills: [{ id: "fill-1" }],
    }),
    false,
    "any canonical fill prevents rejected-unfilled classification",
  )
})

test("authorizes zero-fill replacement only for explicitly authorized canceled or expired SELLs", () => {
  const input = {
    canonicalFills: [],
    canonicalFillAllocations: [],
    replacementAuthorized: true,
  }

  assert.equal(
    isZeroFillUnfilledTerminalMixedSell({
      ...input,
      terminalOrder: {
        status: "CANCELED",
        executedQuantity: {
          amount: "0",
        },
      },
    }),
    true,
    "an explicitly authorized zero-fill cancellation may release the cycle for replacement",
  )
  assert.equal(
    isZeroFillUnfilledTerminalMixedSell({
      ...input,
      terminalOrder: {
        status: "CANCELED",
        executedQuantity: {
          amount: "0",
        },
      },
      replacementAuthorized: false,
    }),
    false,
    "a canceled SELL without replacement authorization must not be treated as replaceable",
  )
})
