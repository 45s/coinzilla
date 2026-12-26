import { defineScenario } from "../../../shared/define-scenario.js"
import { CONSERVATIVE_SCENARIO_DEFAULTS } from "../../registry/defaults.js"

export const scenario = defineScenario({
    ...CONSERVATIVE_SCENARIO_DEFAULTS,
    id: "CON-FILTER-001",
    inputSchema: {
      type: "object",
      required: [],
      additionalProperties: false,
      properties: {},
    },
    input: {},
    execution: {
      executorId: "conservative.exchange-filters",
    },
    executable: true,
    title: "Recovery SELL planning enforces exact exchange precision with validated filters",
    category: "precision-exchange-filters",
    priority: "P1",
    description: "Cover tick/step precision, minimum quantity/notional, maximum quantity/notional, and rejection of non-executable residuals using the validated market-filter snapshot.",
    tags: ["precision", "filters", "min-notional", "tick-size", "step-size"],
    preconditions: [
      "The validated startup or rejection-refreshed filter snapshot belongs to the exact market being evaluated.",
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
      "Recovery SELL filters are evaluated against the validated market metadata supplied to the production strategy.",
      "An untradeable residual is retained rather than rounded into an invalid order.",
      "A quantity or notional maximum does not silently discard the remaining sellable inventory.",
    ],
    relatedRequirements: ["CON-SPEC-4.5", "CON-SPEC-4.8"],
    relatedCriticalBehaviors: ["RECOVERY_SELL_MARKET_METADATA_FRESHNESS", "RECOVERY_SELL_ECONOMICS"],
    relatedSourceFiles: [
      "src/strategies/coin-grabber/conservative/domain/strategy.js",
      "src/strategies/coin-grabber/conservative/domain/recovery-sell-plan.js",
    ],
    relatedExistingTests: [
      {
        path: "src/strategies/coin-grabber/conservative/domain/recovery-sell-plan.test.js",
        name: "plans a recovery SELL that retains keepQuantity and covers cost plus minProfit",
        kind: "normal",
      },
      {
        path: "src/strategies/coin-grabber/conservative/domain/recovery-sell-plan.test.js",
        name: "rounds the minimum SELL price up only when the exact fee-adjusted price exceeds a tick",
        kind: "normal",
      },
      {
        path: "test/scenarios/conservative/production-policy-executors.scenario.test.js",
        name: "CON-FILTER-001 executes price, quantity, minimum and maximum filter decisions through the production policy",
        kind: "normal",
      },
    ],
    coverageStatus: "TEST-MAPPED",
    coverageReason: "Recovery SELL precision and startup-filter reuse tests are linked; all exchange filter combinations remain a broader matrix.",
  })
