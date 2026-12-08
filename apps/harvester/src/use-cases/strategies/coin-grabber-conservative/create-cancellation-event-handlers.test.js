import assert from "node:assert/strict"
import nodeTest from "node:test"
import { StrategyId } from "../../../domain/strategies/strategy-ids.js"
import {
  createCancellationFailureHandlers,
  getConservativeStrategyActiveOrders,
} from "./create-cancellation-event-handlers.js"

nodeTest("filters active orders to the selected market and Conservative ownership", () => {
  const conservativeOrder = {
    clientOrderId: "cg-owned",
    market: {
      id: "binance:ADAUSDT",
      symbol: "ADAUSDT",
    },
  }
  const recoverySellerOrder = {
    clientOrderId: "rs-owned",
    market: {
      id: "binance:ADAUSDT",
      symbol: "ADAUSDT",
    },
  }
  const registry = {
    getActiveOrders: () => [conservativeOrder, recoverySellerOrder],
    getOwnership: ({ clientOrderId }) => ({
      strategyId: clientOrderId === "cg-owned" ? StrategyId.COIN_GRABBER : StrategyId.RECOVERY_SELLER,
    }),
  }
  const orders = getConservativeStrategyActiveOrders({
    state: { registry },
    marketId: "binance:ADAUSDT",
    symbol: "ADAUSDT",
  })
  assert.deepEqual(orders, [conservativeOrder], "The query must exclude another strategy's order.")
})

nodeTest("marks an unconfirmed cancellation UNKNOWN and pauses the affected market", async () => {
  const order = {
    clientOrderId: "cg-buy",
  }
  const updatedRegistry = {
    version: 2,
  }
  const calls = {
    published: [],
    pauses: [],
  }
  const state = {
    registry: {
      markCancellationUnknown: ({ clientOrderId }) => {
        assert.equal(clientOrderId, order.clientOrderId, "The exact order must be marked UNKNOWN.")
        return {
          ok: true,
          data: {
            registry: updatedRegistry,
            order,
          },
        }
      },
    },
  }
  const handlers = createCancellationFailureHandlers({
    state,
    pause: async (input) => calls.pauses.push(input),
    publishOrderCancelFailed: (input) => calls.published.push(input),
  })
  const result = await handlers.markCancellationFailure({
    symbol: "ADAUSDT",
    order,
    reason: "BROKER_CANCEL_UNCONFIRMED",
    error: new Error("Transport outcome unknown"),
  })
  assert.equal(result.ok, false, "Unknown cancellation must not be reported as success.")
  assert.equal(state.registry, updatedRegistry, "The canonical registry must retain the UNKNOWN transition.")
  assert.equal(calls.published[0].outcome, "UNCONFIRMED", "The failure event must expose the unconfirmed outcome.")
  assert.equal(calls.pauses[0].symbol, "ADAUSDT", "Only the affected market must be paused.")
})

nodeTest("preserves canonical state when the broker proves cancellation was NOT_SENT", async () => {
  const order = {
    clientOrderId: "cg-buy",
  }
  const originalRegistry = {
    markCancellationUnknown: () => {
      throw new Error("NOT_SENT must not mutate the canonical order registry.")
    },
  }
  const calls = {
    published: [],
    pauses: [],
  }
  const handlers = createCancellationFailureHandlers({
    state: {
      registry: originalRegistry,
    },
    pause: async (input) => calls.pauses.push(input),
    publishOrderCancelFailed: (input) => calls.published.push(input),
  })
  const result = await handlers.markCancellationFailure({
    symbol: "ADAUSDT",
    order,
    reason: "BROKER_CANCEL_UNCONFIRMED",
    cancellationResultOk: false,
    cancellationOutcome: "NOT_SENT",
    error: new Error("Local guard prevented RPC"),
  })
  assert.equal(result.ok, false, "NOT_SENT is still an unsuccessful cancellation.")
  assert.equal(calls.published[0].outcome, "NOT_SENT", "The lifecycle event must preserve the exact outcome.")
  assert.equal(calls.pauses[0].reason, "BROKER_CANCEL_NOT_SENT", "The pause reason must reflect the proven no-RPC outcome.")
})
