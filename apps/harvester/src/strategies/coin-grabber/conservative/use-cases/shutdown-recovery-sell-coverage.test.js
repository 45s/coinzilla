import assert from "node:assert/strict"
import { SystemCustomError } from "@coinzilla/utils"
import nodeTest from "node:test"

import {
  getConservativeRecoverySellCancellationScope,
  getShutdownRecoveryMetadata,
  isConservativeOwnedSell,
  isShutdownRecoveryInputUnavailable,
  shutdownRecoveryError,
} from "./shutdown-recovery-sell-coverage.js"

const test = (...args) => {
  const [name, ...testArgs] = args
  return nodeTest(`[shutdown-recovery-sell-coverage.test.js] ${name}`, ...testArgs)
}

test("classifies unavailable recovery inputs without misclassifying exchange-filter rejection", () => {
  for (const reason of [
    "MARKET_PRICE_UNAVAILABLE",
    "STALE_MARKET_PRICE",
    "MARKET_METADATA_UNAVAILABLE",
    "KEEP_QUANTITY_UNAVAILABLE",
    "RECOVERY_SELL_PLAN_UNAVAILABLE",
    "MARKET_METADATA_LOOKUP_FAILED",
    "RECOVERY_SELL_OWNERSHIP_UNVERIFIED",
  ]) {
    assert.equal(isShutdownRecoveryInputUnavailable({ assessment: { reason } }), true, `The ${reason} state must block recovery evaluation`)
  }
  assert.equal(isShutdownRecoveryInputUnavailable({
    assessment: { reason: "SELL_EXCHANGE_FILTER_REJECTED" },
  }), false, "A strategy exchange-filter decision is distinct from unavailable recovery inputs")
})

test("recognizes only a canonical Conservative Recovery SELL as owned", () => {
  const order = {
    side: "SELL",
    clientOrderId: "cg-recovery-sell",
  }
  const state = {
    registry: {
      getOwnership: () => ({
        strategyId: "CG_coinGrabber",
        purpose: "RECOVERY_SELL",
      }),
    },
  }
  assert.equal(isConservativeOwnedSell({
    state,
    order,
  }), true, "Only a canonical Conservative Recovery SELL may be classified as owned")
  assert.equal(isConservativeOwnedSell({
    state,
    order: {
      ...order,
      side: "BUY",
    },
  }), false, "A BUY order must never qualify as Conservative Recovery SELL coverage")
  state.registry.getOwnership = () => ({
    strategyId: "legacy-position-reducer",
    purpose: "RECOVERY_SELL",
  })
  assert.throws(
    () => isConservativeOwnedSell({ state, order }),
    (error) => error.code === "RECOVERY_SELL_OWNERSHIP_LOOKUP_FAILED",
    "A failed ownership lookup must not be silently classified as an unowned order",
  )
})

test("creates a stable shutdown recovery error identity", () => {
  const error = shutdownRecoveryError({
    code: "SHUTDOWN_RECOVERY_COVERAGE_UNAVAILABLE",
    message: "Recovery coverage could not be proven.",
  })
  assert.equal(error.name, "ShutdownRecoveryError", "The failure must identify the owning shutdown recovery feature")
  assert.equal(error.name, "ShutdownRecoveryError", "The error name must identify the Conservative shutdown recovery owner")
  assert.equal(error.code, "SHUTDOWN_RECOVERY_COVERAGE_UNAVAILABLE", "The shutdown recovery error must retain its stable code")
  assert.equal(error.message, "Recovery coverage could not be proven.", "The shutdown recovery error must retain its actionable message")
})

test("fails closed when metadata or order-ownership lookups throw", () => {
  assert.throws(
    () => getShutdownRecoveryMetadata({
      dependencies: {
        getCurrentMarketMetadata: () => {
          throw new Error("metadata unavailable")
        },
      },
      symbol: "ADAUSDT",
    }),
    (error) => error.code === "SHUTDOWN_RECOVERY_MARKET_METADATA_LOOKUP_FAILED" &&
      error.context.symbol === "ADAUSDT",
    "A failed metadata lookup must retain its typed operation and market identity instead of becoming an empty result",
  )
  const state = {
    registry: {
      getOwnership: () => {
        throw new Error("ownership unavailable")
      },
    },
  }
  const order = {
    side: "SELL",
    clientOrderId: "unverified-sell",
  }
  assert.equal(isConservativeOwnedSell({
    state,
    order,
  }), false)
  const scope = getConservativeRecoverySellCancellationScope({
    state,
    activeSells: [order],
    symbol: "ADAUSDT",
  })
  assert.equal(scope.ok, false, "Cancellation must fail closed when ownership cannot be verified")
  assert.equal(scope.error.code, "RECOVERY_SELL_OWNERSHIP_LOOKUP_FAILED", "The original ownership lookup failure must be distinguished from a genuine ownership mismatch")
})


test("uses an owner-specific typed error and preserves safe context and cause", () => {
  const cause = new Error("registry lookup failed")
  const error = shutdownRecoveryError({
    code: "RECOVERY_SELL_OWNERSHIP_LOOKUP_FAILED",
    message: "Conservative Recovery SELL ownership could not be verified for LINKUSDT",
    context: { symbol: "LINKUSDT", operation: "resolve-recovery-sell-ownership" },
    cause,
  })
  assert.ok(error instanceof SystemCustomError, "Shutdown recovery failures must use the repository's typed application error base")
  assert.equal(error.code, "RECOVERY_SELL_OWNERSHIP_LOOKUP_FAILED", "The error must preserve its stable machine-readable identity")
  assert.deepEqual(error.context, { symbol: "LINKUSDT", operation: "resolve-recovery-sell-ownership" }, "The error must retain safe market and operation context")
  assert.equal(error.cause, cause, "The original ownership lookup failure must remain available as the cause")
})

test("does not treat a failed ownership lookup as proof that a SELL is unowned", () => {
  const cause = new Error("ownership registry unavailable")
  const state = {
    registry: {
      getOwnership: () => { throw cause },
    },
  }
  assert.throws(
    () => isConservativeOwnedSell({
      state,
      order: { side: "SELL", clientOrderId: "possibly-owned-sell" },
    }),
    (error) => error.code === "RECOVERY_SELL_OWNERSHIP_LOOKUP_FAILED" && error.cause === cause,
    "An ownership lookup failure must remain an explicit unknown state, never be converted into an unowned SELL",
  )
})
