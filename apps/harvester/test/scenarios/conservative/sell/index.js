import { defineScenario } from "../../shared/define-scenario.js"
import { CONSERVATIVE_SCENARIO_DEFAULTS } from "../registry/defaults.js"

export const scenarios = [
  defineScenario({
    ...CONSERVATIVE_SCENARIO_DEFAULTS,
    id: "CON-SELL-001",
    inputSchema: {
      type: "object",
      required: ["caseId"],
      additionalProperties: false,
      properties: {
        caseId: {
          type: "string",
          pattern: "^(?:ada-real-recovery-profit|ada-historical-min-profit-dust)$",
        },
      },
    },
    input: {
      caseId: "ada-real-recovery-profit",
    },
    execution: {
      executorId: "conservative.ada-recovery",
    },
    executable: true,
    title: "Recovery SELL quantity and price preserve profit, fees, inventory, and exchange constraints",
    category: "sell-lifecycle",
    priority: "P0",
    description: "Cover recovery SELL creation, retained inventory, fee reserve, minimum profit, tick/step rounding, post-only rules, partial fills, and terminal replacement decisions.",
    tags: ["sell", "recovery", "fees", "filters", "rounding"],
    preconditions: [
      "Position.spent and actual net base quantity are authoritative.",
      "A fresh same-symbol order-book snapshot is available for the post-only crossing check immediately before broker I/O.",
      "Current market metadata and trading filters belong to the same market and are fresh.",
    ],
    initialState: {
      position: "positive quote basis and strategy-owned base inventory",
      recoveryLedger: "confirmed net SELL proceeds accumulated from canonical fills",
      activeRecoverySell: "absent or terminal",
    },
    inputEvents: [
      {
        type: "RECOVERY_SELL_PLAN",
        sequence: 1,
      },
      {
        type: "FRESH_ORDER_BOOK_SNAPSHOT",
        sequence: 2,
      },
      {
        type: "SELL_PARTIAL_FILL",
        sequence: 2,
      },
      {
        type: "SELL_TERMINAL_UPDATE",
        sequence: 3,
      },
    ],
    expectedState: {
      retainedInventory: "keepQuantity remains reserved",
      inventoryDisposition: "classifies KEEP_QUANTITY, SELLABLE_RESIDUAL, and EXCHANGE_CONSTRAINED_DUST using exact step and notional rules",
      sellableQuantity: "actual net base less retained inventory and applicable fee reserve",
      residual: "positive sellable residual is not suppressed merely because outstandingRecoveryAmount is zero; when recovery proceeds are secured, sell-through uses the current market reference",
    },
    expectedOrders: [
      {
        side: "SELL",
        purpose: "RECOVERY_SELL",
        type: "POST_ONLY_LIMIT",
      },
      {
        quantity: "rounded down to step size",
        price: "rounded up to tick size",
      },
    ],
    expectedAccounting: {
      requiredNetProceeds: "covers authoritative recovery basis plus minProfit",
      commission: "actual fill commission is accounted separately from configured fee reserve",
    },
    expectedSideEffects: {
      belowMinimumQuantityOrNotional: "no exchange order is emitted",
      staleOrMissingFilters: "no recovery SELL is submitted",
      staleOrMissingBookSnapshot: "no post-only order is submitted",
    },
    invariants: [
      "A recovery SELL never consumes keepQuantity.",
      "Price rounding never reduces required net proceeds.",
      "A partial SELL without a new BUY does not reprice an otherwise valid open recovery SELL.",
      "Exchange filters are checked before an order intent is emitted.",
      "Post-only crossing is checked against a fresh same-symbol book immediately before broker submission.",
      "Exchange-constrained dust is retained and is never rounded into an invalid order.",
    ],
    relatedRequirements: [
      "CON-SPEC-4.1",
      "CON-SPEC-4.2",
      "CON-SPEC-4.3",
      "CON-SPEC-4.4",
      "CON-SPEC-4.5",
      "CON-SPEC-4.6",
      "CON-SPEC-4.7",
      "CON-SPEC-4.8",
      "CON-SPEC-5.1",
      "CON-SPEC-5.3",
    ],
    relatedCriticalBehaviors: ["RECOVERY_SELL_ECONOMICS", "RECOVERY_SELL_MARKET_METADATA_FRESHNESS"],
    coverageStatus: "TEST-MAPPED",
    coverageReason: "The recovery SELL planner and fresh-filter tests are mapped; the complete exchange rejection and terminal-order matrix remains a separate application concern.",
  }),
  defineScenario({
    ...CONSERVATIVE_SCENARIO_DEFAULTS,
    id: "CON-SELL-002",
    inputSchema: {
      type: "object",
      required: [],
      additionalProperties: false,
      properties: {},
    },
    input: {},
    execution: {
      executorId: "conservative.ada-full-cycle",
    },
    executable: true,
    title: "ADA recovery BUY-to-SELL cycle completes through production Harvester orchestration",
    category: "sell-lifecycle",
    priority: "P0",
    description: "Launch the production Harvester composition with a deterministic simulated broker and the real bootstrap user-data event handler, including its post-fill strategy re-evaluation; persist both fills and completion, then verify a fresh operational-state projection retains the completed cycle.",
    tags: ["ada", "recovery", "full-cycle", "dsr", "durability", "fresh-projection"],
    preconditions: [
      "The scenario uses only deterministic simulated broker/account/persistence ports and no exchange credentials.",
      "Production Harvester trading-engine composition, order-event workflow, Portfolio workflow, and production fact recorders are used with a run-local simulated persistence port.",
      "ADA exchange metadata is fixed to price tick 0.0001, quantity step 0.1, minimum quantity 0.1, and minimum notional 5 USDT.",
    ],
    initialState: {
      portfolio: "empty strategy-owned ADA portfolio",
      recoveryLedger: "empty canonical ADA RecoveryLedger",
      broker: "offline simulated Binance broker with deterministic metadata and balances",
      operationalState: "run-local simulated Operational State Store port; a fresh adapter instance reads the same isolated scenario backing to test projection",
    },
    inputEvents: [
      {
        type: "ADA_MARKET_PRICE_BUY_ELIGIBLE",
        sequence: 1,
      },
      {
        type: "PRODUCTION_BUY_SUBMISSION_ACKNOWLEDGED",
        sequence: 2,
      },
      {
        type: "BUY_EXECUTION_REPORT_FILL",
        sequence: 3,
      },
      {
        type: "ADA_MARKET_PRICE_RECOVERY_SELL_ELIGIBLE",
        sequence: 4,
      },
      {
        type: "PRODUCTION_RECOVERY_SELL_SUBMISSION_ACKNOWLEDGED",
        sequence: 5,
      },
      {
        type: "SELL_EXECUTION_REPORT_FILL",
        sequence: 6,
      },
      {
        type: "BOOTSTRAP_USER_DATA_EVENT_REEVALUATION",
        sequence: 7,
      },
      {
        type: "DURABLE_RECOVERY_CYCLE_COMPLETION",
        sequence: 8,
      },
      {
        type: "FRESH_OPERATIONAL_STATE_PROJECTION",
        sequence: 9,
      },
    ],
    expectedState: {
      orderLifecycle: "one production BUY and one production recovery SELL are acknowledged and terminally filled",
      accounting: "both canonical fills are ingested once through production Portfolio/RecoveryLedger accounting",
      completion: "the terminal SELL event requests re-evaluation; the production bootstrap handler re-evaluates and the domain dust gate classifies 0.1 ADA as valid MIN_NOTIONAL dust before completing the profitable cycle",
      simulatedCommit: "production recorders submit both EXECUTION_FILL_APPLIED facts and one RECOVERY_CYCLE_COMPLETED fact to the run-local simulated store",
      freshProjection: "the production projector maps the simulated committed completion facts to exactly one completed cycle",
    },
    expectedOrders: [
      {
        side: "BUY",
        purpose: "CONSERVATIVE_BUY",
        lifecycle: "production submission, acknowledgement, terminal fill",
      },
      {
        side: "SELL",
        purpose: "CONSERVATIVE_SELL",
        lifecycle: "production recovery submission, acknowledgement, terminal fill",
      },
    ],
    expectedAccounting: {
      independentOracle: "net SELL quote proceeds after actual simulated quote commission minus canonical BUY quote cost",
      minimumProfit: "independently calculated net profit must be at least 0.05 USDT",
      fillIdentity: "completion fact references both canonical BUY and SELL fill IDs",
      residualDust: "0.1 ADA is retained as free inventory with EXCHANGE_CONSTRAINED_DUST / MIN_NOTIONAL disposition",
    },
    expectedSideEffects: {
      liveExchangeAccess: false,
      simulatedCommittedFillFactCount: 2,
      simulatedCommittedCompletionFactCount: 1,
      activeQuantityAfterCompletion: "0",
      freeQuantityAfterCompletion: "0.1",
      projectedCompletedCycleCountFromFreshProjection: 1,
    },
    invariants: [
      "The scenario calls production Harvester composition and user-data event entry points; it does not inject fills directly into Portfolio accounting.",
      "The simulated broker is the only replaced external order-submission boundary.",
      "Execution-fill facts are persisted before production accounting commits.",
      "Recovery-cycle completion is decided by the production Portfolio workflow and persisted by recordRecoveryCycleCompleted.",
      "The production bootstrap user-data handler performs the follow-up evaluateLatest call for reevaluate:true; the scenario does not inject inventoryDisposition into completion.",
      "A fresh projection is built from persisted fact records rather than the in-memory projection used during execution.",
      "No scenario-specific implementation is placed in src/infrastructure/scenario-runner.",
    ],
    relatedRequirements: [],
    relatedCriticalBehaviors: [],
    relatedSourceFiles: [
      "src/bootstrap/harvester-trading-engine-composition.js",
      "src/use-cases/conservative-trading-engine.js",
      "src/use-cases/order-event-workflow.js",
      "src/use-cases/create-portfolio-workflow.js",
      "src/use-cases/record-execution-fill.js",
      "src/use-cases/record-recovery-cycle-completed.js",
      "src/infrastructure/operational-state/project-harvester.js",
    ],
    relatedExistingTests: [
      {
        path: "test/scenarios/conservative/sell/ada-full-cycle-dsr.scenario.test.js",
        name: "CON-SELL-002: DSR executes the full ADA recovery cycle through production Harvester composition and fresh projection of simulated committed facts",
      },
    ],
    coverageStatus: "TEST-MAPPED",
    coverageReason: "The DSR acceptance test and configured targeted test pass; scenario CLI evidence paths are package-relative and the full scenario CLI must pass before this is marked VERIFIED.",
  }),
 ]
