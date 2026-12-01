import assert from "node:assert/strict"
import test from "node:test"
import { createAggressiveGridBuyPlan } from "./aggressive-grid-buy-plan.js"

const baseInput = {
  mode: "GRID",
  gridAnchorPrice: "100",
  pairConfig: {
    gridDepth: 3,
    priceStepPercent: "0.5",
    orderQuantity: "2",
    investment: "1000",
  },
  activeBuyCostBasis: "100",
  reservedQuote: "50",
  reservationStateComplete: true,
  occupiedLevels: [],
  feeRate: "0.001",
  marketRules: {
    priceTickSize: "0.1",
    quantityStepSize: "0.1",
    minQuantity: "0.1",
    minNotional: "10",
  },
}

test("plans bounded linear percentage-point BUY levels from the persisted grid anchor", () => {
  const plan = createAggressiveGridBuyPlan(baseInput)
  assert.deepEqual(plan.orders, [
    {
      level: 1,
      price: "99.5",
      quantity: "2",
      quoteCommitment: "199.199",
    },
    {
      level: 2,
      price: "99",
      quantity: "2",
      quoteCommitment: "198.198",
    },
    {
      level: 3,
      price: "98.5",
      quantity: "2",
      quoteCommitment: "197.197",
    },
  ])
  assert.equal(plan.totalReservedQuote, "594.594")
  assert.equal(plan.remainingBudget, "255.406")
  assert.deepEqual(plan.blockers, [])
})

test("skips occupied levels and never plans duplicate BUY reservations", () => {
  const plan = createAggressiveGridBuyPlan({
    ...baseInput,
    occupiedLevels: [2],
  })
  assert.deepEqual(plan.orders.map((order) => order.level), [1, 3])
})

test("stops at the investment budget without shrinking a configured order quantity", () => {
  const plan = createAggressiveGridBuyPlan({
    ...baseInput,
    pairConfig: {
      ...baseInput.pairConfig,
      investment: "300",
    },
    activeBuyCostBasis: "100",
    reservedQuote: "0",
  })
  assert.deepEqual(plan.orders, [
    {
      level: 1,
      price: "99.5",
      quantity: "2",
      quoteCommitment: "199.199",
    },
  ])
  assert.equal(plan.totalReservedQuote, "199.199")
  assert.equal(plan.remainingBudget, "0.801")
})

test("rounds configured quantity down to exchange step and enforces minimum notional", () => {
  const plan = createAggressiveGridBuyPlan({
    ...baseInput,
    pairConfig: {
      ...baseInput.pairConfig,
      orderQuantity: "1.09",
    },
    activeBuyCostBasis: "0",
    reservedQuote: "0",
    feeRate: "0",
    marketRules: {
      ...baseInput.marketRules,
      quantityStepSize: "0.1",
      minQuantity: "1",
      minNotional: "90",
    },
  })
  assert.equal(plan.orders[0].quantity, "1")
  assert.equal(plan.orders[0].price, "99.5")
})

test("does not create BUY plans in sticky recovery mode", () => {
  const plan = createAggressiveGridBuyPlan({
    ...baseInput,
    mode: "RECOVERY",
  })
  assert.deepEqual(plan.orders, [])
  assert.deepEqual(plan.blockers, ["AGGRESSIVE_RECOVERY_ACTIVE"])
})

test("fails closed when outstanding BUY reservation state is incomplete", () => {
  const plan = createAggressiveGridBuyPlan({
    ...baseInput,
    reservationStateComplete: false,
  })
  assert.deepEqual(plan.orders, [])
  assert.deepEqual(plan.blockers, ["AGGRESSIVE_GRID_RESERVATION_STATE_UNCERTAIN"])
})

test("fails closed when active basis and existing reservations already exceed budget", () => {
  const plan = createAggressiveGridBuyPlan({
    ...baseInput,
    pairConfig: {
      ...baseInput.pairConfig,
      investment: "100",
    },
    activeBuyCostBasis: "80",
    reservedQuote: "30",
  })
  assert.deepEqual(plan.orders, [])
  assert.deepEqual(plan.blockers, ["AGGRESSIVE_GRID_BUDGET_RECONCILIATION_REQUIRED"])
})

test("rejects grid depth beyond the explicit bound and non-positive grid prices", () => {
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    pairConfig: {
      ...baseInput.pairConfig,
      gridDepth: 21,
    },
  }), /gridDepth/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    pairConfig: {
      ...baseInput.pairConfig,
      gridDepth: 20,
      priceStepPercent: "5",
    },
  }), /grid depth and price step/)
})

test("rejects duplicate or out-of-range occupied levels and invalid fee/filter inputs", () => {
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    occupiedLevels: [1, 1],
  }), /occupiedLevels/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    occupiedLevels: [4],
  }), /occupiedLevels/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    feeRate: "1",
  }), /feeRate/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    marketRules: {
      ...baseInput.marketRules,
      priceTickSize: "0",
    },
  }), /priceTickSize/)
})

test("rejects invalid mode, missing configuration, and non-decimal input", () => {
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    mode: "PAUSED",
  }), /mode/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    pairConfig: null,
  }), /pairConfig/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    gridAnchorPrice: "not-a-decimal",
  }), /decimal/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    pairConfig: {
      ...baseInput.pairConfig,
      gridDepth: 1.5,
    },
  }), /gridDepth/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    pairConfig: {
      ...baseInput.pairConfig,
      gridDepth: 0,
    },
  }), /gridDepth/)
})

test("rejects non-positive price step, anchor, investment, and order quantity", () => {
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    gridAnchorPrice: "0",
  }), /gridAnchorPrice/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    pairConfig: {
      ...baseInput.pairConfig,
      investment: "0",
    },
  }), /investment/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    pairConfig: {
      ...baseInput.pairConfig,
      orderQuantity: "0",
    },
  }), /orderQuantity/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    pairConfig: {
      ...baseInput.pairConfig,
      priceStepPercent: "0",
    },
  }), /priceStepPercent/)
})

test("rejects negative active basis, reservation, and fee rate", () => {
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    activeBuyCostBasis: "-1",
  }), /cannot be negative/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    reservedQuote: "-1",
  }), /cannot be negative/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    feeRate: "-0.001",
  }), /feeRate/)
})

test("rejects invalid exchange filters and missing authoritative market rules", () => {
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    marketRules: null,
  }), /market rules/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    marketRules: {
      ...baseInput.marketRules,
      quantityStepSize: "0",
    },
  }), /quantityStepSize/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    marketRules: {
      ...baseInput.marketRules,
      minQuantity: "0",
    },
  }), /minQuantity/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    marketRules: {
      ...baseInput.marketRules,
      minNotional: "-1",
    },
  }), /minNotional/)
})

test("blocks an order quantity below the exchange minimum", () => {
  const plan = createAggressiveGridBuyPlan({
    ...baseInput,
    pairConfig: {
      ...baseInput.pairConfig,
      orderQuantity: "0.05",
    },
    marketRules: {
      ...baseInput.marketRules,
      quantityStepSize: "0.1",
      minQuantity: "0.1",
    },
  })
  assert.deepEqual(plan.orders, [])
  assert.deepEqual(plan.blockers, ["AGGRESSIVE_GRID_ORDER_QUANTITY_BELOW_MINIMUM"])
})

test("skips levels that fail minimum notional or round to a zero price", () => {
  const belowNotional = createAggressiveGridBuyPlan({
    ...baseInput,
    pairConfig: {
      ...baseInput.pairConfig,
      orderQuantity: "0.1",
    },
    marketRules: {
      ...baseInput.marketRules,
      minNotional: "100",
    },
  })
  assert.deepEqual(belowNotional.orders, [])
  assert.equal(belowNotional.skippedLevels[0].reason, "MIN_NOTIONAL")

  const roundedToZero = createAggressiveGridBuyPlan({
    ...baseInput,
    gridAnchorPrice: "0.01",
    pairConfig: {
      ...baseInput.pairConfig,
      priceStepPercent: "1",
      gridDepth: 1,
    },
    marketRules: {
      ...baseInput.marketRules,
      priceTickSize: "0.1",
    },
  })
  assert.deepEqual(roundedToZero.orders, [])
  assert.equal(roundedToZero.skippedLevels[0].reason, "PRICE_ROUNDED_TO_ZERO")
})
