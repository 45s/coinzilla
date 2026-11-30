import { defineScenario } from "../../shared/define-scenario.js"
import { CONSERVATIVE_SCENARIO_DEFAULTS } from "../registry/defaults.js"

export const scenarios = [
  defineScenario({
    ...CONSERVATIVE_SCENARIO_DEFAULTS,
    id: "CON-FILTER-001",
    title: "Recovery SELL planning enforces exact exchange precision with validated filters",
    category: "precision-exchange-filters",
    priority: "P1",
    description: "Cover tick/step precision, minimum quantity/notional, maximum quantity/notional, and rejection of non-executable residuals using the validated market-filter snapshot.",
    tags: ["precision", "filters", "min-notional", "tick-size", "step-size"],
    preconditions: [
      "The validated startup or rejection-refreshed filter snapshot belongs to the exact market being evaluated.",
      "A forced filter refresh is allowed only after a definite broker filter rejection for this market.",
    ],
    initialState: {
      marketFilters: "validated startup snapshot, complete and exact market identity",
      recoveryPosition: "may contain a residual near exchange minimums",
    },
    inputEvents: [
      {
        type: "LOAD_STARTUP_MARKET_FILTERS",
        sequence: 1,
      },
      {
        type: "CALCULATE_RECOVERY_SELL",
        sequence: 2,
      },
      {
        type: "FILTER_BOUNDARY_CHECK",
        sequence: 3,
      },
    ],
    expectedState: {
      quantity: "rounded down to valid step size",
      price: "rounded up to valid tick size",
      residual: "not submitted when minimum quantity or notional is not met",
      maximumFilters: "MAX_QUANTITY and MAX_NOTIONAL cap each order and leave remaining inventory for later sell-through",
      refreshPolicy: "reuses validated startup filters for normal evaluation; refreshes only after a definite broker filter rejection",
    },
    expectedOrders: [
      {
        side: "SELL",
        purpose: "RECOVERY_SELL",
        condition: "all supported constraints in the validated filter snapshot pass",
      },
    ],
    expectedSideEffects: {
      staleFilterSubmission: false,
      invalidQuantityOrPriceSubmission: false,
    },
    invariants: [
      "Decimal quantities and prices are not converted through binary floating point.",
      "Recovery SELL filters are checked against the validated cached market metadata; only a definite broker filter rejection triggers a refresh.",
      "An untradeable residual is retained rather than rounded into an invalid order.",
      "A quantity or notional maximum does not silently discard the remaining sellable inventory.",
    ],
    relatedRequirements: ["CON-SPEC-4.5", "CON-SPEC-4.8"],
    relatedCriticalBehaviors: ["RECOVERY_SELL_MARKET_METADATA_FRESHNESS", "RECOVERY_SELL_ECONOMICS"],
    relatedExistingTests: [
      {
        path: "src/domain/strategies/conservative/recovery-sell-plan.test.js",
        name: "plans a recovery SELL that retains keepQuantity and covers cost plus minProfit",
        kind: "normal",
      },
      {
        path: "src/domain/strategies/conservative/recovery-sell-plan.test.js",
        name: "rounds the minimum SELL price up only when the exact fee-adjusted price exceeds a tick",
        kind: "normal",
      },
      {
        path: "src/domain/strategies/conservative/recovery-completion.dust.test.js",
        name: "validates exact MIN_NOTIONAL evidence before retaining dust",
        kind: "normal",
      },
      {
        path: "src/domain/strategies/conservative/recovery-completion.dust.test.js",
        name: "rejects dust when its claimed MIN_NOTIONAL filter is not limiting",
        kind: "failure",
      },
      {
        path: "src/domain/strategies/conservative/recovery-completion.dust.test.js",
        name: "preserves decision-time price and notional when normalizing quantity-step dust",
        kind: "normal",
      },
      {
        path: "src/domain/strategies/conservative/recovery-completion.dust.test.js",
        name: "accepts a positive fee-adjusted quantity below one exchange step",
        kind: "normal",
      },
    ],
    coverageStatus: "TEST-MAPPED",
    coverageReason: "Recovery SELL precision and startup-filter reuse tests are linked; all exchange filter combinations remain a broader matrix.",
  }),
  defineScenario({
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
      "src/use-cases/conservative-trading-engine.js",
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
        path: "src/use-cases/conservative-trading-engine.test.js",
        name: "reuses startup exchange filters for recovery SELL evaluations regardless of elapsed time",
        kind: "normal",
      },
      {
        path: "src/use-cases/conservative-trading-engine.test.js",
        name: "does not fetch exchange filters before a trailing BUY replacement",
        kind: "normal",
      },
      {
        path: "src/use-cases/conservative-trading-engine.test.js",
        name: "definite Binance filter rejection refreshes filters once and removes PENDING without marking UNKNOWN",
        kind: "normal",
      },
      {
        path: "src/use-cases/conservative-trading-engine.test.js",
        name: "does not refresh exchange filters for post-only rejection or an ambiguous broker outcome",
        kind: "failure",
      },
      {
        path: "src/use-cases/conservative-trading-engine.test.js",
        name: "pauses the market when filters cannot be refreshed after a definite broker filter rejection",
        kind: "failure",
      },
      {
        path: "src/use-cases/create-latest-transition-evaluator.test.js",
        name: "does not refresh exchange filters before Conservative strategy evaluation",
        kind: "normal",
      },
      {
        path: "src/use-cases/conservative-trading-engine.multi-market.test.js",
        name: "reuses startup exchange filters when planning a recovery SELL without a runtime request",
        kind: "normal",
      },
      {
        path: "src/use-cases/conservative-trading-engine.multi-market.test.js",
        name: "does not let an unavailable filter endpoint block normal recovery SELL planning",
        kind: "normal",
      },
      {
        path: "src/use-cases/conservative-trading-engine.multi-market.test.js",
        name: "refreshes only after a definite broker filter rejection and pauses if the refresh fails",
        kind: "failure",
      },
    ],
    coverageStatus: "TEST-MAPPED",
    coverageReason: "Deterministic cache and engine regressions map startup reuse, symbol-scoped rejection refresh, concurrent request coalescing, failure pause, market-identity validation, and no-preflight-request behavior; exact-head CI is pending.",
  }),
]
