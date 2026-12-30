import assert from "node:assert/strict"
import test from "node:test"
import { createAggressiveGridBuyPlan } from "./grid-buy-plan.js"

const baseInput = {
  mode: "GRID",
  gridAnchorPrice: "100",
  pairConfig: {
    priceStepPercent: "0.5",
    orderQuantity: "2",
    investmentLimit: "1000",
    gridDepth: 20,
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

test("plans bounded BUY levels from the fixed anchor", () => {
  const plan = createAggressiveGridBuyPlan(baseInput)
  assert.deepEqual(plan.orders, [
    {
      level: 1,
      price: "99.5",
      quantity: "2",
      quoteFeeRate: "0.001",
      quoteCommitment: "199.199",
    },
    {
      level: 2,
      price: "99",
      quantity: "2",
      quoteFeeRate: "0.001",
      quoteCommitment: "198.198",
    },
    {
      level: 3,
      price: "98.5",
      quantity: "2",
      quoteFeeRate: "0.001",
      quoteCommitment: "197.197",
    },
    {
      level: 4,
      price: "98",
      quantity: "2",
      quoteFeeRate: "0.001",
      quoteCommitment: "196.196",
    },
  ])
  assert.equal(plan.totalReservedQuote, "790.79")
  assert.equal(plan.remainingBudget, "59.21")
  assert.deepEqual(plan.blockers, [])
})

test("uses a fixed anchor and linear percentage-point offsets for every bounded level", () => {
  const plan = createAggressiveGridBuyPlan({
    ...baseInput,
    gridAnchorPrice: "100",
    marketRules: {
      ...baseInput.marketRules,
      priceTickSize: "0.01",
    },
    pairConfig: {
      ...baseInput.pairConfig,
      priceStepPercent: "1.5",
      investmentLimit: "100000",
      gridDepth: 3,
    },
  })
  assert.deepEqual(plan.orders.map((order) => order.price), [
    "98.5",
    "97",
    "95.5",
  ])
})

test("skips occupied levels and never plans duplicate BUY reservations", () => {
  const plan = createAggressiveGridBuyPlan({
    ...baseInput,
    occupiedLevels: [2],
  })
  assert.deepEqual(plan.orders.map((order) => order.level), [1, 3, 4, 5])
  assert.deepEqual(plan.skippedLevels[0], {
    level: 2,
    reason: "OCCUPIED",
  })
})

test("does not exceed investment and never shrinks configured order quantity", () => {
  const plan = createAggressiveGridBuyPlan({
    ...baseInput,
    pairConfig: {
      ...baseInput.pairConfig,
      investmentLimit: "300",
    },
    activeBuyCostBasis: "100",
    reservedQuote: "0",
  })
  assert.deepEqual(plan.orders, [
    {
      level: 1,
      price: "99.5",
      quantity: "2",
      quoteFeeRate: "0.001",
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
      investmentLimit: "100",
    },
    activeBuyCostBasis: "80",
    reservedQuote: "30",
  })
  assert.deepEqual(plan.orders, [])
  assert.deepEqual(plan.blockers, ["AGGRESSIVE_GRID_BUDGET_RECONCILIATION_REQUIRED"])
})

test("rejects invalid decimal values, missing market rules, and invalid occupied levels", () => {
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    gridAnchorPrice: null,
  }), /decimal string or number/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    marketRules: null,
  }), /market rules/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    marketRules: {
      ...baseInput.marketRules,
      minNotional: "-1",
    },
  }), /minNotional/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    occupiedLevels: null,
  }), /occupiedLevels/)
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    pairConfig: {
      ...baseInput.pairConfig,
      priceStepPercent: "100",
    },
  }), /gridDepth multiplied/)
})

test("rejects duplicate occupied levels and invalid fee/filter inputs", () => {
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    occupiedLevels: [1, 1],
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
})

test("rejects non-positive price step, anchor, investmentLimit, and order quantity", () => {
  for (const [field, value] of [
    ["gridAnchorPrice", "0"],
    ["priceStepPercent", "0"],
    ["investmentLimit", "0"],
    ["orderQuantity", "0"],
  ]) {
    if (field === "gridAnchorPrice") {
      assert.throws(() => createAggressiveGridBuyPlan({
        ...baseInput,
        gridAnchorPrice: value,
      }), /gridAnchorPrice/)
      continue
    }
    assert.throws(() => createAggressiveGridBuyPlan({
      ...baseInput,
      pairConfig: {
        ...baseInput.pairConfig,
        [field]: value,
      },
    }), new RegExp(field))
  }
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

test("stops adding lower levels when exchange minimum notional is no longer met", () => {
  const plan = createAggressiveGridBuyPlan({
    ...baseInput,
    gridAnchorPrice: "10",
    pairConfig: {
      ...baseInput.pairConfig,
      priceStepPercent: "40",
      gridDepth: 2,
      orderQuantity: "1",
      investmentLimit: "100",
    },
    activeBuyCostBasis: "0",
    reservedQuote: "0",
    feeRate: "0",
    marketRules: {
      ...baseInput.marketRules,
      priceTickSize: "0.1",
      quantityStepSize: "0.1",
      minQuantity: "0.1",
      minNotional: "3",
    },
  })
  assert.deepEqual(plan.orders.map((order) => order.price), ["6"])
  assert.ok(plan.skippedLevels.some((level) => level.reason === "MIN_NOTIONAL"))
})

test("stops safely when the next price rounds to zero", () => {
  const plan = createAggressiveGridBuyPlan({
    ...baseInput,
    gridAnchorPrice: "0.0000001",
    pairConfig: {
      ...baseInput.pairConfig,
      priceStepPercent: "99.9",
      gridDepth: 1,
      orderQuantity: "1",
      investmentLimit: "100",
    },
    activeBuyCostBasis: "0",
    reservedQuote: "0",
    feeRate: "0",
    marketRules: {
      priceTickSize: "0.0000001",
      quantityStepSize: "0.0000001",
      minQuantity: "0.0000001",
      minNotional: "0.0000001",
    },
  })
  assert.deepEqual(plan.orders, [])
  assert.deepEqual(plan.skippedLevels, [{
    level: 1,
    reason: "MIN_NOTIONAL",
  }])
})


test("requires gridDepth from 1 through 20 and rejects a grid reaching zero price", () => {
  for (const gridDepth of [undefined, 0, 21, 1.5, "3"]) {
    assert.throws(() => createAggressiveGridBuyPlan({
      ...baseInput,
      pairConfig: {
        ...baseInput.pairConfig,
        gridDepth,
      },
    }), /gridDepth/)
  }
  assert.throws(() => createAggressiveGridBuyPlan({
    ...baseInput,
    pairConfig: {
      ...baseInput.pairConfig,
      gridDepth: 2,
      priceStepPercent: "50",
    },
  }), /gridDepth multiplied/)
})

test("does not create levels beyond the configured gridDepth", () => {
  const plan = createAggressiveGridBuyPlan({
    ...baseInput,
    pairConfig: {
      ...baseInput.pairConfig,
      investmentLimit: "100000",
      gridDepth: 2,
    },
  })
  assert.deepEqual(plan.orders.map(({ level }) => level), [1, 2])
})
