import { defineScenario } from "../../../shared/define-scenario.js"
import { CONSERVATIVE_SCENARIO_DEFAULTS } from "../../registry/defaults.js"

export const scenario = defineScenario({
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
        purpose: "RECOVERY_SELL",
        lifecycle: "production recovery submission, acknowledgement, terminal fill",
      },
    ],
    expectedAccounting: {
      independentOracle: "net SELL quote proceeds after actual simulated quote commission minus canonical BUY quote cost",
      minimumProfit: "independently calculated net profit must be at least 0.05 USDT",
      fillIdentity: "completion fact references both canonical BUY and SELL fill IDs",
      residualDust: "0.1 ADA is retained as free inventory with EXCHANGE_CONSTRAINED_DUST / MIN_NOTIONAL disposition",
    },
    then: {
      buySubmissionCount: 1,
      sellSubmissionCount: 1,
      recoverySellStrategyId: "CG_coinGrabber",
      recoverySellPurpose: "RECOVERY_SELL",
      recoverySellHasPositionOwnership: true,
      recoverySellHasLprCycleId: false,
      simulatedCommittedFillFactCount: 2,
      simulatedCommittedCompletionFactCount: 1,
      projectedCompletedCycleCountFromFreshProjection: 1,
      activeQuantityAfterCompletion: "0",
      freeQuantityAfterCompletion: "0.1",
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
      "src/strategies/coin-grabber/conservative/use-cases/create-engine-public-api.js",
      "src/use-cases/order-event-workflow.js",
      "src/use-cases/create-portfolio-workflow.js",
      "src/use-cases/record-execution-fill.js",
      "src/strategies/coin-grabber/conservative/use-cases/record-recovery-cycle-completed.js",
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
  })
