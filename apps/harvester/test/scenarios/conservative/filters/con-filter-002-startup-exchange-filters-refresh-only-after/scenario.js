import { defineScenario } from "../../../shared/define-scenario.js"
import { CONSERVATIVE_SCENARIO_DEFAULTS } from "../../registry/defaults.js"

export const scenario = defineScenario({
    ...CONSERVATIVE_SCENARIO_DEFAULTS,
    id: "CON-FILTER-002",
    inputSchema: {
      type: "object",
      required: [],
      additionalProperties: false,
      properties: {},
    },
    input: {},
    execution: { executorId: "conservative.filter-lifecycle" },
    executable: true,
    title: "Startup exchange filters refresh only after a definite broker filter rejection",
    category: "precision-exchange-filters",
    priority: "P1",
    description: "Prove that validated startup filters are reused for normal Conservative trading and a definite broker filter rejection is the only runtime trigger for a symbol-scoped refresh.",
    tags: ["filters", "startup-cache", "broker-rejection", "recovery-sell", "api-usage"],
    preconditions: [
      "Bootstrap has fetched exchange metadata for every configured symbol and validated order-readiness filters for enabled markets.",
      "The process-local cache contains the startup market identity and supported static trading rules.",
      "A definite Binance filter rejection is normalized as DEFINITE_EXCHANGE_FILTER_REJECTED; ambiguous submission outcomes remain UNKNOWN.",
    ],
    initialState: {
      marketFilters: "validated startup snapshot cached for the process lifetime",
      recoveryPosition: "active and may have an acknowledged recovery SELL",
      brokerFilterRequests: "startup requests completed; no runtime refresh requested",
    },
    inputEvents: [
      {
        type: "RECOVERY_SELL_EVALUATION_AFTER_LONG_DELAY",
        sequence: 1,
      },
      {
        type: "TRAILING_BUY_REPLACEMENT_EVALUATION",
        sequence: 2,
      },
      {
        type: "BROKER_DEFINITE_FILTER_REJECTION",
        sequence: 3,
      },
      {
        type: "REFRESH_REJECTED_SYMBOL_FILTERS",
        sequence: 4,
      },
      {
        type: "REEVALUATE_WITH_REFRESHED_FILTERS",
        sequence: 5,
      },
      {
        type: "FILTER_REFRESH_FAILURE",
        sequence: 6,
      },
    ],
    expectedState: {
      normalEvaluation: "uses the startup snapshot regardless of elapsed time and does not call getSymbolFilters",
      existingRecoverySell: "remains OPEN with the exact clientOrderId and brokerOrderId; elapsed time alone never cancels or replaces it",
      rejection: "removes the definitely rejected PENDING order and triggers one forced refresh for that symbol",
      refreshSuccess: "validates exact market identity and replaces the cached snapshot for the next eligible evaluation",
      refreshFailure: "preserves the typed error and cause, pauses only the affected market, and blocks further submission",
      ambiguousOutcome: "retains the existing UNKNOWN reconciliation path without refreshing filters",
    },
    expectedOrders: [
      {
        side: "SELL",
        purpose: "RECOVERY_SELL",
        condition: "an existing owned recovery SELL keeps its exact identity during normal evaluation; any later new order is planned from cached or rejection-refreshed validated filters",
      },
    ],
    expectedSideEffects: {
      startupFilterRequests: "one request per configured symbol during bootstrap",
      filterRequestOnNormalEvaluation: false,
      filterRequestOnTrailingBuyReplacement: false,
      filterRequestOnDefiniteFilterRejection: "one request for the rejected symbol",
      blindRetryOfRejectedOrder: false,
      submissionAfterFailedRefresh: false,
    },
    invariants: [
      "Bootstrap fetches exchange filters once per configured symbol before market subscriptions.",
      "Elapsed time alone never expires or refreshes the process-local exchange-filter snapshot.",
      "An already acknowledged recovery SELL keeps its exact clientOrderId and brokerOrderId during normal evaluation; filter age alone never cancels or replaces it.",
      "A definite broker filter rejection is the only runtime trigger for a forced filter request.",
      "A successful refresh replaces only the rejected symbol's cached metadata.",
      "The rejected clientOrderId is never blindly resubmitted.",
      "A failed or mismatched refresh pauses the affected market before another order can be submitted.",
      "Unknown submission outcomes and transport failures do not trigger filter refresh.",
    ],
    relatedRequirements: ["CON-SPEC-4.5", "CON-SPEC-4.8"],
    relatedCriticalBehaviors: ["RECOVERY_SELL_MARKET_METADATA_FRESHNESS", "STRATEGY_BUY_SELL_SAFETY_GATES"],
    relatedSourceFiles: [
      "src/bootstrap/market/load-market-metadata.js",
      "src/use-cases/create-market-metadata-cache.js",
      "src/use-cases/strategies/coin-grabber-conservative/trading-engine.js",
      "src/use-cases/create-latest-transition-evaluator.js",
      "docs/exchange-trading-constraints.md",
    ],
    relatedExistingTests: [
      {
        path: "src/bootstrap/market/load-market-metadata.test.js",
        name: "loads every configured market and validates/emits trading rules only for enabled pairs",
        kind: "normal",
      },
      {
        path: "src/use-cases/create-market-metadata-cache.test.js",
        name: "reuses startup filters without time-based exchange requests until an explicit rejection refresh",
        kind: "normal",
      },
      {
        path: "src/use-cases/create-market-metadata-cache.test.js",
        name: "refreshes only the rejected symbol and leaves other startup snapshots untouched",
        kind: "normal",
      },
      {
        path: "src/use-cases/create-market-metadata-cache.test.js",
        name: "coalesces concurrent rejection-triggered refreshes for the same symbol",
        kind: "normal",
      },
      {
        path: "src/use-cases/create-market-metadata-cache.test.js",
        name: "retains the last validated snapshot and reports failure when rejection-triggered refresh is unavailable",
        kind: "failure",
      },
      {
        path: "src/use-cases/create-market-metadata-cache.test.js",
        name: "rejects a rejection-triggered filter snapshot for a different market",
        kind: "failure",
      },
      {
        path: "src/use-cases/strategies/coin-grabber-conservative/conservative-trading-engine.test.js",
        name: "reuses startup exchange filters for recovery SELL evaluations regardless of elapsed time",
        kind: "normal",
      },
      {
        path: "src/use-cases/strategies/coin-grabber-conservative/conservative-trading-engine.test.js",
        name: "does not fetch exchange filters before a trailing BUY replacement",
        kind: "normal",
      },
      {
        path: "src/use-cases/strategies/coin-grabber-conservative/conservative-trading-engine.test.js",
        name: "definite Binance filter rejection refreshes filters once and removes PENDING without marking UNKNOWN",
        kind: "normal",
      },
      {
        path: "src/use-cases/strategies/coin-grabber-conservative/conservative-trading-engine.test.js",
        name: "does not refresh exchange filters for post-only rejection or an ambiguous broker outcome",
        kind: "failure",
      },
      {
        path: "src/use-cases/strategies/coin-grabber-conservative/conservative-trading-engine.test.js",
        name: "pauses the market when filters cannot be refreshed after a definite broker filter rejection",
        kind: "failure",
      },
      {
        path: "src/use-cases/create-latest-transition-evaluator.test.js",
        name: "does not refresh exchange filters before Conservative strategy evaluation",
        kind: "normal",
      },
      {
        path: "src/use-cases/strategies/coin-grabber-conservative/conservative-trading-engine.multi-market.test.js",
        name: "reuses startup exchange filters when planning a recovery SELL without a runtime request",
        kind: "normal",
      },
      {
        path: "src/use-cases/strategies/coin-grabber-conservative/conservative-trading-engine.multi-market.test.js",
        name: "does not let an unavailable filter endpoint block normal recovery SELL planning",
        kind: "normal",
      },
      {
        path: "src/use-cases/strategies/coin-grabber-conservative/conservative-trading-engine.multi-market.test.js",
        name: "refreshes only after a definite broker filter rejection and pauses if the refresh fails",
        kind: "failure",
      },
    ],
    coverageStatus: "TEST-MAPPED",
    coverageReason: "The canonical executor asserts valid tick/step precision, minimum and maximum quantity/notional, and min/max price boundaries through the production Conservative evaluator.",
  })
