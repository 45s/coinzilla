import { defineScenario } from "../../../shared/define-scenario.js"

const testFile = "apps/harvester/test/scenarios/recovery-seller/buy-sell-buy/production-simple-cycle/execution.test.js"
const testTitle = "RS-005-016 executes the full BUY-to-SELL-to-next-BUY production cycle through user-data event reconciliation"

const simpleCycleInput = Object.freeze({
  market: "ZROUSDT",
  execution: "offline deterministic broker",
  initialBuyQuantity: "5",
  legacyQuantity: "50",
  marketPriceAtSell: "2.1",
  minProfit: "0.01",
})

const simpleCycleInputSchema = Object.freeze({
  type: "object",
  required: [
    "market",
    "execution",
    "initialBuyQuantity",
    "legacyQuantity",
    "marketPriceAtSell",
    "minProfit",
  ],
  properties: Object.freeze({
    market: Object.freeze({ type: "string" }),
    execution: Object.freeze({ type: "string" }),
    initialBuyQuantity: Object.freeze({ type: "string" }),
    legacyQuantity: Object.freeze({ type: "string" }),
    marketPriceAtSell: Object.freeze({ type: "string" }),
    minProfit: Object.freeze({ type: "string" }),
  }),
  additionalProperties: false,
})

export const recoverySellerSimpleCycleScenario = defineScenario({
  id: "RS-005-016",
  family: "RS-005",
  name: "the production RS runtime completes one simple BUY-to-SELL-to-next-BUY cycle",
  priority: "P0",
  authority: [
    "apps/harvester/docs/domain/recovery-seller-scenario-testing.md#rs-005--one-sell-lifecycle-per-recovery-cycle-p0",
    "issue-1780: owner-required full simple-cycle application proof",
  ],
  layer: "APPLICATION",
  configFields: [
    "RS_PAIR.orderQuantity",
    "RS_PAIR.sellQuantity",
    "RS_PAIR.investment",
    "RS_PAIR.minProfit",
  ],
  covers: {
    rules: [
      "RS_BUY_CONFIRMED_FILL_ONLY",
      "RS_BUY_ACTUAL_QUOTE_COST",
      "RS_SELL_ADDITIVE_LEGACY_SLICE",
      "RS_SELL_VERIFIED_UNRESERVED_QUANTITY",
      "RS_SELL_ONE_LIFECYCLE_PER_CYCLE",
      "RS_CANONICAL_FILL_EXACT_ONCE",
      "RS_MIXED_ALLOCATION_CONSERVATION",
      "RS_DUAL_PROJECTION_ATOMICITY",
    ],
    decisions: [
      "RS_BUY_ELIGIBILITY",
      "RS_SELL_ELIGIBILITY",
      "RS_SELL_PLAN",
      "RS_TERMINAL_RECONCILIATION",
    ],
    states: [
      "ACCUMULATING",
      "SELL_SUBMITTED",
      "CLOSED",
    ],
    transitions: [
      "RS_ACCUMULATING_TO_SELL_SUBMITTED",
      "RS_RECONCILED_FILLED_TO_CLOSED",
      "RS_CLOSED_TO_NEXT_ACCUMULATING_CYCLE",
    ],
    invariants: [
      "RS_STABLE_OWNERSHIP",
      "RS_QUANTITY_CONSERVATION",
      "RS_FINANCIAL_CONSERVATION",
      "RS_DUAL_PROJECTION_ATOMICITY",
      "RS_ONE_SELL_PER_CYCLE",
      "RS_RESERVATION_CONSERVATION",
      "RS_CYCLE_CLOSURE_GUARD",
    ],
  },
  given: {
    input: simpleCycleInput,
  },
  inputSchema: simpleCycleInputSchema,
  input: simpleCycleInput,
  when: [{
    type: "execute-real-production-rs-simple-cycle",
    inputKey: "input",
    saveAs: "actual",
  }],
  then: {
    initialBuySubmitted: true,
    buyFillApplied: true,
    mixedSellSubmitted: true,
    sellReservationCreated: true,
    terminalSellFillReconciled: true,
    durableMixedAccountingRecorded: true,
    priorCycleClosed: true,
    sellReservationReleased: true,
    nextBuySubmitted: true,
    nextCycleIdentityDistinct: true,
  },
  mustNot: [
    "replace the production BUY or SELL policy with a synthetic decision",
    "submit a SELL before the real profitability planner and exchange filters allow it",
    "submit more than one SELL in the same recovery cycle",
    "release the SELL reservation before durable mixed accounting commits",
    "start the next BUY cycle before the prior SELL is terminally reconciled and closed",
    "connect to an exchange or place a LIVE/TESTNET order",
    "claim that this deterministic ZROUSDT scenario reproduces the historical LINEA market facts",
  ],
  subcases: [{
    id: "RS-005-016-A",
    description: "the real runtime BUY policy, SELL policy, durable submitter, mixed SELL accounting and next-cycle BUY compose into one offline simple cycle",
    status: "TEST-MAPPED",
    test: {
      file: testFile,
      title: testTitle,
    },
    evidence: null,
  }],
  implementation: [
    "apps/harvester/test/scenarios/recovery-seller/executors/production-simple-cycle.js",
    "apps/harvester/src/bootstrap/create-recovery-seller-runtime-dispatch.js",
    "apps/harvester/src/use-cases/strategies/recovery-seller/create-recovery-seller-runtime-evaluator.js",
    "apps/harvester/src/use-cases/strategies/recovery-seller/create-recovery-seller-transition-evaluator.js",
    "apps/harvester/src/use-cases/strategies/recovery-seller/create-recovery-seller-order-submitter.js",
    "apps/harvester/src/use-cases/strategies/recovery-seller/create-recovery-seller-accounting-workflow.js",
  ],
  test: {
    file: testFile,
    title: testTitle,
  },
  status: "TEST-MAPPED",
  evidence: null,
  executable: true,
  executionStatus: "EXECUTABLE",
  readinessReasons: Object.freeze([]),
  execution: { executorId: "recovery-seller.production-simple-cycle" },
})

