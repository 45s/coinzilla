import { defineScenario } from "../../../shared/define-scenario.js"
import { CONSERVATIVE_SCENARIO_DEFAULTS } from "../../registry/defaults.js"

export const scenario = defineScenario({
    ...CONSERVATIVE_SCENARIO_DEFAULTS,
    id: "CON-ACCOUNTING-001",
    inputSchema: {
      type: "object",
      required: [],
      additionalProperties: false,
      properties: {},
    },
    input: {},
    execution: {
      executorId: "conservative.accounting-reconciliation",
    },
    executable: true,
    title: "Portfolio and RecoveryLedger reconcile exact cost, proceeds, fees, and realized PnL",
    category: "accounting-pnl",
    priority: "P0",
    description: "Cover multiple fills at different prices, partial-fill accounting, exact quote cost/proceeds, realized profit, remaining inventory, and ledger-to-position alignment.",
    tags: ["accounting", "pnl", "decimal", "portfolio"],
    preconditions: [
      "Only canonical fills and actual commission facts are used as accounting inputs.",
      "Position.spent is the authoritative quote-cost basis; RecoveryLedger.buyCost is a compatibility mirror.",
    ],
    initialState: {
      position: "empty or holding previously accepted inventory",
      recoveryLedger: "zero or previously confirmed cycle proceeds",
    },
    inputEvents: [
      {
        type: "BUY_FILL",
        sequence: 1,
      },
      {
        type: "BUY_FILL_AT_DIFFERENT_PRICE",
        sequence: 2,
      },
      {
        type: "PARTIAL_SELL_FILL",
        sequence: 3,
      },
    ],
    expectedState: {
      portfolio: "base quantity and quote basis reflect accepted fills",
      recoveryLedger: "confirmed net proceeds and cycle state align with Portfolio",
    },
    expectedAccounting: {
      buyCost: "exact sum of gross quote notional and quote-equivalent commission",
      netSellProceeds: "exact gross quote notional less actual quote-equivalent commission",
      realizedPnl: "confirmed net proceeds less the corresponding authoritative cost basis",
      remainingInventory: "only unsold net base remains",
    },
    expectedSideEffects: {
      floatingPointFinancialOracle: false,
      requestedQuantitySubstitutedForFills: false,
    },
    invariants: [
      "All financial values use exact decimal arithmetic.",
      "Portfolio and RecoveryLedger projections remain aligned after every accepted fill.",
      "Realized PnL uses actual net execution proceeds, not requested price or estimated fee.",
    ],
    relatedRequirements: ["CON-SPEC-2.1", "CON-SPEC-2.2"],
    relatedCriticalBehaviors: ["EXACT_FINANCIAL_ACCOUNTING", "PORTFOLIO_RECOVERY_LEDGER_ALIGNMENT"],
    relatedSourceFiles: [
      "src/domain/portfolio/portfolio.js",
      "src/domain/portfolio/position-accounting.js",
      "src/strategies/coin-grabber/conservative/domain/recovery-ledger.js",
      "src/strategies/coin-grabber/conservative/domain/recovery-fill-accounting.js",
      "src/domain/fills/validate-fill-commissions.js",
    ],
    relatedExistingTests: [
      {
        path: "src/domain/portfolio/portfolio.test.js",
        name: "creates a Position from a fill without mutating the original Portfolio",
        kind: "normal",
      },
      {
        path: "src/strategies/coin-grabber/conservative/domain/recovery-ledger.test.js",
        name: "accumulates BUY costs and confirmed net SELL proceeds across replacement orders",
        kind: "normal",
      },
      {
        path: "test/scenarios/conservative/production-policy-executors.scenario.test.js",
        name: "CON-ACCOUNTING-001 reconciles multi-price BUYs and a partial SELL from canonical fills",
        kind: "normal",
      },
    ],
    coverageStatus: "TEST-MAPPED",
    coverageReason: "The canonical executor applies two differently priced BUY fills and a partial SELL through production Portfolio and RecoveryLedger projections, asserting exact quote costs, proceeds, base/quote commissions, remaining inventory and independent accounting totals; third-asset fee cases remain in CON-FEE-001.",
  })
