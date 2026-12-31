import { defineScenario } from "../../../shared/define-scenario.js"
import { simpleCyclePairConfig } from "./fixture.js"
import tokenSpecifications from "../../../../../token-specification.json" with { type: "json" }
import { createSimpleCycleScenarioInput } from "./financial-oracle.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/buy-sell-buy/production-simple-cycle/execution.test.js"
const testTitle = "RS-005-016 executes the configured Legacy Position Reducer BUY-to-SELL-to-next-BUY production cycle through user-data event reconciliation"

const pairConfig = simpleCyclePairConfig
const marketSpecification = tokenSpecifications.ARB.markets.ARBUSDT
const priceTickSize = `0.${"0".repeat(marketSpecification.pricePrecision - 1)}1`
const quantityStepSize = `0.${"0".repeat(marketSpecification.quantityPrecision - 1)}1`
const simpleCycleInput = createSimpleCycleScenarioInput({
  pairConfig,
  priceTickSize,
  quantityStepSize,
})

const simpleCycleInputSchema = Object.freeze({
  type: "object",
  required: ["initialBuyPrice", "sellMarketPrice", "sellExecutionPrice"],
  properties: Object.freeze({
    initialBuyPrice: Object.freeze({ type: "string" }),
    sellMarketPrice: Object.freeze({ type: "string" }),
    sellExecutionPrice: Object.freeze({ type: "string" }),
  }),
  additionalProperties: false,
})

export const legacyPositionReducerSimpleCycleScenario = defineScenario({
  id: "RS-005-016",
  family: "RS-005",
  name: "the production Legacy Position Reducer runtime completes one test-fixture BUY-to-SELL-to-next-BUY cycle",
  priority: "P0",
  authority: [
    "apps/harvester/docs/strategies/lpr/legacy-position-reducer-scenario-testing.md#rs-005--one-sell-lifecycle-per-recovery-cycle-p0",
    "issue-1780: owner-required full simple-cycle application proof",
  ],
  layer: "APPLICATION",
  configFields: [
    "RS_PAIR.orderQuantity",
    "RS_PAIR.sellQuantity",
    "RS_PAIR.investment",
    "RS_PAIR.minProfit",
    "RS_PAIR.legacyPosition.invested",
    "RS_PAIR.legacyPosition.quantity",
    "RS_MARKET.pricePrecision",
    "RS_MARKET.quantityPrecision",
  ],
  covers: {
    rules: [
      "RS_BUY_CONFIRMED_FILL_ONLY",
      "RS_BUY_ACTUAL_QUOTE_COST",
      "RS_SELL_ADDITIVE_LEGACY_SLICE",
      "RS_SELL_VERIFIED_UNRESERVED_QUANTITY",
      "RS_SELL_ONE_LIFECYCLE_PER_CYCLE",
      "RS_SELL_PROFITABLE_LIMIT_RESTS_BELOW_MARKET",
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
    states: ["ACCUMULATING", "SELL_SUBMITTED", "CLOSED"],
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
    type: "execute-real-production-lpr-simple-cycle",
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
    restingSellSubmittedBelowMarket: true,
    sellLimitPriceMatchesProfitablePlan: true,
  },
  mustNot: [
    "replace the production BUY or SELL policy with a synthetic decision",
    "submit a SELL before the real profitability planner and exchange filters allow it",
    "suppress an eligible profitable SELL solely because the current market is below its profitable limit target",
    "submit more than one SELL in the same recovery cycle",
    "release the SELL reservation before durable mixed accounting commits",
    "start the next BUY cycle before the prior SELL is terminally reconciled and closed",
    "connect to an exchange or place a LIVE/TESTNET order",
    "import operator-maintained market quantities or legacy basis into this behavior fixture",
    "manually dispatch a follow-up transition after a Fill to manufacture a recovery SELL or next BUY",
  ],
  subcases: [{
    id: "RS-005-016-A",
    description: "the real runtime BUY policy, SELL policy, durable submitter, mixed SELL accounting and next-cycle BUY compose into one offline simple cycle using a deterministic test-owned strategy fixture",
    status: "TEST-MAPPED",
    test: {
      file: testFile,
      title: testTitle,
    },
    evidence: null,
  }, {
    id: "RS-005-016-B",
    description: "a confirmed BUY-fill event submits the profitable resting SELL at the independently calculated combined-cycle floor while market remains one price tick below it, without waiting for a later market tick or weakening profitability",
    status: "TEST-MAPPED",
    test: {
      file: testFile,
      title: testTitle,
    },
    evidence: null,
  }],
  implementation: [
    "apps/harvester/test/scenarios/legacy-position-reducer/executors/production-simple-cycle.js",
    "apps/harvester/src/strategies/legacy-position-reducer/bootstrap/runtime-dispatch.js",
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-runtime-evaluator.js",
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-transition-evaluator.js",
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-order-submitter.js",
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js",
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
  execution: { executorId: "legacy-position-reducer.production-simple-cycle" },
})
