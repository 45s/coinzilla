import { defineScenario } from "../../shared/define-scenario.js"
import { CONSERVATIVE_SCENARIO_DEFAULTS } from "../registry/defaults.js"

export const scenarios = [
  defineScenario({
    ...CONSERVATIVE_SCENARIO_DEFAULTS,
    id: "CON-MARKET-001",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
    input: {},
    execution: { executorId: "conservative.market-freshness" },
    executable: true,
    title: "Stale or changed market data cannot authorize a stale Conservative order",
    category: "market-conditions",
    priority: "P1",
    description: "Cover stale market-price snapshots, changing prices, residual sell-through market reference, and reuse of startup-loaded exchange filters until a definite broker rejection.",
    tags: ["market-data", "staleness", "price-change", "filters"],
    preconditions: [
      "Market-price timestamps and startup-loaded exchange metadata are available to the evaluator; filter capture age does not trigger a refresh.",
      "The current market price is distinguished from a prior BUY or recovery reference price.",
    ],
    initialState: {
      marketData: "fresh, stale, or changed since the previous evaluation",
      recoveryPosition: "may have secured required net proceeds with a residual balance",
    },
    inputEvents: [
      {
        type: "MARKET_PRICE_CHANGE",
        sequence: 1,
      },
      {
        type: "STALE_MARKET_SNAPSHOT",
        sequence: 2,
      },
      {
        type: "RECOVERY_SELL_REEVALUATION",
        sequence: 3,
      },
    ],
    expectedState: {
      staleSnapshot: "does not authorize a new order",
      residualSellThrough: "uses the current market reference when required recovery proceeds are already secured",
      filters: "reuse the startup snapshot regardless of elapsed time; refresh only after a definite broker filter rejection",
    },
    expectedSideEffects: {
      orderFromStaleSnapshot: false,
      startupFilterSnapshotReusedAfterElapsedTime: true,
      timeBasedFilterRefresh: false,
    },
    invariants: [
      "A stale market snapshot cannot authorize a new order.",
      "A price change is evaluated against the correct strategy reference.",
      "Residual sell-through does not reuse a stale recovery target price.",
      "Elapsed time alone never triggers an exchange-filter request; only a definite broker filter rejection does.",
    ],
    relatedRequirements: ["CON-SPEC-4.6", "CON-SPEC-8.1"],
    relatedCriticalBehaviors: ["RECOVERY_SELL_MARKET_METADATA_FRESHNESS", "STRATEGY_BUY_SELL_SAFETY_GATES"],
    coverageStatus: "TEST-MAPPED",
    coverageReason: "Market-price staleness and startup-filter reuse/rejection-refresh tests are linked; all stale-price timing and boundary cases remain under review.",
  }),
]
