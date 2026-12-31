import { testFile } from "../../../scenario-support/mixed-sell-planning-core-factory.js"
export { testFile }
export {
  createMixedSellFillAllocationScenario,
  createSellPlanScenario,
  mixedSellFillTestFile,
  mixedSellFillTestTitle,
  commonInput,
} from "../../../scenario-support/mixed-sell-planning-core-factory.js"

export function createSpotAllocationScenario({
  id,
  name,
  input,
  expected,
  subcases,
}) {
  const title = `${id}: ${name}`
  return {
    id,
    family: "RS-003",
    name,
    priority: "P0",
    authority: ["apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md#4-recovery-and-legacy-inventory", "issue-1780: RS-003 verified Spot custody and shared Portfolio allocation"],
    layer: "DOMAIN",
    configFields: ["RS_PAIR.sellQuantity", "RS_PAIR.legacyPosition.quantity"],
    covers: {
      rules: ["RS_SELL_VERIFIED_UNRESERVED_QUANTITY", "RS_CUSTODY_CONSERVATION"],
      decisions: ["RS_ACCOUNT_ALLOCATION"],
      states: [],
      transitions: [],
      invariants: ["RS_CUSTODY_CONSERVATION", "RS_QUANTITY_CONSERVATION"],
    },
    given: { input },
    when: [{
      type: "calculate-verified-legacy-spot-allocation",
      inputKey: "input",
      saveAs: "allocations",
    }],
    then: expected,
    mustNot: [
      "treat the wallet balance as RS-owned legacy inventory without operator authorization",
      "count a Portfolio Position as additional legacy Spot inventory",
      "ignore a Position because it belongs to another strategy or market sharing the same base asset",
      "allocate more than the remaining operator-authorized legacy quantity",
      "use floating-point arithmetic for base-asset quantity aggregation",
    ],
    subcases,
    implementation: [
      "apps/harvester/src/strategies/legacy-position-reducer/domain/legacy-spot-allocation.js",
    ],
    test: {
      file: testFile,
      title,
    },
    status: "TEST-MAPPED",
    evidence: null,
  }
}

const spotAllocationBaseInput = Object.freeze({
  acquisitions: [{
    symbol: "ZROUSDT",
    quoteCode: "USDT",
    tradeId: "rs-spot-boundary-recovery-buy",
    positionId: "rs-spot-boundary-recovery-position",
    strategy: "RS",
    quantity: "1",
    quoteQuantity: "10",
  }],
  legacyPositions: [{
    symbol: "ZROUSDT",
    quoteCode: "USDT",
    originalQuantity: "0.01",
    remainingQuantity: "0.01",
  }],
})

export const spotAllocationCases = [
  {
    id: "below",
    suffix: "A",
    input: {
      ...spotAllocationBaseInput,
      spotFreeQuantity: "1.005",
    },
    expected: [{
      assetId: "binance:ZRO",
      amount: "0.005",
    }],
  },
  {
    id: "equal",
    suffix: "B",
    input: {
      ...spotAllocationBaseInput,
      spotFreeQuantity: "1.01",
    },
    expected: [{
      assetId: "binance:ZRO",
      amount: "0.01",
    }],
  },
  {
    id: "above",
    suffix: "C",
    input: {
      ...spotAllocationBaseInput,
      spotFreeQuantity: "1.02",
    },
    expected: [{
      assetId: "binance:ZRO",
      amount: "0.01",
    }],
  },
]

export const spotBoundaryTitle = "RS-003-004: verified Spot availability below, equal to, and above the required legacy slice is capped exactly"

export function createReservationScenario({ id, name, input, expected, subcases }) {
  const title = `${id}: ${name}`
  return {
    id,
    family: "RS-003",
    name,
    priority: "P0",
    authority: [
      "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md#4-recovery-and-legacy-inventory",
      "issue-1780: RS-003 account-wide SELL reservations and shared base commitments",
    ],
    layer: "DOMAIN",
    configFields: ["RS_PAIR.sellQuantity", "RS_PAIR.legacyPosition.quantity"],
    covers: {
      rules: ["RS_ACCOUNT_BASE_RESERVATION", "RS_SELL_VERIFIED_UNRESERVED_QUANTITY"],
      decisions: ["RS_ACCOUNT_ALLOCATION"],
      states: [],
      transitions: [],
      invariants: ["RS_RESERVATION_CONSERVATION", "RS_CUSTODY_CONSERVATION"],
    },
    given: { input },
    when: [{
      type: "calculate-same-cross-market-sell-reservation",
      inputKey: "input",
      saveAs: "allocation",
    }],
    then: expected,
    mustNot: [
      "subtract a reservation already reflected in the AccountSnapshot more than once",
      "ignore a SELL reservation because it belongs to another market or strategy",
      "allow a new SELL to consume base quantity already reserved by an existing order",
      "treat account-wide Portfolio quantity as Legacy Position Reducer-owned active inventory",
    ],
    subcases,
    implementation: [
      "apps/harvester/src/use-cases/strategy-order-commitments.js",
      "apps/harvester/src/domain/orders/allocate-order-commitments.js",
      "apps/harvester/src/domain/account/calculate-account-snapshot-baselines.js",
      "apps/harvester/src/domain/account/account-snapshot.js",
    ],
    test: {
      file: testFile,
      title,
    },
    status: "TEST-MAPPED",
    evidence: null,
  }
}

export const reservationCases = [
  {
    id: "same-market-rs",
    subcaseId: "A",
    reservationId: "rs-same-market-sell",
    reservationMarketSymbol: "ZROUSDT",
    reservationOwner: "RS",
    snapshotIncludesReservation: true,
    freeBaseBalance: "2",
    lockedBaseBalance: "0.5",
    expectedRemainingBaseBalance: "1.49",
    expectedRemainingActiveBase: "0",
    expectedFailure: "Strategy SELL quantity exceeds Harvester-owned active inventory after commitments",
  },
  {
    id: "same-market-cg",
    subcaseId: "B",
    reservationId: "cg-same-market-sell",
    reservationMarketSymbol: "ZROUSDT",
    reservationOwner: "CG",
    snapshotIncludesReservation: true,
    freeBaseBalance: "0.51",
    lockedBaseBalance: "0.5",
    expectedRemainingBaseBalance: "0",
    expectedRemainingActiveBase: "0.5",
    expectedFailure: "Strategy SELL quantity exceeds available free base balance after commitments",
  },
  {
    id: "cross-market-cg",
    subcaseId: "C",
    reservationId: "cg-cross-market-sell",
    reservationMarketSymbol: "ZROFDUSD",
    reservationOwner: "CG",
    snapshotIncludesReservation: false,
    freeBaseBalance: "1.01",
    lockedBaseBalance: "0",
    expectedRemainingBaseBalance: "0",
    expectedRemainingActiveBase: "0.5",
    expectedFailure: "Strategy SELL quantity exceeds available free base balance after commitments",
  },
]

export const reservationTestFile = "apps/harvester/test/scenarios/legacy-position-reducer/mixed-sell-planning.scenario.test.js"
export const reservationTestTitles = {
  "same-market-rs": "RS-003-007-A: a same-market RS reservation reduces owned active SELL inventory exactly once",
  "same-market-cg": "RS-003-007-B: a same-market CG reservation reduces shared account base availability",
  "cross-market-cg": "RS-003-007-C: a cross-market CG reservation reduces shared base availability after the account snapshot",
}


const accountWideReservationTitle = "RS-003-006: account-wide SELL reservations across markets are summed and snapshot commitments are not double-counted"
const accountWideReservationExpected = {
  atLimit: {
    ok: true,
    executableActions: [{
      side: "SELL",
      quantity: "0.26",
    }],
    remainingBaseBalance: "0",
    remainingActiveBase: "0.75",
  },
  overLimit: {
    ok: false,
    reason: "Strategy SELL quantity exceeds available free base balance after commitments",
  },
}
const accountWideReservationSubcases = [{
  id: "RS-003-006-A",
  description: "sum remaining SELL quantities from all active orders across two other markets and preserve the snapshot baseline exactly once",
  status: "TEST-MAPPED",
  test: {
    file: testFile,
    title: accountWideReservationTitle,
  },
  evidence: null,
}]
const accountWideReservationMustNot = [
  "subtract a reservation already reflected in the AccountSnapshot more than once",
  "ignore active SELL commitments from another market or strategy sharing the same base asset",
  "allow a new SELL to consume base quantity already reserved by existing orders",
]
const accountWideReservationImplementation = [
  "apps/harvester/src/use-cases/strategy-order-commitments.js",
  "apps/harvester/src/domain/orders/allocate-order-commitments.js",
  "apps/harvester/src/domain/account/calculate-account-snapshot-baselines.js",
  "apps/harvester/src/domain/account/account-snapshot.js",
]

export function createAccountWideReservationScenario() {
  return {
    id: "RS-003-006",
    family: "RS-003",
    name: "account-wide active SELL reservations and shared base commitments are respected",
    priority: "P0",
    authority: [
      "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md#4-recovery-and-legacy-inventory",
      "issue-1780: RS-003 account-wide active SELL commitments",
    ],
    layer: "DOMAIN",
    configFields: ["RS_PAIR.sellQuantity", "RS_PAIR.legacyPosition.quantity"],
    covers: {
      rules: ["RS_ACCOUNT_BASE_RESERVATION", "RS_SELL_VERIFIED_UNRESERVED_QUANTITY"],
      decisions: ["RS_ACCOUNT_ALLOCATION"],
      states: [],
      transitions: [],
      invariants: ["RS_RESERVATION_CONSERVATION", "RS_CUSTODY_CONSERVATION"],
    },
    given: { input: {} },
    when: [{
      type: "calculate-account-wide-sell-reservation",
      inputKey: "input",
      saveAs: "allocation",
    }],
    then: accountWideReservationExpected,
    mustNot: accountWideReservationMustNot,
    subcases: accountWideReservationSubcases,
    implementation: accountWideReservationImplementation,
    test: {
      file: testFile,
      title: accountWideReservationTitle,
    },
    status: "TEST-MAPPED",
    evidence: null,
  }
}


const concurrentReservationTestTitle = "RS-003-009: registered post-snapshot SELL reservation reduces shared base availability exactly once"
const concurrentReservationExpected = {
  atLimit: {
    ok: true,
    executableActions: [{
      side: "SELL",
      quantity: "0.26",
    }],
    remainingBaseBalance: "0",
    remainingActiveBase: "0.75",
  },
  overLimit: {
    ok: false,
    reason: "Strategy SELL quantity exceeds available free base balance after commitments",
  },
}
const concurrentReservationScenarioRecord = {
  id: "RS-003-009",
  family: "RS-003",
  name: "account commitments after the snapshot and exact TradingRules quantity boundaries remain fail-closed",
  priority: "P0",
  authority: [
    "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md#11-concurrent-strategies-and-external-orders",
    "issue-1780: RS-003 concurrent account commitment change between snapshot and allocation",
  ],
  layer: "DOMAIN",
  configFields: ["RS_PAIR.sellQuantity", "RS_PAIR.legacyPosition.quantity"],
  covers: {
    rules: ["RS_ACCOUNT_BASE_RESERVATION", "RS_SELL_VERIFIED_UNRESERVED_QUANTITY"],
    decisions: ["RS_ACCOUNT_ALLOCATION"],
    states: [],
    transitions: [],
    invariants: ["RS_RESERVATION_CONSERVATION", "RS_CUSTODY_CONSERVATION"],
  },
  given: {
    snapshot: {
      portfolioBaseQuantity: "1.5",
      legacySpotQuantity: "0.01",
      committedBaseBalance: "0.75",
      freeBaseBalance: "0.76",
      lockedBaseBalance: "0.75",
    },
    postSnapshotOrder: {
      market: "ZROFDUSD",
      strategy: "CG",
      remainingBaseQuantity: "0.5",
    },
  },
  when: [{
    type: "calculate-post-snapshot-sell-reservation",
    saveAs: "allocation",
  }],
  then: concurrentReservationExpected,
  mustNot: [
    "ignore a same-base SELL order registered after the account snapshot",
    "subtract snapshot-resident commitments a second time",
    "attribute the cross-market CG commitment to RS-owned active inventory",
    "allow a SELL above the free base remaining after the post-snapshot commitment",
  ],
  subcases: [{
    id: "RS-003-009-A",
    description: "tiny exact decimal quantities represented in exponent notation retain exact quantity-step alignment and profitability price rounding",
    status: "TEST-MAPPED",
    test: {
      file: "apps/harvester/test/scenarios/legacy-position-reducer/mixed-sell-planning/rs-003-012-exact-exponent-notation-quantity-and-price-increments/execution.test.js",
      title: "RS-003-012 executes the exponent-notation TradingRules boundary through HSR",
    },
    evidence: null,
  }, {
    id: "RS-003-009-B",
    description: "a cross-market CG SELL commitment registered after the snapshot reduces free base by its exact remaining quantity",
    status: "TEST-MAPPED",
    test: {
      file: testFile,
      title: concurrentReservationTestTitle,
    },
    evidence: null,
  }],
  implementation: [
    "apps/harvester/src/use-cases/strategy-order-commitments.js",
    "apps/harvester/src/domain/orders/allocate-order-commitments.js",
    "apps/harvester/src/domain/account/calculate-account-snapshot-baselines.js",
    "apps/harvester/src/domain/account/account-snapshot.js",
  ],
  test: {
    file: testFile,
    title: concurrentReservationTestTitle,
  },
  status: "TEST-MAPPED",
  evidence: null,
}

export function createConcurrentReservationScenario() {
  return concurrentReservationScenarioRecord
}


const exchangeFilterScenario = {
  id: "RS-003-010",
  family: "RS-003",
  name: "a SELL violating a supported exchange filter is blocked without quantity or price adjustment",
  priority: "P0",
  authority: [
    "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md",
    "issue-1780: RS-003 exchange-filter fail-closed behavior",
  ],
  layer: "DOMAIN",
  configFields: ["RS_PAIR.minProfit", "RS_PAIR.fees.makerRate", "RS_PAIR.fees.takerRate"],
  covers: {
    rules: ["RS_SELL_SUPPORTED_EXCHANGE_FILTERS_MUST_PASS"],
    decisions: ["RS_SELL_PLAN"],
    states: ["ACCUMULATING"],
    transitions: [],
    invariants: ["RS_STOP_INVESTMENT_ONLY"],
  },
  given: {
    input: {
      candidate: {
      recoveryQuantity: "1",
      recoveryCostBasis: "10",
      minProfit: "0.01",
    },
    tradingRules: {
      minNotional: "20",
      priceIncrement: "0.01",
      quantityIncrement: "0.01",
      minQuantity: "0.01",
    },
    },
  },
  when: [{
    type: "evaluate-exchange-filter-block",
    inputKey: "input",
    saveAs: "decision",
  }],
  then: {
    outcome: "BLOCK",
    stopStatus: "STOPPED",
    orderIntent: null,
    filterViolation: "MIN_NOTIONAL",
  },
  mustNot: [
    "adjust or split a candidate SELL to satisfy an exchange filter",
    "return an executable order intent after a supported filter violation",
    "clear the global sticky STOP automatically",
  ],
  subcases: [{
    id: "RS-003-010-A",
    description: "the candidate order notional below the supported minimum blocks and latches STOP",
    status: "TEST-MAPPED",
    test: {
      file: "apps/harvester/test/scenarios/legacy-position-reducer/mixed-sell-planning.scenario.test.js",
      title: "RS-003-010-A: a supported MIN_NOTIONAL violation blocks SELL without adjustment",
    },
    evidence: null,
  }],
  implementation: [
    "apps/harvester/src/strategies/legacy-position-reducer/domain/evaluate-sell-decision.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/mixed-sell-planning.scenario.test.js",
    title: "RS-003-010-A: a supported MIN_NOTIONAL violation blocks SELL without adjustment",
  },
  status: "TEST-MAPPED",
  evidence: null,
}


const missingFilterScenario = {
  id: "RS-003-011",
  family: "RS-003",
  name: "missing required TradingRules metadata fails closed and latches STOP",
  priority: "P0",
  authority: [
    "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md",
    "issue-1780: RS-003 missing exchange-filter metadata",
  ],
  layer: "DOMAIN",
  configFields: ["RS_PAIR.minProfit", "RS_PAIR.fees.makerRate", "RS_PAIR.fees.takerRate"],
  covers: {
    rules: ["RS_SELL_REQUIRED_TRADING_RULES_METADATA_REQUIRED"],
    decisions: ["RS_SELL_PLAN"],
    states: ["ACCUMULATING"],
    transitions: [],
    invariants: ["RS_STOP_INVESTMENT_ONLY"],
  },
  given: {
    input: {
      candidate: {
      recoveryQuantity: "1",
      recoveryCostBasis: "10",
      minProfit: "0.01",
    },
    tradingRules: {
      missingFilter: "MIN_NOTIONAL",
      priceIncrement: "0.01",
      quantityIncrement: "0.01",
      minQuantity: "0.01",
    },
    },
  },
  when: [{
    type: "evaluate-missing-required-filter",
    inputKey: "input",
    saveAs: "decision",
  }],
  then: {
    outcome: "BLOCK",
    stopStatus: "STOPPED",
    orderIntent: null,
    filterViolation: "MIN_NOTIONAL",
  },
  mustNot: [
    "assume a missing required filter has a permissive or zero value",
    "return an executable order intent without all required exchange constraints",
    "clear the global sticky STOP automatically",
  ],
  subcases: [{
    id: "RS-003-011-A",
    description: "missing required MIN_NOTIONAL metadata blocks SELL and latches STOP",
    status: "TEST-MAPPED",
    test: {
      file: "apps/harvester/test/scenarios/legacy-position-reducer/mixed-sell-planning.scenario.test.js",
      title: "RS-003-011-A: missing required MIN_NOTIONAL metadata blocks SELL",
    },
    evidence: null,
  }],
  implementation: [
    "apps/harvester/src/strategies/legacy-position-reducer/domain/evaluate-sell-decision.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/mixed-sell-planning.scenario.test.js",
    title: "RS-003-011-A: missing required MIN_NOTIONAL metadata blocks SELL",
  },
  status: "TEST-MAPPED",
  evidence: null,
}


export function createExchangeFilterScenario() {
  return exchangeFilterScenario
}

export function createMissingFilterScenario() {
  return missingFilterScenario
}

const DSR_INPUT_SCHEMA = Object.freeze({
  type: "object",
  required: [],
  properties: Object.freeze({}),
  additionalProperties: false,
})

export function withHsrExecution(definition) {
  return {
    ...definition,
    inputSchema: DSR_INPUT_SCHEMA,
    input: Object.freeze({}),
    execution: { executorId: "legacy-position-reducer.mixed-sell-planning" },
    executable: definition.status !== "BLOCKED" && definition.status !== "UNSUPPORTED",
    executionStatus: definition.status === "BLOCKED" || definition.status === "UNSUPPORTED"
      ? "BLOCKED"
      : "EXECUTABLE",
    readinessReasons: Object.freeze(
      definition.status === "BLOCKED" || definition.status === "UNSUPPORTED"
        ? ["This scenario is not approved for DSR execution."]
        : [],
    ),
  }
}
