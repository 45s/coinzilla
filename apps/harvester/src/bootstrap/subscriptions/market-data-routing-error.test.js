import assert from "node:assert/strict"
import test from "node:test"
import { SystemCustomError } from "@coinzilla/utils"
import {
  MarketDataRoutingError,
  MARKET_DATA_ROUTING_ERROR_CODES,
} from "./market-data-routing-error.js"

test("preserves typed market-data routing identity and context", () => {
  const cause = new Error("provider metadata unavailable")
  const error = new MarketDataRoutingError({
    code: MARKET_DATA_ROUTING_ERROR_CODES.SOURCE_IDENTITY_MISMATCH,
    message: "Configured market-data source identity does not match the resolved broker",
    symbol: "BTCUSDT",
    context: {
      accountId: "account-1",
      environment: "testnet",
    },
    cause,
  })
  assert.ok(error instanceof SystemCustomError,
    "Market-data routing failures must use the shared system error contract.")
  assert.equal(error.name, "MarketDataRoutingError",
    "The error must identify its owning application component.")
  assert.equal(error.code, MARKET_DATA_ROUTING_ERROR_CODES.SOURCE_IDENTITY_MISMATCH,
    "The error must expose a stable routing failure code.")
  assert.deepEqual(error.context, {
    symbol: "BTCUSDT",
    accountId: "account-1",
    environment: "testnet",
  }, "The error must preserve safe market route context.")
  assert.equal(error.cause, cause,
    "The routing error must preserve its original cause.")
})
