import { StrategyId } from "../../../../../src/shared/domain/strategy-ids.js"
import { createLegacyPositionReducerCycleState } from "../../../../../src/strategies/legacy-position-reducer/domain/cycle-state.js"
import { defineScenario } from "../../../shared/define-scenario.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/stop-admission/investment-only-stop/execution.test.js"
const testTitle = "RS-009-001: sticky STOP blocks BUY spending while preserving reconciliation and eligible first SELL"
const scenarioTest = {
  file: testFile,
  title: testTitle,
}
const cycleState = createLegacyPositionReducerCycleState({
  cycleId: "rs-cycle-stop-1",
  positionId: "rs-position-stop-1",
})
const marketMetadata = {
  market: {
    id: "binance:DOGEUSDT",
    venue: "binance",
    symbol: "DOGEUSDT",
  },
  orderType: "LIMIT_MAKER",
  supportedOrderTypes: ["LIMIT_MAKER", "LIMIT"],
  tradingRules: {
    market: {
      id: "binance:DOGEUSDT",
      venue: "binance",
    },
    constraints: [
      {
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: {
          amount: "0.01",
        },
      },
      {
        type: "QUANTITY_INCREMENT",
        status: "SUPPORTED",
        value: {
          amount: "0.01",
        },
      },
      {
        type: "MIN_QUANTITY",
        status: "SUPPORTED",
        value: {
          amount: "0.01",
        },
      },
      {
        type: "MIN_NOTIONAL",
        status: "SUPPORTED",
        value: {
          amount: "5",
        },
      },
    ],
  },
}

function createBuyInput({ activeOrders = [], reconciliationComplete = true } = {}) {
  return {
    marketPrice: {
      symbol: "DOGEUSDT",
      price: "10.02",
    },
    pairConfig: {
      orderQuantity: "1",
      priceStepPercent: "0.05",
      investmentLimit: "100",
    },
    marketMetadata,
    activeOrders,
    cycleState,
    strategyStopped: false,
    marketPaused: false,
    reconciliationComplete,
    cumulativeNetSellProceeds: "0",
    pendingBuyCommitment: "0",
  }
}

function createOwnedUnknownBuyOrder() {
  return {
    market: {
      symbol: "DOGEUSDT",
    },
    side: "BUY",
    status: "UNKNOWN",
    clientOrderId: "rs-stop-unknown-buy",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      purpose: "RECOVERY_BUY",
      positionId: "rs-position-stop-1",
      cycleId: "rs-cycle-stop-1",
    },
  }
}

export const legacyPositionReducerStopAdmissionScenario = defineScenario({
  id: "RS-009-001",
  family: "RS-009",
  name: "sticky STOP blocks new BUY spending but preserves existing-order reconciliation and an eligible first SELL",
  priority: "P0",
  authority: [
    "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md",
    "issue-1780: owner-approved investment-only STOP contract",
  ],
  layer: "DOMAIN",
  configFields: [],
  covers: {
    rules: [
      "RS_STOP_BLOCKS_NEW_BUY_SPENDING",
      "RS_RECONCILIATION_CONTINUES",
    ],
    decisions: [
      "RS_BUY_ELIGIBILITY",
      "RS_SELL_ELIGIBILITY",
      "RS_STOP_GATE",
    ],
    states: ["ACCUMULATING"],
    transitions: [],
    invariants: [
      "RS_STOP_INVESTMENT_ONLY",
      "RS_RECONCILIATION_CONTINUES",
      "RS_ONE_SELL_PER_CYCLE",
    ],
  },
  given: {
    stopDecision: {
      explanation: "An earlier terminal SELL outcome requires operator review and reconciliation.",
    },
    buyInput: createBuyInput(),
    reconciliationInput: createBuyInput({
      activeOrders: [createOwnedUnknownBuyOrder()],
      reconciliationComplete: false,
    }),
    sellInput: {
      pairConfig: {
        minProfit: 0.01,
        fees: Object.freeze({
  makerRate: "0",
  takerRate: "0.00075",
}),
      },
      marketMetadata,
      cycleState,
      planInput: {
        recoveryQuantity: "1",
        configuredLegacyQuantity: "0.01",
        legacyRemainingQuantity: "0",
        verifiedUnreservedLegacyQuantity: "0",
        recoveryCostBasis: "10",
        legacyAverageCost: "0",
        minProfit: "0.01",
        thirdAssetFeeQuoteValue: "0",
      },
    },
  },
  when: [
    {
      type: "latch-stop",
      inputKey: "stopDecision",
      saveAs: "stopState",
    },
    {
      type: "evaluate-new-buy",
      inputKey: "buyInput",
      saveAs: "buyResult",
    },
    {
      type: "reconcile-existing-order",
      inputKey: "reconciliationInput",
      saveAs: "reconciliationResult",
    },
    {
      type: "evaluate-first-sell",
      inputKey: "sellInput",
      saveAs: "sellResult",
    },
  ],
  then: {
    stopStatus: "STOPPED",
    buyOutcome: "BLOCK",
    buyAction: null,
    reconciliationOutcome: "RECONCILE",
    reconciliationOrderIdentity: {
      clientOrderId: "rs-stop-unknown-buy",
    },
    reconciliationAction: null,
    sellOutcome: "SUBMIT",
    sellIntent: {
      side: "SELL",
      type: "LIMIT_MAKER",
      price: "10.01",
      quantity: "1",
      quoteFeeRate: "0",
      baseFeeRate: "0",
      feeAsset: "QUOTE",
      reservedRole: "MAKER",
      recoveryBaseDebitQuantity: "1",
      legacyBaseDebitQuantity: "0",
      requiredNetQuoteProceeds: "10.01",
    },
    stopAfterSell: "STOPPED",
    originalStopDecisionPreserved: true,
  },
  mustNot: [
    "create a new BUY or additional quote commitment while STOP is active",
    "discard or replace the original identity of an owned UNKNOWN BUY",
    "block an otherwise-eligible first SELL solely because RS STOP is active",
    "create a second or replacement SELL for the same cycle",
    "clear STOP or implicitly resume trading after the SELL evaluation",
    "claim runtime dispatch, durable persistence, terminal fill reconciliation or administrator-resolution acceptance from this DOMAIN scenario",
  ],
  subcases: [
    {
      id: "RS-009-001-A",
      description: "a new BUY is blocked while sticky STOP is active",
      status: "TEST-MAPPED",
      test: scenarioTest,
      evidence: null,
    },
    {
      id: "RS-009-001-B",
      description: "an owned UNKNOWN BUY remains eligible for identity-preserving reconciliation",
      status: "TEST-MAPPED",
      test: scenarioTest,
      evidence: null,
    },
    {
      id: "RS-009-001-C",
      description: "an otherwise-eligible first SELL is allowed without clearing STOP",
      status: "TEST-MAPPED",
      test: scenarioTest,
      evidence: null,
    },
  ],
  implementation: [
    "apps/harvester/src/strategies/legacy-position-reducer/domain/evaluate-buy-decision.js",
    "apps/harvester/src/strategies/legacy-position-reducer/domain/evaluate-sell-decision.js",
    "apps/harvester/src/strategies/legacy-position-reducer/domain/stop-decision.js",
  ],
  test: scenarioTest,
  status: "TEST-MAPPED",
  evidence: null,
  inputSchema: Object.freeze({
    type: "object",
    required: [],
    properties: Object.freeze({}),
    additionalProperties: false,
  }),
  input: Object.freeze({}),
  execution: { executorId: "legacy-position-reducer.stop-admission" },
  executable: true,
  executionStatus: "EXECUTABLE",
  readinessReasons: Object.freeze([]),
})
