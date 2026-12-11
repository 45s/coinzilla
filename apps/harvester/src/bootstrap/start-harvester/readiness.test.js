import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  createHarvesterBrokerCapabilitySnapshot,
  createHarvesterReadinessConfiguration,
  createHarvesterRuntimeResources,
  getSafeStartupErrorCode,
} from "./readiness.js"

nodeTest("creates isolated runtime resource collections for each Harvester start", () => {
  const resources = createHarvesterRuntimeResources()
  assert.equal(resources.broker, undefined)
  assert.equal(resources.brokerConnection, undefined)
  assert.deepEqual(resources.subscriptions, [])
  assert.equal(resources.marketPriceIntake instanceof Map, true)
  assert.equal(resources.bookSubscriptions instanceof Array, true)
  assert.equal(resources.exchangeAccountUpdateListeners instanceof Set, true)
  assert.equal(resources.hasCanonicalOwnershipReconciliation, false)
})

nodeTest("reports missing required broker port capabilities without claiming validation", () => {
  const snapshot = createHarvesterBrokerCapabilitySnapshot({
    broker: {
      getBalances: () => [],
    },
    requiredExchangeCapabilities: ["GET_ACCOUNT"],
    exchangeCapabilitiesValidated: false,
  })
  assert.equal(snapshot.validated, false, "A broker missing required port methods must not be validated.")
  assert.ok(snapshot.missing.length > 0, "Missing port methods must be explicit.")
  assert.equal(snapshot.exchangeValidated, false, "Unvalidated exchange capabilities must remain false.")
})

nodeTest("requires market snapshots only when a Conservative execution route is enabled", () => {
  const conservative = createHarvesterReadinessConfiguration({
    startup: {
      enabledSymbols: ["ADAUSDT", "DOGEUSDT"],
      executionRoutes: [
        { strategyId: "CG_coinGrabber" },
        { strategyId: "legacy-position-reducer" },
      ],
      marketPriceStrategyIds: {
        ADAUSDT: "CG_coinGrabber",
        DOGEUSDT: "legacy-position-reducer",
      },
      configurationFingerprint: "fingerprint",
      pairs: {},
    },
  })
  assert.equal(conservative.marketSnapshotRequired, true)
  assert.deepEqual(conservative.conservativeMarkets, ["ADAUSDT"])
  const recoveryOnly = createHarvesterReadinessConfiguration({
    startup: {
      enabledSymbols: ["DOGEUSDT"],
      executionRoutes: [
        { strategyId: "legacy-position-reducer" },
      ],
      marketPriceStrategyIds: {
        DOGEUSDT: "legacy-position-reducer",
      },
      configurationFingerprint: "fingerprint",
      pairs: {},
    },
  })
  assert.equal(recoveryOnly.marketSnapshotRequired, false)
  assert.deepEqual(recoveryOnly.conservativeMarkets, [])
  const historicalRecoveryOnly = createHarvesterReadinessConfiguration({
    startup: {
      enabledSymbols: ["DOGEUSDT"],
      executionRoutes: [{ strategyId: "RS_recoverySeller" }],
      marketPriceStrategyIds: { DOGEUSDT: "RS" },
      configurationFingerprint: "fingerprint",
      pairs: {},
    },
  })
  assert.equal(historicalRecoveryOnly.marketSnapshotRequired, false,
    "Historical LPR route identifiers must normalize at the startup readiness boundary.")
  assert.deepEqual(historicalRecoveryOnly.conservativeMarkets, [])
})

nodeTest("uses a safe fallback startup code when an error code is not canonical", () => {
  assert.equal(getSafeStartupErrorCode({
    error: {
      code: "bad code",
    },
    fallbackCode: "BROKER_CONNECTION_FAILED",
  }), "BROKER_CONNECTION_FAILED")
  assert.equal(getSafeStartupErrorCode({
    error: {
      code: "BROKER_TIMEOUT",
    },
    fallbackCode: "BROKER_CONNECTION_FAILED",
  }), "BROKER_TIMEOUT")
})
