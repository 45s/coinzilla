import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { submitAggressiveGridSellPlans } from "./submit-grid-sell-plans.js"

const context = {
  marketId: "binance:DOGEUSDT",
  marketMetadata: {
    market: {
      id: "binance:DOGEUSDT",
      symbol: "DOGEUSDT",
    },
  },
}

function createDecision({ blockers = [], sellPlans } = {}) {
  return {
    action: "NO_ACTION",
    blockers,
    sellPlans: sellPlans ?? [{
      buyFillId: "buy-fill-1",
      quantity: "0.5",
      price: "12.01",
      requiredNetProceeds: "6",
    }],
  }
}

function createFixture({ submissionResult, pause } = {}) {
  const submissions = []
  const pauses = []
  const dependencies = {
    submit: async ({ decision, marketMetadata }) => {
      submissions.push({
        decision,
        marketMetadata,
      })
      return typeof submissionResult === "function"
        ? submissionResult(decision)
        : submissionResult
    },
    pause: pause ?? (async (input) => pauses.push(input)),
  }
  return {
    dependencies,
    submissions,
    pauses,
  }
}

test("submits each GC grid SELL with its originating BUY Fill ownership", async () => {
  const fixture = createFixture({
    submissionResult: (decision) => ({
      ok: true,
      data: {
        submittedOrders: decision.actions.map((action) => ({
          clientOrderId: action.clientOrderId,
          brokerOrderId: "broker-grid-sell-1",
        })),
      },
    }),
  })
  const result = await submitAggressiveGridSellPlans({
    ...context,
    dependencies: fixture.dependencies,
    decision: createDecision(),
  })

  assert.equal(result.ok, true)
  assert.equal(fixture.submissions.length, 1)
  const [action] = fixture.submissions[0].decision.actions
  assert.equal(action.side, "SELL")
  assert.equal(action.type, "LIMIT")
  assert.equal(action.price, "12.01")
  assert.equal(action.quantity, "0.5")
  assert.equal(action.strategyId, StrategyId.COIN_GRABBER_AGGRESSIVE)
  assert.equal(action.positionId, `${StrategyId.COIN_GRABBER_AGGRESSIVE}:binance:DOGEUSDT`)
  assert.equal(action.purpose, "GRID_SELL")
  assert.equal(action.inventoryLotId, "buy-fill-1")
  assert.match(action.clientOrderId, /^[0-9a-f]{32}$/)
  assert.equal(result.data.submittedOrders[0].brokerOrderId, "broker-grid-sell-1")
  assert.equal(result.data.decision.action, "SELL")
})

test("does not submit grid SELLs when another safety blocker exists", async () => {
  const fixture = createFixture({
    submissionResult: {
      ok: true,
      data: {
        submittedOrders: [],
      },
    },
  })
  const decision = createDecision({
    blockers: ["AGGRESSIVE_INVENTORY_BASIS_RECONCILIATION_REQUIRED"],
  })
  const result = await submitAggressiveGridSellPlans({
    ...context,
    dependencies: fixture.dependencies,
    decision,
  })

  assert.equal(result.ok, true)
  assert.equal(fixture.submissions.length, 0)
  assert.equal(result.data.decision, decision)
})

test("does not submit when every lot already has an active SELL order", async () => {
  const fixture = createFixture({
    submissionResult: {
      ok: true,
      data: {
        submittedOrders: [],
      },
    },
  })
  const result = await submitAggressiveGridSellPlans({
    ...context,
    dependencies: fixture.dependencies,
    decision: createDecision({ sellPlans: [] }),
  })

  assert.equal(result.ok, true)
  assert.equal(fixture.submissions.length, 0)
})

test("does not submit BUY orders after the shared executor defers a grid SELL", async () => {
  const fixture = createFixture({
    submissionResult: {
      ok: true,
      data: {
        deferred: true,
        submittedOrders: [],
      },
    },
  })
  const result = await submitAggressiveGridSellPlans({
    ...context,
    dependencies: fixture.dependencies,
    decision: createDecision(),
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.deferred, true)
  assert.equal(result.data.decision.action, "NO_ACTION")
  assert.ok(result.data.decision.blockers.includes("AGGRESSIVE_GRID_SELL_SUBMISSION_DEFERRED"))
  assert.match(result.data.decision.reason, /^REASON: /)
})

test("fails closed and pauses when a submitted grid SELL has no canonical broker order ID", async () => {
  const fixture = createFixture({
    submissionResult: (decision) => ({
      ok: true,
      data: {
        submittedOrders: decision.actions.map((action) => ({
          clientOrderId: action.clientOrderId,
        })),
      },
    }),
  })
  const result = await submitAggressiveGridSellPlans({
    ...context,
    dependencies: fixture.dependencies,
    decision: createDecision(),
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /^REASON: /)
  assert.match(result.errors[0].message, /canonical brokerOrderId/)
  assert.equal(fixture.pauses.length, 1)
  assert.equal(fixture.pauses[0].symbol, "DOGEUSDT")
  assert.equal(fixture.pauses[0].reason, "AGGRESSIVE_GRID_SELL_ACKNOWLEDGEMENT_RECONCILIATION_FAILED")
  assert.match(fixture.pauses[0].explanation, /^REASON: /)
})

test("does not submit a grid SELL with zero quantity or missing price", async () => {
  for (const sellPlan of [
    {
      buyFillId: "buy-fill-1",
      quantity: "0",
      price: "12",
    },
    {
      buyFillId: "buy-fill-1",
      quantity: "0.5",
      price: null,
    },
  ]) {
    const fixture = createFixture({
      submissionResult: {
        ok: true,
        data: {
          submittedOrders: [],
        },
      },
    })
    const result = await submitAggressiveGridSellPlans({
      ...context,
      dependencies: fixture.dependencies,
      decision: createDecision({ sellPlans: [sellPlan] }),
    })
    assert.equal(result.ok, false)
    assert.equal(fixture.submissions.length, 0)
  }
})

test("requires the shared strategy order executor", async () => {
  const result = await submitAggressiveGridSellPlans({
    ...context,
    dependencies: {},
    decision: createDecision(),
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].message, "REASON: Aggressive grid SELL execution dependencies are unavailable; no order was submitted.")
})

