import assert from "node:assert/strict"
import test from "node:test"
import { getAggressiveGridTerminalOrders } from "./create-grid-terminal-order-state.js"

test("keeps Aggressive terminal-order replay state isolated by account", () => {
  const firstState = {}
  const secondState = {}
  const firstOrders = getAggressiveGridTerminalOrders({ state: firstState })

  assert.equal(getAggressiveGridTerminalOrders({ state: firstState }), firstOrders)
  assert.notEqual(getAggressiveGridTerminalOrders({ state: secondState }), firstOrders)
})

test("uses an explicitly supplied terminal-order registry", () => {
  const orders = new Map()
  const state = { aggressiveGridTerminalOrders: orders }

  assert.equal(getAggressiveGridTerminalOrders({ state }), orders)
})
