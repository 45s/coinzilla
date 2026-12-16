import { defineScenario } from "../../../shared/define-scenario.js"

const DSR_INPUT_SCHEMA = Object.freeze({
  type: "object",
  required: [],
  properties: Object.freeze({}),
  additionalProperties: false,
})


const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/shared-account-quote-reservation/cross-market-commitment/execution.test.js"
const testTitle = "RS-008-018 executes shared CG/LPR account quote reservation through HSR"

export const recoverySellerSharedQuoteReservationScenario = defineScenario({
  id: "RS-008-018",
  family: "RS-008",
  name: "an RS-owned BUY commitment reduces shared account quote available to CG on another market",
  priority: "P0",
  authority: [
    "apps/harvester/docs/domain/recovery-seller-scenario-testing.md#rs-008--cg-rs-shared-account-resources-and-concurrency-p0",
    "issue-1780: RS-008 shared quote availability across CG/RS concurrent intents",
  ],
  layer: "APPLICATION",
  configFields: [],
  covers: {
      rules: [
        "RS_ACCOUNT_QUOTE_RESERVATION",
        "RS_BUY_BUDGET_LIMIT",
        "RS_STRATEGY_OWNERSHIP_ISOLATION",
        "RS_NO_CROSS_SUBSIDY",
      ],
      decisions: [
        "RS_ACCOUNT_ALLOCATION",
        "RS_BUY_ELIGIBILITY",
      ],
      states: [
        "ACCUMULATING",
      ],
      transitions: [
      ],
      invariants: [
        "RS_STABLE_OWNERSHIP",
        "RS_RESERVATION_CONSERVATION",
        "RS_NO_CROSS_SUBSIDY",
        "RS_CUSTODY_CONSERVATION",
      ],
    },
  given: {
    input: {
      quoteFreeBalance: "150",
      rsMarketSymbol: "DOGEUSDT",
      rsBuyQuoteCommitment: "100",
      cgMarketSymbol: "SOLUSDT",
      cgBuyQuoteRequirement: "100",
    },
  },
  when: [{
    type: "evaluate-cg-buy-with-rs-quote-commitment",
    inputKey: "input",
  }],
  then: {
    waitingForAvailableQuoteBalance: true,
    deferredReason: "INSUFFICIENT_QUOTE_BALANCE",
    submittedCgBuyOrders: 0,
  },
  mustNot: [
    "double-spend quote reserved by the RS-owned BUY",
    "transfer the RS order ownership or Position attribution to CG",
    "submit a CG BUY when the account-wide free quote is insufficient",
    "connect to a broker or exchange",
  ],
  subcases: [
    {
      id: "RS-008-018-A",
      description: "an existing RS-owned BUY commitment on DOGEUSDT leaves insufficient account quote for a new CG BUY on SOLUSDT",
      status: "TEST-MAPPED",
      test: {
        file: testFile,
        title: testTitle,
      },
      evidence: null,
    },
    {
      id: "RS-008-018-B",
      description: "concurrent same-market CG and RS BUY fills update independent strategy-owned Positions in the same account Portfolio",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/shared-account-quote-reservation/rs-008-021-same-market-strategy-owned-positions-remain-independent/execution.test.js",
        title: "RS-008-021 executes same-market CG/LPR Position ownership isolation through HSR",
      },
      evidence: null,
    },
    {
      id: "RS-008-018-C",
      description: "aggregate CG and RS quote commitments defer a further BUY that would exceed shared account free quote",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/shared-account-quote-reservation/rs-008-019-aggregate-quote-commitments-defer-another-buy/execution.test.js",
        title: "RS-008-019 executes its shared CG/LPR account reservation contract through HSR",
      },
      evidence: null,
    },
    {
      id: "RS-008-018-D",
      description: "aggregate CG and RS SELL commitments prevent overselling shared account base inventory",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/shared-account-quote-reservation/rs-008-020-aggregate-sell-commitments-prevent-oversell/execution.test.js",
        title: "RS-008-020 executes its shared CG/LPR account reservation contract through HSR",
      },
      evidence: null,
    },
    {
      id: "RS-008-018-E",
      description: "concurrent CG BUY evaluations on different markets serialize against an existing RS quote reservation so the account cannot double-spend",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/shared-account-quote-reservation/rs-008-022-concurrent-cg-buy-intents-serialize-with-rs-quote/execution.test.js",
        title: "RS-008-022 executes its shared CG/LPR account reservation contract through HSR",
      },
      evidence: null,
    },
    {
      id: "RS-008-018-F",
      description: "the real Conservative engine rejects a CG SELL when an existing RS-owned SELL reservation exhausts shared free base",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/shared-account-quote-reservation/rs-008-023-cg-sell-is-blocked-by-rs-base-reservation/execution.test.js",
        title: "RS-008-023 executes its shared CG/LPR account reservation contract through HSR",
      },
      evidence: null,
    },
  ],
  implementation: [
    "apps/harvester/src/strategies/coin-grabber/conservative/use-cases/create-engine-public-api.js",
    "apps/harvester/src/domain/orders/order-registry.js",
  ],
  test: {
    file: testFile,
    title: testTitle,
  },
  status: "TEST-MAPPED",
  evidence: null,
  inputSchema: DSR_INPUT_SCHEMA,
  input: Object.freeze({}),
  execution: { executorId: "recovery-seller.shared-account-quote-reservation" },
  executable: true,
  executionStatus: "EXECUTABLE",
  readinessReasons: Object.freeze([]),
})
