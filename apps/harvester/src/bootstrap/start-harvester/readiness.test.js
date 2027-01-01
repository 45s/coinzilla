import assert from "node:assert/strict"
import nodeTest from "node:test"
import { StrategyId } from "../../shared/domain/strategy-ids.js"
import {
  createHarvesterBrokerCapabilitySnapshot,
  createHarvesterReadinessConfiguration,
  createHarvesterReadinessInputs,
  createHarvesterRuntimeResources,
  createHarvesterStrategyReadinessInputs,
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
        {
          symbol: "ADAUSDT",
          strategyId: "CG_coinGrabber",
        },
        {
          symbol: "DOGEUSDT",
          strategyId: "legacy-position-reducer",
        },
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
        {
          symbol: "DOGEUSDT",
          strategyId: "legacy-position-reducer",
        },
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
      executionRoutes: [{
          symbol: "DOGEUSDT",
          strategyId: "RS_recoverySeller",
        }],
      marketPriceStrategyIds: { DOGEUSDT: "RS" },
      configurationFingerprint: "fingerprint",
      pairs: {},
    },
  })
  assert.equal(historicalRecoveryOnly.marketSnapshotRequired, false,
    "Historical LPR route identifiers must normalize at the startup readiness boundary.")
  assert.deepEqual(historicalRecoveryOnly.conservativeMarkets, [])
})

nodeTest("requires Conservative market snapshots only for symbols with a Conservative execution route", () => {
  const mixed = createHarvesterReadinessConfiguration({
    startup: {
      enabledSymbols: ["ADAUSDT", "LINEAUSDT", "ARBUSDT", "HYPEUSDT"],
      executionRoutes: [
        {
          symbol: "ADAUSDT",
          strategyId: StrategyId.COIN_GRABBER,
        },
        {
          symbol: "ADAUSDT",
          strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        },
        {
          symbol: "LINEAUSDT",
          strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        },
        {
          symbol: "ARBUSDT",
          strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        },
        {
          symbol: "HYPEUSDT",
          strategyId: StrategyId.GRID,
        },
      ],
      configurationFingerprint: "fingerprint",
      pairs: {},
    },
  })

  assert.equal(mixed.marketSnapshotRequired, true)
  assert.deepEqual(mixed.conservativeMarkets, ["ADAUSDT"])

  const gridOnly = createHarvesterReadinessConfiguration({
    startup: {
      enabledSymbols: ["HYPEUSDT"],
      executionRoutes: [
        {
          symbol: "HYPEUSDT",
          strategyId: StrategyId.GRID,
        },
      ],
      configurationFingerprint: "fingerprint",
      pairs: {},
    },
  })

  assert.equal(gridOnly.marketSnapshotRequired, false)
  assert.deepEqual(gridOnly.conservativeMarkets, [])
})

nodeTest("retains Conservative snapshot requirements when route metadata is unavailable", () => {
  const readiness = createHarvesterReadinessConfiguration({
    startup: {
      enabledSymbols: ["ADAUSDT", "HYPEUSDT"],
      pairs: {
        ADAUSDT: { enabled: true },
      },
      gridPairs: {
        HYPEUSDT: { enabled: true },
      },
      configurationFingerprint: "fingerprint",
    },
  })

  assert.equal(readiness.marketSnapshotRequired, true)
  assert.deepEqual(readiness.conservativeMarkets, ["ADAUSDT"])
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

function assertReadinessResults(strategies) {
  assert.equal(strategies.length, 2)
  const [conservative, recovery] = strategies
  assert.equal(conservative.markets[0].evaluation.count, 2)
  assert.equal(conservative.markets[0].decision.reasonCode, "NO_EXECUTABLE_INTENT")
  assert.equal(conservative.markets[0].inputSummary.priceTimestamp, 1_700_000_000_000)
  assert.equal(conservative.markets[0].inputSummary.priceAgeMs, 10)
  assert.equal(conservative.markets[0].inputSummary.priceMaxAgeMs, 5_000)
  assert.equal(conservative.markets[0].inputSummary.priceSource, "WEBSOCKET")
  assert.equal(recovery.markets[0].status, "BLOCKED")
  assert.equal(recovery.markets[0].decision.reasonCode, "EXTERNAL_ORDERS_POLICY_BLOCK")
}

nodeTest("reports every strategy route and preserves market-scoped external-order blockers", () => {
  const resources = createHarvesterRuntimeResources()
  resources.tradingEngine = {}
  resources.userDataState = {
    ready: true,
    requiresReconciliation: false,
  }
  resources.marketPriceIntake.set("ADAUSDT", {
    marketPriceSubscriptionReady: true,
    hasFreshWebSocketPrice: true,
    lastPriceTimestamp: 1_700_000_000_000,
    lastPriceSource: "WEBSOCKET",
    hasFreshWebSocketBook: true,
    strategyHealth: {
      "CG_coinGrabber": {
        eventDelivery: {
          status: "RECEIVED",
          receivedCount: 4,
          lastReceivedAt: 1_700_000_000_000,
        },
        evaluation: {
          status: "COMPLETED",
          count: 2,
          lastEvaluatedAt: 1_700_000_000_001,
          durationMs: 3,
        },
        decision: {
          status: "IDLE",
          action: "NO_ACTION",
          reasonCode: "NO_EXECUTABLE_INTENT",
        },
        inputSummary: {
          marketPrice: "1.25",
          priceFresh: true,
          bookFresh: true,
        },
      },
    },
  })

  const strategies = createHarvesterStrategyReadinessInputs({
    startup: {
      now: () => 1_700_000_000_010,
      executionRoutes: [
        { symbol: "ADAUSDT",
strategyId: "CG_coinGrabber" },
        { symbol: "DOGEUSDT",
strategyId: "legacy-position-reducer" },
      ],
    },
    resources,
    marketReadinessInputs: {
      DOGEUSDT: {
        externalOrdersPolicy: "block",
        unownedOrderObserved: true,
      },
    },
  })

  assertReadinessResults(strategies)
})



nodeTest("blocks a Grid market until an initial or WebSocket price is accepted", () => {
  const resources = createHarvesterRuntimeResources()
  resources.tradingEngine = {}
  resources.userDataState.ready = true
  resources.marketPriceIntake.set("HYPEUSDT", {
    marketPriceSubscriptionReady: true,
    initialPriceSeeded: false,
    hasFreshWebSocketPrice: false,
  })

  const [strategy] = createHarvesterStrategyReadinessInputs({
    startup: {
      executionRoutes: [{
        symbol: "HYPEUSDT",
        strategyId: StrategyId.GRID,
      }],
      gridPairs: {
        HYPEUSDT: {
          externalOrdersPolicy: "ignore",
        },
      },
    },
    resources,
    marketReadinessInputs: {
      HYPEUSDT: {
        externalOrdersPolicy: "ignore",
        unownedOrderObserved: false,
      },
    },
  })

  const [market] = strategy.markets
  assert.equal(market.status, "BLOCKED")
  assert.equal(market.blockedByFreshPrice, true)
  assert.equal(market.inputSummary.priceFresh, false)
  assert.equal(market.decision.reasonCode, "MARKET_PRICE_NOT_FRESH")
})

nodeTest("blocks an initial Grid price seed after the freshness window expires", () => {
  const resources = createHarvesterRuntimeResources()
  resources.tradingEngine = {}
  resources.userDataState.ready = true
  resources.marketPriceIntake.set("HYPEUSDT", {
    marketPriceSubscriptionReady: true,
    initialPriceSeeded: true,
    lastPriceTimestamp: 1_700_000_000_000,
    lastPriceSource: "INITIAL_SEED",
  })

  const [strategy] = createHarvesterStrategyReadinessInputs({
    startup: {
      now: () => 1_700_000_006_000,
      executionRoutes: [{
        symbol: "HYPEUSDT",
        strategyId: StrategyId.GRID,
      }],
      gridPairs: {
        HYPEUSDT: {
          externalOrdersPolicy: "ignore",
        },
      },
    },
    resources,
    marketReadinessInputs: {
      HYPEUSDT: {
        externalOrdersPolicy: "ignore",
        unownedOrderObserved: false,
      },
    },
  })

  const [market] = strategy.markets
  assert.equal(market.status, "BLOCKED")
  assert.equal(market.inputSummary.priceFresh, false)
  assert.equal(market.inputSummary.priceAgeMs, 6_000)
  assert.equal(market.inputSummary.priceMaxAgeMs, 5_000)
  assert.equal(market.inputSummary.priceSource, "INITIAL_SEED")
  assert.equal(market.decision.reasonCode, "MARKET_PRICE_NOT_FRESH")
})

nodeTest("uses explicit LPR external-order policies ahead of shared Conservative policies", () => {
  const resources = createHarvesterRuntimeResources()
  resources.tradingEngine = {}
  resources.userDataState.ready = true
  resources.marketPriceIntake.set("ADAUSDT", {
    marketPriceSubscriptionReady: true,
    hasFreshWebSocketPrice: true,
    lastPriceTimestamp: 1_700_000_000_000,
    lastPriceSource: "WEBSOCKET",
  })
  resources.marketPriceIntake.set("DOGEUSDT", {
    marketPriceSubscriptionReady: true,
    hasFreshWebSocketPrice: true,
    lastPriceTimestamp: 1_700_000_000_000,
    lastPriceSource: "WEBSOCKET",
  })
  const strategies = createHarvesterStrategyReadinessInputs({
    startup: {
      now: () => 1_700_000_000_010,
      executionRoutes: [
        {
          symbol: "ADAUSDT",
          strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        },
        {
          symbol: "DOGEUSDT",
          strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        },
      ],
      legacyPositionReducerPairs: {
        ADAUSDT: { externalOrdersPolicy: "block" },
        DOGEUSDT: { externalOrdersPolicy: "ignore" },
      },
    },
    resources,
    marketReadinessInputs: {
      ADAUSDT: {
        externalOrdersPolicy: "ignore",
        unownedOrderObserved: true,
      },
      DOGEUSDT: {
        externalOrdersPolicy: "block",
        unownedOrderObserved: true,
      },
    },
  })
  const [{ markets }] = strategies

  assert.equal(markets.find(({ symbol }) => symbol === "ADAUSDT").status, "BLOCKED")
  assert.equal(
    markets.find(({ symbol }) => symbol === "DOGEUSDT").decision.status,
    "WAITING",
    "An explicit LPR IGNORE policy must override the shared Conservative BLOCK policy.",
  )
  assert.deepEqual(
    markets.find(({ symbol }) => symbol === "DOGEUSDT").warnings,
    ["EXTERNAL_ORDERS_IGNORED_BY_POLICY"],
  )
})

nodeTest("keeps Conservative-only BLOCK routes optional when an unowned order is present", () => {
  const resources = createHarvesterRuntimeResources()
  const accountSnapshotManager = {
    getReadinessSnapshot: () => ({ openOrders: { unownedSymbols: ["ADAUSDT"] } }),
    hasUnownedOpenOrdersForSymbol: ({ symbol }) => symbol === "ADAUSDT",
  }
  const readiness = createHarvesterReadinessInputs({
    startup: {
      accountSnapshotManagerRef: { current: accountSnapshotManager },
      executionRoutes: [{
        symbol: "ADAUSDT",
        strategyId: StrategyId.COIN_GRABBER,
      }],
      pairs: { ADAUSDT: { externalOrdersPolicy: "block" } },
      legacyPositionReducerPairs: {},
      enabledSymbols: ["ADAUSDT"],
      marketPriceStrategyIds: { ADAUSDT: StrategyId.COIN_GRABBER },
      marketDataProviderIdentities: {},
      configurationFingerprint: "fingerprint",
      requiredCapabilities: [],
    },
    portfolio: { accountRuntime: { identity: "scenario-account" } },
    resources,
  })
  assert.equal(readiness.markets.ADAUSDT.route.required, false)
})

nodeTest("includes LPR-only markets in startup readiness and applies their external-order policy", () => {
  const resources = createHarvesterRuntimeResources()
  resources.tradingEngine = {}
  resources.userDataState.ready = true
  resources.marketPriceIntake.set("ADAUSDT", {
    marketPriceSubscriptionReady: true,
  })
  const accountSnapshotManager = {
    getReadinessSnapshot: () => ({
      openOrders: {
        unownedSymbols: ["ADAUSDT"],
      },
    }),
    hasUnownedOpenOrdersForSymbol: ({ symbol }) => symbol === "ADAUSDT",
  }
  const readiness = createHarvesterReadinessInputs({
    startup: {
      accountSnapshotManagerRef: {
        current: accountSnapshotManager,
      },
      executionRoutes: [{
        symbol: "ADAUSDT",
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      }],
      legacyPositionReducerPairs: {
        ADAUSDT: {
          externalOrdersPolicy: "block",
        },
      },
      pairs: {},
      enabledSymbols: ["ADAUSDT"],
      marketPriceStrategyIds: {
        ADAUSDT: StrategyId.LEGACY_POSITION_REDUCER,
      },
      marketDataProviderIdentities: {
        ADAUSDT: "lpr-provider",
      },
      configurationFingerprint: "fingerprint",
      requiredCapabilities: [],
    },
    portfolio: {
      accountRuntime: {
        identity: "scenario-account",
      },
    },
    resources,
  })

  assert.equal(readiness.markets.ADAUSDT.externalOrdersPolicy, "block")
  assert.equal(
    readiness.markets.ADAUSDT.route.required,
    true,
    "An external-order BLOCK policy must keep market data subscribed so LPR can evaluate and report WAIT.",
  )
  assert.equal(readiness.strategies[0].markets[0].status, "BLOCKED")
  assert.equal(
    readiness.strategies[0].markets[0].decision.reasonCode,
    "EXTERNAL_ORDERS_POLICY_BLOCK",
  )
})

nodeTest("keeps Conservative-only external-order BLOCK markets out of required market-data readiness", () => {
  const resources = createHarvesterRuntimeResources()
  const accountSnapshotManager = {
    getReadinessSnapshot: () => ({
      openOrders: {
        unownedSymbols: ["ADAUSDT"],
      },
    }),
    hasUnownedOpenOrdersForSymbol: ({ symbol }) => symbol === "ADAUSDT",
  }
  const readiness = createHarvesterReadinessInputs({
    startup: {
      accountSnapshotManagerRef: {
        current: accountSnapshotManager,
      },
      executionRoutes: [{
        symbol: "ADAUSDT",
        strategyId: "CG_coinGrabber",
      }],
      legacyPositionReducerPairs: {},
      pairs: {
        ADAUSDT: {
          enabled: true,
          externalOrdersPolicy: "block",
        },
      },
      enabledSymbols: ["ADAUSDT"],
      marketPriceStrategyIds: {
        ADAUSDT: "CG_coinGrabber",
      },
      configurationFingerprint: "fingerprint",
      requiredCapabilities: [],
    },
    portfolio: {
      accountRuntime: {
        identity: "scenario-account",
      },
    },
    resources,
  })

  assert.equal(
    readiness.markets.ADAUSDT.route.required,
    false,
    "A Conservative-only market blocked by an unowned external order must not be marked as a required market-data route.",
  )
  assert.equal(
    readiness.strategies[0].markets[0].decision.reasonCode,
    "EXTERNAL_ORDERS_POLICY_BLOCK",
    "The strategy readiness report must retain the external-order policy blocker.",
  )
})
