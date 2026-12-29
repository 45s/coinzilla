import assert from "node:assert/strict"
import nodeTest from "node:test"
import { SystemCustomError } from "@coinzilla/utils"

import {
  ShutdownRecoveryError,
  getConservativeRecoverySellCancellationScope,
  getShutdownRecoveryInventory,
  getShutdownRecoveryMetadata,
  isConservativeOwnedSell,
  shutdownRecoveryError,
} from "./shutdown-recovery-sell-inventory.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"

const test = (...args) => {
  const [name, ...testArgs] = args
  return nodeTest(`[shutdown-recovery-sell-inventory.test.js] ${name}`, ...testArgs)
}

test("recognizes only a canonical Conservative Recovery SELL as owned", () => {
  const order = {
    side: "SELL",
    clientOrderId: "cg-recovery-sell",
  }
  const state = {
    registry: {
      getOwnership: () => ({
        strategyId: StrategyId.COIN_GRABBER,
        purpose: "RECOVERY_SELL",
      }),
    },
  }
  assert.equal(isConservativeOwnedSell({
    state,
    order,
  }), true, "A canonical Conservative Recovery SELL must be recognized as owned")
  assert.equal(isConservativeOwnedSell({
    state,
    order: {
      ...order,
      side: "BUY",
    },
  }), false, "A BUY must never qualify as Recovery SELL coverage")
  state.registry.getOwnership = () => ({
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    purpose: "RECOVERY_SELL",
  })
  assert.equal(isConservativeOwnedSell({
    state,
    order,
  }), false, "An LPR-owned SELL must never be attributed to Conservative")
})

test("creates an owner-specific typed shutdown recovery error with safe context and cause", () => {
  const cause = new Error("registry lookup failed")
  const error = shutdownRecoveryError({
    code: "RECOVERY_SELL_OWNERSHIP_LOOKUP_FAILED",
    message: "Conservative Recovery SELL ownership could not be verified for LINKUSDT",
    context: {
      symbol: "LINKUSDT",
      operation: "resolve-recovery-sell-ownership",
    },
    cause,
  })
  assert.ok(error instanceof SystemCustomError, "Shutdown recovery failures must use the repository's typed application error base")
  assert.ok(error instanceof ShutdownRecoveryError, "Shutdown recovery failures must expose the feature-owned error type")
  assert.equal(error.name, "ShutdownRecoveryError", "The error name must identify the owning shutdown recovery feature")
  assert.equal(error.code, "RECOVERY_SELL_OWNERSHIP_LOOKUP_FAILED", "The error must preserve its stable machine-readable identity")
  assert.deepEqual(error.context, {
    symbol: "LINKUSDT",
    operation: "resolve-recovery-sell-ownership",
  }, "The error must retain safe market and operation context")
  assert.equal(error.cause, cause, "The original ownership lookup failure must remain available as the cause")
})

test("preserves metadata lookup failures as typed errors", () => {
  const cause = new Error("metadata unavailable")
  assert.throws(
    () => getShutdownRecoveryMetadata({
      dependencies: { getCurrentMarketMetadata: () => { throw cause } },
      symbol: "ADAUSDT",
    }),
    (error) => error.code === "SHUTDOWN_RECOVERY_MARKET_METADATA_LOOKUP_FAILED" &&
      error.context.symbol === "ADAUSDT" &&
      error.cause === cause,
    "A failed market metadata read must retain its typed code, affected symbol, and original cause",
  )
})

test("does not treat a failed ownership lookup as proof that a SELL is unowned", () => {
  const cause = new Error("ownership registry unavailable")
  const state = { registry: { getOwnership: () => { throw cause } } }
  const order = {
    side: "SELL",
    clientOrderId: "possibly-owned-sell",
    market: { symbol: "LINKUSDT" },
  }
  assert.throws(
    () => isConservativeOwnedSell({
      state,
      order,
    }),
    (error) => error.code === "RECOVERY_SELL_OWNERSHIP_LOOKUP_FAILED" && error.cause === cause,
    "An ownership lookup failure must remain an explicit unknown state, never be converted into an unowned SELL",
  )
})

test("fails closed when ownership evidence is unavailable during cancellation-scope resolution", () => {
  const cause = new Error("ownership store unavailable")
  const scope = getConservativeRecoverySellCancellationScope({
    state: { registry: { getOwnership: () => { throw cause } } },
    activeSells: [{
      side: "SELL",
      clientOrderId: "possibly-owned-sell",
    }],
    symbol: "LINKUSDT",
  })
  assert.equal(scope.ok, false, "Cancellation scope must fail closed when ownership cannot be read")
  assert.equal(scope.error.code, "RECOVERY_SELL_OWNERSHIP_LOOKUP_FAILED", "The lookup failure must not be mislabeled as a confirmed ownership mismatch")
  assert.equal(scope.error.cause, cause, "The cancellation-scope error must retain the original ownership lookup cause")
})

test("rejects cancellation when active Recovery SELLs do not share one canonical Position", () => {
  const scope = getConservativeRecoverySellCancellationScope({
    state: {
      registry: {
        getOwnership: ({ clientOrderId }) => ({
          strategyId: StrategyId.COIN_GRABBER,
          purpose: "RECOVERY_SELL",
          positionId: clientOrderId === "first" ? "position-1" : "position-2",
        }),
      },
    },
    activeSells: [
      {
        side: "SELL",
        clientOrderId: "first",
      },
      {
        side: "SELL",
        clientOrderId: "second",
      },
    ],
    symbol: "LINKUSDT",
  })
  assert.equal(scope.ok, false, "Stale Recovery SELL cancellation must require one canonical Position ownership scope")
  assert.equal(scope.error.code, "RECOVERY_SELL_CANCELLATION_SCOPE_UNVERIFIED", "A confirmed ownership-scope mismatch must have its own stable failure code")
})

test("reports missing market metadata without inventing an empty portfolio", () => {
  const inventory = getShutdownRecoveryInventory({
    dependencies: {
      getCurrentMarketMetadata: () => undefined,
      getPortfolio: () => ({ getPosition: () => null }),
      pairs: { LINKUSDT: { enabled: true } },
      state: { registry: { orders: [] } },
    },
    symbol: "LINKUSDT",
  })
  assert.equal(inventory.errorReason, "MARKET_METADATA_UNAVAILABLE", "An enabled market without authoritative metadata must remain unavailable")
  assert.equal(inventory.noRecoveryRequired, false, "Missing metadata must not be converted into proof that recovery is unnecessary")
})
