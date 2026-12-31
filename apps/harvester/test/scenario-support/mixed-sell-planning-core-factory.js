export const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/mixed-sell-planning.scenario.test.js"
export const mixedSellFillTestFile = "apps/harvester/test/scenarios/legacy-position-reducer/mixed-sell-fill-allocation.scenario.test.js"
export const mixedSellFillTestTitle = "RS-003-008: one canonical SELL Fill is split exactly between recovery and legacy with quantity conservation"
const mixedSellFillInput = {
  baseAssetId: "doge-asset",
  baseAssetCode: "DOGE",
  quoteAssetId: "usdt-asset",
  quoteAssetCode: "USDT",
  venue: "binance",
  marketSymbol: "DOGEUSDT",
  clientOrderId: "rs-doge-mixed-sell-001",
  brokerOrderId: "binance-order-001",
  positionId: "rs-doge-position-001",
  cycleId: "rs-doge-cycle-001",
  tradeId: "trade-001",
  fillQuantity: "401",
  recoveryQuantity: "400",
  legacyQuantity: "1",
  price: "10",
  quoteProceeds: "4010",
  quoteCommission: "4.01",
}
const mixedSellFillExpected = {
  fillIdentityPreserved: true,
  orderOwnership: {
    strategyId: "legacy-position-reducer",
    positionId: "rs-doge-position-001",
    purpose: "RECOVERY_SELL",
    cycleId: "rs-doge-cycle-001",
  },
  recovery: {
    grossBaseQuantity: "400",
    baseDebit: "400",
    quoteProceeds: "4000",
    commissions: [{
      assetId: "usdt-asset",
      assetCode: "USDT",
      amount: "4",
    }],
  },
  legacy: {
    grossBaseQuantity: "1",
    baseDebit: "1",
    quoteProceeds: "10",
    commissions: [{
      assetId: "usdt-asset",
      assetCode: "USDT",
      amount: "0.01",
    }],
  },
  baseQuantityConserved: true,
  quoteProceedsConserved: true,
  quoteCommissionConserved: true,
}
const mixedSellFillSubcases = [{
  id: "RS-003-008-A",
  description: "split one 401-unit canonical SELL Fill into exact 400-unit recovery and 1-unit legacy allocations and conserve gross base, quote proceeds and quote commission",
  status: "TEST-MAPPED",
  test: {
    file: mixedSellFillTestFile,
    title: mixedSellFillTestTitle,
  },
  evidence: null,
}]
const mixedSellFillImplementation = [
  "apps/harvester/src/strategies/legacy-position-reducer/domain/mixed-sell-fill-allocation.js",
  "apps/harvester/src/domain/fills/validate-fill-commissions.js",
  "apps/harvester/src/domain/orders/order-registry.js",
]

export function createMixedSellFillAllocationScenario() {
  return {
    id: "RS-003-008",
    family: "RS-003",
    name: "one canonical SELL Fill is split exactly between recovery and legacy with quantity conservation",
    priority: "P0",
    authority: [
      "apps/harvester/docs/domain/legacy-position-reducer-domain-specification.md",
      "issue-1780: RS-003 exact recovery/legacy allocation split and quantity conservation",
    ],
    layer: "DOMAIN",
    configFields: ["RS_PAIR.sellQuantity", "RS_PAIR.legacyPosition.quantity"],
    covers: {
      rules: ["RS_SELL_VERIFIED_UNRESERVED_QUANTITY", "RS_CUSTODY_CONSERVATION"],
      decisions: ["RS_SELL_PLAN", "RS_ACCOUNT_ALLOCATION"],
      states: [],
      transitions: [],
      invariants: ["RS_QUANTITY_CONSERVATION", "RS_CUSTODY_CONSERVATION"],
    },
    given: {
      input: mixedSellFillInput,
    },
    when: [{
      type: "allocate-mixed-sell-fill",
      inputKey: "input",
      saveAs: "allocation",
    }],
    then: mixedSellFillExpected,
    mustNot: [
      "change the original canonical Fill identity or quantity",
      "attribute recovery quantity to the legacy projection or legacy quantity to the recovery Position",
      "lose quote proceeds or commission during the ownership split",
      "infer recovery/legacy ownership from market symbol or mutable strategy state",
    ],
    subcases: mixedSellFillSubcases,
    implementation: mixedSellFillImplementation,
    test: {
      file: mixedSellFillTestFile,
      title: mixedSellFillTestTitle,
    },
    status: "TEST-MAPPED",
    evidence: null,
  }
}





const implementation = [
  "apps/harvester/src/strategies/legacy-position-reducer/domain/calculate-sell-plan.js",
]

export function createSellPlanScenario({ id, name, input, expected, rules }) {
  const title = `${id}: ${name}`
  return {
    id,
    family: "RS-003",
    name,
    priority: "P0",
    authority: [
      "apps/harvester/docs/domain/legacy-position-reducer-domain-specification.md#4-recovery-and-legacy-inventory",
      "issue-1780: RS-003 additive mixed SELL planning and allocation",
    ],
    layer: "DOMAIN",
    configFields: [
      "RS_PAIR.sellQuantity",
      "RS_PAIR.legacyPosition.invested",
      "RS_PAIR.legacyPosition.quantity",
    ],
    covers: {
      rules,
      decisions: ["RS_SELL_PLAN"],
      states: ["ACCUMULATING"],
      transitions: [],
      invariants: [
        "RS_QUANTITY_CONSERVATION",
        "RS_CUSTODY_CONSERVATION",
        "RS_FINANCIAL_CONSERVATION",
      ],
    },
    given: { input },
    when: [{
      type: "calculate-mixed-sell-plan",
      inputKey: "input",
      saveAs: "plan",
    }],
    then: expected,
    mustNot: [
      "add legacy quantity beyond the configured slice, authorized remainder and verified unreserved Spot quantity",
      "derive historical legacy average cost from a separate averageCost configuration input",
      "fabricate or reuse legacy inventory after its authorized remainder is exhausted",
      "replace exact decimal allocation with JavaScript Number arithmetic",
    ],
    subcases: [{
      id: `${id}-A`,
      description: name,
      status: "TEST-MAPPED",
      test: {
        file: testFile,
        title,
      },
      evidence: null,
    }],
    implementation,
    test: {
      file: testFile,
      title,
    },
    status: "TEST-MAPPED",
    evidence: null,
  }
}

export const commonInput = Object.freeze({
  recoveryQuantity: "1",
  configuredLegacyQuantity: "0.01",
  recoveryCostBasis: "10",
  legacyInvested: "0.20",
  originalLegacyQuantity: "0.01",
  minProfit: "0.01",
  quoteFeeRate: "0",
  baseFeeRate: "0",
  thirdAssetFeeQuoteValue: "0",
  priceTickSize: "0.01",
})
