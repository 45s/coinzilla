import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../shared/domain/strategy-ids.js"
import { getStrategyDisplayName, getStrategyNotificationLabel, strategyMetadataById, strategyLogMarkers } from "./strategy-metadata.js"
import { appConfig } from "../../config/index.js"

const expectedStrategyMetadata = Object.freeze({
  [StrategyId.COIN_GRABBER]: Object.freeze({
    displayName: "Coin Grabber",
    notificationLabel: "[CG]",
    logMarker: "🟡 [CG]",
  }),
  [StrategyId.COIN_GRABBER_AGGRESSIVE]: Object.freeze({
    displayName: "Coin Grabber Aggressive",
    notificationLabel: "[GC-A]",
    logMarker: "🟠 [GC-A]",
  }),
  [StrategyId.LEGACY_POSITION_REDUCER]: Object.freeze({
    displayName: "Legacy Position Reducer",
    notificationLabel: "[LPR]",
    logMarker: "🟣 [LPR]",
  }),
  [StrategyId.GRID]: Object.freeze({
    displayName: "Grid",
    notificationLabel: "[GRID]",
    logMarker: "🔷 [GRID]",
  }),
})

test("strategy metadata covers every canonical strategy ID without changing identity", () => {
  assert.deepEqual(
    strategyMetadataById,
    expectedStrategyMetadata,
    "Every canonical strategy ID must have one stable display name and logging marker without altering its persisted identifier.",
  )
  assert.deepEqual(
    Object.keys(strategyMetadataById).sort(),
    [...new Set(Object.values(StrategyId))].sort(),
    "The metadata registry must neither omit a canonical strategy nor introduce an identity that is not registered.",
  )
})

test("strategy metadata and derived log markers are immutable", () => {
  assert.equal(
    Object.isFrozen(strategyMetadataById),
    true,
    "Strategy metadata registration must be immutable so runtime presentation cannot drift.",
  )
  for (const strategyMetadata of Object.values(strategyMetadataById)) {
    assert.equal(
      Object.isFrozen(strategyMetadata),
      true,
      "Each strategy metadata entry must be immutable after registration.",
    )
  }
  assert.equal(
    Object.isFrozen(strategyLogMarkers),
    true,
    "The derived logging marker map must be immutable for all consumers.",
  )
})

test("strategy log markers are derived from canonical strategy metadata", () => {
  const expectedLogMarkers = {
    ...Object.fromEntries(
      Object.entries(expectedStrategyMetadata).map(([strategyId, metadata]) => [
        strategyId,
        metadata.logMarker,
      ]),
    ),
    UNRESOLVED: "⚪ [STRATEGY UNRESOLVED]",
  }
  assert.deepEqual(
    strategyLogMarkers,
    expectedLogMarkers,
    "Console log markers must be derived from the single strategy metadata source instead of maintaining a second registration list.",
  )
})

test("application strategy configuration uses canonical strategy IDs", () => {
  assert.deepEqual(
    Object.keys(appConfig.strategies).sort(),
    [...new Set(Object.values(StrategyId))].sort(),
    "Application configuration must key each strategy by its canonical ID rather than repeat serialized strategy identity strings.",
  )
})

test("resolves canonical and historical LPR display names without changing stored identifiers", () => {
  assert.equal(getStrategyDisplayName({ strategyId: StrategyId.GRID }), "Grid")
  assert.equal(getStrategyDisplayName({ strategyId: "legacy-position-reducer" }), "Legacy Position Reducer")
  assert.equal(getStrategyDisplayName({ strategyId: "RS_recoverySeller" }), "Legacy Position Reducer")
  assert.equal(getStrategyDisplayName({ strategyId: "recovery-seller" }), "Legacy Position Reducer")
  assert.equal(getStrategyDisplayName({ strategyId: "unknown-strategy" }), null)
})

test("resolves canonical strategy labels and historical LPR aliases without changing ownership", () => {
  assert.equal(getStrategyNotificationLabel({ strategyId: StrategyId.COIN_GRABBER }), "[CG]")
  assert.equal(getStrategyNotificationLabel({ strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE }), "[GC-A]")
  assert.equal(getStrategyNotificationLabel({ strategyId: StrategyId.LEGACY_POSITION_REDUCER }), "[LPR]")
  assert.equal(getStrategyNotificationLabel({ strategyId: StrategyId.GRID }), "[GRID]")
  assert.equal(getStrategyNotificationLabel({ strategyId: "RS_recoverySeller" }), "[LPR]")
  assert.equal(getStrategyNotificationLabel({ strategyId: "unknown-strategy" }), null)
})

