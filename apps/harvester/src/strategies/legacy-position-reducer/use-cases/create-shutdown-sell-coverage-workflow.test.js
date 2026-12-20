import assert from "node:assert/strict"
import { test as nodeTest } from "node:test"

import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { createLegacyPositionReducerShutdownSellCoverageWorkflow } from "./create-shutdown-sell-coverage-workflow.js"

function createLprSellOrder({
  clientOrderId = "lpr-sell",
  status = "OPEN",
  quantity = "9",
  executedQuantity = "0",
  price = "12",
} = {}) {
  return {
    clientOrderId,
    brokerOrderId: `exchange-${clientOrderId}`,
    side: "SELL",
    status,
    type: "LIMIT_MAKER",
    originalQuantity: { amount: quantity },
    executedQuantity: { amount: executedQuantity },
    limitPrice: { amount: price },
    market: {
      id: "market-ada",
      symbol: "ADAUSDT",
    },
  }
}

function createLprCoverageHarness({
  position = { quantity: { amount: "9" } },
  orders = [createLprSellOrder()],
  planResult = {
    ok: true,
    data: {
      sellDecision: {
        decision: { outcome: "SUBMIT" },
        orderIntent: {
          quantity: "9",
          price: "12",
          type: "LIMIT_MAKER",
          positionId: "lpr-position",
          cycleId: "lpr-cycle",
        },
      },
    },
  },
  refreshResult = { ok: true },
} = {}) {
  const refreshCalls = []
  const ownershipByClientId = new Map(orders.map((order) => [
    order.clientOrderId,
    {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "lpr-position",
      cycleId: "lpr-cycle",
      purpose: "RECOVERY_SELL",
    },
  ]))
  const state = {
    registry: {
      orders,
      getActiveOrders: () => orders,
      getOwnership: ({ clientOrderId }) => ownershipByClientId.get(clientOrderId),
    },
  }
  const workflow = createLegacyPositionReducerShutdownSellCoverageWorkflow({
    dependencies: {
      getLegacyPositionReducerMarketMetadata: () => ({
        market: { id: "market-ada", symbol: "ADAUSDT" },
      }),
      getPortfolio: () => ({
        getPosition: () => position,
      }),
      refreshAccountSnapshot: async (options) => {
        refreshCalls.push(options)
        return refreshResult
      },
      getLegacyPositionReducerSellPlan: async () => planResult,
    },
  })
  return {
    refreshCalls,
    state,
    workflow,
  }
}

nodeTest("proves a canonical OPEN LPR Recovery SELL covers the refreshed position", async () => {
  const harness = createLprCoverageHarness()

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true, "A plan-matching LPR Recovery SELL must be eligible to remain resting.")
  assert.equal(result.data.covered, true)
  assert.equal(result.data.symbols[0].clientOrderId, "lpr-sell")
  assert.equal(harness.refreshCalls.length, 1, "The LPR sell plan must be computed after a canonical account refresh.")
  assert.equal(harness.refreshCalls[0].reason, "SHUTDOWN_RECOVERY_SELL_COVERAGE")
})

nodeTest("fails closed when an LPR position has no active Recovery SELL", async () => {
  const harness = createLprCoverageHarness({
    orders: [],
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_COVERAGE_UNVERIFIED")
})

nodeTest("fails closed when an LPR Recovery SELL remains UNKNOWN after canonical reconciliation", async () => {
  const harness = createLprCoverageHarness({
    orders: [createLprSellOrder({ status: "UNKNOWN" })],
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_COVERAGE_UNVERIFIED")
})

nodeTest("fails closed when the active LPR Recovery SELL no longer matches the refreshed sell plan", async () => {
  const harness = createLprCoverageHarness({
    orders: [createLprSellOrder({ quantity: "8" })],
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_COVERAGE_UNVERIFIED")
})

nodeTest("allows shutdown when the LPR market has neither a position nor an active SELL", async () => {
  const harness = createLprCoverageHarness({
    position: null,
    orders: [],
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.symbols[0].noRecoveryRequired, true)
  assert.equal(harness.refreshCalls.length, 0, "No account refresh is needed without an LPR position.")
})
