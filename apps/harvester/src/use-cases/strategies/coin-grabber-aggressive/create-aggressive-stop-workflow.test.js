import assert from "node:assert/strict"
import test from "node:test"

import { compareDecimal } from "@coinzilla/utils"
import { StrategyId } from "../../../domain/strategies/strategy-ids.js"
import { createAggressiveStopWorkflow } from "./create-aggressive-stop-workflow.js"

const market = Object.freeze({
  id: "market:DOGEUSDT",
  symbol: "DOGEUSDT",
})

function createCancelOwnedBuyOrdersForShutdown({
  calls,
  stoppedMarkets,
  ordersState,
  ownershipByClientOrderId,
} = {}) {
  return async (input) => {
    calls.push({
      operation: "cancel",
      input,
    })
    assert.equal(stoppedMarkets.has(market.id), true,
      "GC BUY admission must close before cancellation starts.")
    ordersState.current = ordersState.current.filter((order) =>
      order.side !== "BUY" ||
      ownershipByClientOrderId.get(order.clientOrderId)?.strategyId !== StrategyId.COIN_GRABBER_AGGRESSIVE)
    return {
      ok: true,
      data: {
        canceled: 1,
        reconciled: 1,
      },
    }
  }
}

function createEvaluateLatestStub({ calls, inventoryBasisLedger } = {}) {
  return async (input) => {
    calls.push({
      operation: "evaluate",
      input,
    })
    return {
      ok: true,
      data: {
        decision: {
          action: "SELL",
          blockers: [],
          sellCoverage: (inventoryBasisLedger?.lots ?? [])
            .filter((lot) => compareDecimal({
              left: lot.remainingBaseQuantity,
              right: "0",
            }) > 0)
            .map((lot) => ({
              buyFillId: lot.buyFillId,
              lotRemainingBaseQuantity: lot.remainingBaseQuantity,
              orderRemainingQuantity: lot.remainingBaseQuantity,
              orderLimitPrice: "12",
              requiredQuantity: lot.remainingBaseQuantity,
              requiredPrice: "12",
            })),
        },
      },
    }
  }
}

function createFixtureDependencies({
  gridState,
  inventoryBasisLedger,
  ordersState,
  stoppedMarkets,
  ownershipByClientOrderId,
  calls,
} = {}) {
  return {
    aggressivePairs: { DOGEUSDT: {} },
    stoppedMarkets,
    getCurrentMarketMetadata: () => ({ market }),
    getOrders: () => ordersState.current,
    getOwnership: ({ clientOrderId }) => ownershipByClientOrderId.get(clientOrderId),
    getAggressiveGridState: () => gridState,
    getAggressiveInventoryBasisLedger: () => inventoryBasisLedger,
    runTransition: async ({ task }) => task(),
    cancelOwnedBuyOrdersForShutdown: createCancelOwnedBuyOrdersForShutdown({
      calls,
      stoppedMarkets,
      ordersState,
      ownershipByClientOrderId,
    }),
    reconcileOwnedOrders: async (input) => {
      calls.push({
        operation: "reconcile",
        input,
      })
      return {
        ok: true,
        data: { reconciled: 1 },
      }
    },
    evaluateLatest: createEvaluateLatestStub({
      calls,
      inventoryBasisLedger,
    }),
  }
}

function createFixture({
  gridState = {
    mode: "GRID",
    activeLots: [{ lotId: "buy-fill-1" }],
    buyReservations: [],
  },
  inventoryBasisLedger = {
    marketId: market.id,
    lots: [{
      buyFillId: "buy-fill-1",
      marketId: market.id,
      remainingBaseQuantity: "0.5",
    }],
  },
  orders = [],
} = {}) {
  const ordersState = { current: orders }
  const stoppedMarkets = new Set()
  const ownershipByClientOrderId = new Map()
  const calls = []
  const dependencies = createFixtureDependencies({
    gridState,
    inventoryBasisLedger,
    ordersState,
    stoppedMarkets,
    ownershipByClientOrderId,
    calls,
  })
  return {
    workflow: createAggressiveStopWorkflow(dependencies),
    stoppedMarkets,
    ownershipByClientOrderId,
    calls,
    dependencies,
  }
}
function createOrder({
  clientOrderId,
  side,
  status = "OPEN",
  remainingQuantity = "0.5",
  limitPrice = "12",
} = {}) {
  return {
    clientOrderId,
    brokerOrderId: `broker-${clientOrderId}`,
    market,
    side,
    status,
    remainingQuantity: { amount: remainingQuantity },
    limitPrice: { amount: limitPrice },
  }
}

test("stops only GC BUY admission, cancels GC BUYs and verifies per-lot SELL coverage", async () => {
  const fixture = createFixture({
    orders: [
      createOrder({
        clientOrderId: "gc-buy",
        side: "BUY",
      }),
      createOrder({
        clientOrderId: "gc-sell",
        side: "SELL",
      }),
      createOrder({
        clientOrderId: "cg-buy",
        side: "BUY",
      }),
    ],
  })
  fixture.ownershipByClientOrderId.set("gc-buy", {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    purpose: "GRID_BUY",
  })
  fixture.ownershipByClientOrderId.set("gc-sell", {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    purpose: "GRID_SELL",
    inventoryLotId: "buy-fill-1",
  })
  fixture.ownershipByClientOrderId.set("cg-buy", {
    strategyId: StrategyId.COIN_GRABBER,
    purpose: "CONSERVATIVE_BUY",
  })

  const result = await fixture.workflow.stopAggressiveMarket({
    symbol: market.symbol,
    drainUserDataEvents: async () => fixture.calls.push({ operation: "drain" }),
  })

  assert.equal(result.ok, true,
    "GC STOP must complete when BUY cancellation, reconciliation and SELL coverage are proven.")
  assert.equal(result.data.safeToShutdown, false,
    "Per-lot SELL coverage does not authorize process shutdown while in-memory inventory remains.")
  assert.equal(fixture.stoppedMarkets.has(market.id), true,
    "GC STOP must retain its independent market admission latch.")
  assert.equal(fixture.dependencies.getOrders().some((order) => order.clientOrderId === "cg-buy"), true,
    "GC STOP must not cancel or mutate Conservative orders.")
  assert.equal(fixture.calls[0].input.strategyId, StrategyId.COIN_GRABBER_AGGRESSIVE,
    "GC STOP cancellation must be scoped to the aggressive strategy identity.")
  assert.equal(fixture.calls[0].input.pauseOnFailure, false,
    "A GC-only cancellation failure must not globally pause Conservative or Recovery Seller trading.")
  assert.equal(fixture.calls.filter((call) => call.operation === "drain").length, 3,
    "GC STOP must drain late user-data events before reconciliation, before evaluation and after SELL submission.")
})

test("rejects incomplete GC STOP dependencies and invalid market requests", async () => {
  assert.throws(() => createAggressiveStopWorkflow({}), {
    name: "TypeError",
    message: /complete strategy-scoped runtime dependencies/,
  })

  const fixture = createFixture()
  const unknownSymbol = await fixture.workflow.stopAggressiveMarket({
    symbol: "UNKNOWN",
  })
  assert.equal(unknownSymbol.ok, false,
    "GC STOP must reject symbols outside the configured aggressive market set.")

  fixture.dependencies.getCurrentMarketMetadata = () => ({})
  const missingMetadata = await fixture.workflow.stopAggressiveMarket({
    symbol: market.symbol,
  })
  assert.equal(missingMetadata.ok, false,
    "GC STOP must require authoritative market metadata before closing admission.")
})

test("fails closed when GC grid state or BUY reservations are not reconciled", async () => {
  const missingGridState = createFixture({
    gridState: null,
  })
  const missingStateResult = await missingGridState.workflow.stopAggressiveMarket({
    symbol: market.symbol,
  })
  assert.equal(missingStateResult.ok, false,
    "GC STOP must not infer safety when inventory exists without reconciled grid state.")

  const pendingReservation = createFixture({
    gridState: {
      mode: "GRID",
      activeLots: [],
      buyReservations: [{ reservationId: "pending-buy" }],
    },
    inventoryBasisLedger: {
      marketId: market.id,
      lots: [],
    },
  })
  const reservationResult = await pendingReservation.workflow.stopAggressiveMarket({
    symbol: market.symbol,
  })
  assert.equal(reservationResult.ok, false,
    "GC STOP must block while any BUY reservation remains unresolved.")

  const mismatchedLots = createFixture({
    gridState: {
      mode: "GRID",
      activeLots: [],
      buyReservations: [],
    },
  })
  const parityResult = await mismatchedLots.workflow.stopAggressiveMarket({
    symbol: market.symbol,
  })
  assert.equal(parityResult.ok, false,
    "GC STOP must require exact parity between grid lots and basis lots.")
})

test("fails closed for unresolved GC orders and BUY orders that survive cancellation", async () => {
  const unresolved = createFixture({
    orders: [createOrder({
      clientOrderId: "gc-unknown-sell",
      side: "SELL",
      status: "UNKNOWN",
    })],
  })
  unresolved.ownershipByClientOrderId.set("gc-unknown-sell", {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    purpose: "GRID_SELL",
    inventoryLotId: "buy-fill-1",
  })
  const unresolvedResult = await unresolved.workflow.stopAggressiveMarket({
    symbol: market.symbol,
  })
  assert.equal(unresolvedResult.ok, false,
    "GC STOP must block while any owned order outcome remains unknown.")

  const activeBuy = createFixture({
    orders: [createOrder({
      clientOrderId: "gc-buy-survived",
      side: "BUY",
    })],
  })
  activeBuy.ownershipByClientOrderId.set("gc-buy-survived", {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    purpose: "GRID_BUY",
  })
  activeBuy.dependencies.cancelOwnedBuyOrdersForShutdown = async () => ({
    ok: true,
    data: { canceled: 0 },
  })
  const activeBuyResult = await activeBuy.workflow.stopAggressiveMarket({
    symbol: market.symbol,
  })
  assert.equal(activeBuyResult.ok, false,
    "GC STOP must not report completion while an owned BUY remains active.")
})

test("does not continue GC STOP reconciliation after BUY cancellation fails", async () => {
  const fixture = createFixture()
  fixture.dependencies.cancelOwnedBuyOrdersForShutdown = async () => ({
    ok: false,
    errors: [new Error("broker cancellation failed")],
  })
  const result = await fixture.workflow.stopAggressiveMarket({
    symbol: market.symbol,
  })

  assert.equal(result.ok, false,
    "GC STOP must preserve the cancellation failure.")
  assert.equal(fixture.calls.some((call) => call.operation === "drain"), false,
    "GC STOP must not drain or reconcile after cancellation fails.")
})

test("rejects GC RESUME while the grid remains in RECOVERY even without inventory", async () => {
  const fixture = createFixture({
    gridState: {
      mode: "RECOVERY",
      activeLots: [],
      buyReservations: [],
    },
    inventoryBasisLedger: {
      marketId: market.id,
      lots: [],
    },
  })
  const result = await fixture.workflow.resumeAggressiveMarket({
    symbol: market.symbol,
  })

  assert.equal(result.ok, false,
    "GC BUY admission must not resume until the recovery state is explicitly completed.")
})

test("fails closed when a GC inventory basis ledger belongs to another market", async () => {
  const fixture = createFixture({
    inventoryBasisLedger: {
      marketId: "market:OTHER",
      lots: [{
        buyFillId: "foreign-lot",
        marketId: "market:OTHER",
        remainingBaseQuantity: "0.5",
      }],
    },
  })
  const result = await fixture.workflow.stopAggressiveMarket({
    symbol: market.symbol,
  })

  assert.equal(result.ok, false,
    "GC STOP must not silently ignore inventory from a mismatched market ledger.")
  assert.equal(fixture.stoppedMarkets.has(market.id), true,
    "A market-identity mismatch must keep GC BUY admission closed.")
})

test("fails closed when a GC inventory basis lot has a negative remaining quantity", async () => {
  const fixture = createFixture({
    inventoryBasisLedger: {
      marketId: market.id,
      lots: [{
        buyFillId: "negative-lot",
        marketId: market.id,
        remainingBaseQuantity: "-0.5",
      }],
    },
  })
  const result = await fixture.workflow.stopAggressiveMarket({
    symbol: market.symbol,
  })

  assert.equal(result.ok, false,
    "GC STOP must reject negative remaining inventory rather than treating it as empty.")
  assert.equal(fixture.stoppedMarkets.has(market.id), true,
    "Invalid basis data must keep GC BUY admission closed.")
})

test("keeps the GC STOP latch closed when any remaining lot lacks SELL coverage", async () => {
  const fixture = createFixture()
  const result = await fixture.workflow.stopAggressiveMarket({
    symbol: market.symbol,
  })

  assert.equal(result.ok, false,
    "GC STOP must not report safe completion without one active SELL per remaining lot.")
  assert.equal(fixture.stoppedMarkets.has(market.id), true,
    "A failed GC STOP must keep new BUY admission closed.")
})

test("refuses to resume GC BUY admission while inventory or owned orders remain", async () => {
  const fixture = createFixture()
  fixture.stoppedMarkets.add(market.id)
  const result = await fixture.workflow.resumeAggressiveMarket({
    symbol: market.symbol,
  })

  assert.equal(result.ok, false,
    "GC BUY admission must remain closed until all inventory and owned orders are reconciled.")
  assert.equal(fixture.stoppedMarkets.has(market.id), true,
    "A rejected resume must preserve the GC STOP latch.")
})

test("resumes GC only after all inventory, reservations and owned orders are empty", async () => {
  const fixture = createFixture({
    gridState: {
      mode: "GRID",
      activeLots: [],
      buyReservations: [],
    },
    inventoryBasisLedger: {
      marketId: market.id,
      lots: [{
        buyFillId: "closed-lot",
        marketId: market.id,
        remainingBaseQuantity: "0",
      }],
    },
  })
  fixture.stoppedMarkets.add(market.id)
  const result = await fixture.workflow.resumeAggressiveMarket({
    symbol: market.symbol,
  })

  assert.equal(result.ok, true,
    "GC may resume only after its inventory and order ownership are empty.")
  assert.equal(fixture.stoppedMarkets.has(market.id), false,
    "A proven safe resume must release only the GC market STOP latch.")
})

test("allows GC shutdown in RECOVERY after all inventory and orders are reconciled", async () => {
  const fixture = createFixture({
    gridState: {
      mode: "RECOVERY",
      activeLots: [],
      buyReservations: [],
    },
    inventoryBasisLedger: {
      marketId: market.id,
      lots: [{
        buyFillId: "closed-recovery-lot",
        marketId: market.id,
        remainingBaseQuantity: "0",
      }],
    },
  })
  const result = await fixture.workflow.stopAggressiveMarket({
    symbol: market.symbol,
    shutdownRecoveryOnly: true,
  })

  assert.equal(result.ok, true,
    "A sticky RECOVERY mode with no remaining inventory, reservations or owned orders is safe to shut down.")
  assert.equal(result.data.safeToShutdown, true,
    "Shutdown is safe only after the GC inventory and owned orders are empty.")
  assert.equal(result.data.sellCoverage.activeLotCount, 0,
    "The shutdown proof must report that no originating-lot SELL coverage remains necessary.")
})

test("blocks GC STOP completion while sticky recovery requires consolidated SELL execution", async () => {
  const fixture = createFixture({
    gridState: {
      mode: "RECOVERY",
      activeLots: [{ lotId: "buy-fill-1" }],
      buyReservations: [],
    },
    orders: [],
  })
  const result = await fixture.workflow.stopAggressiveMarket({
    symbol: market.symbol,
    shutdownRecoveryOnly: true,
  })

  assert.equal(result.ok, false,
    "GC shutdown must remain blocked until consolidated recovery SELL execution is implemented.")
  assert.equal(fixture.stoppedMarkets.has(market.id), true,
    "A blocked shutdown must keep GC BUY admission closed.")
})


test("keeps GC STOP blocked when the latest production evaluation cannot prove complete SELL coverage", async () => {
  const fixture = createFixture({
    orders: [createOrder({
      clientOrderId: "gc-sell",
      side: "SELL",
    })],
  })
  fixture.ownershipByClientOrderId.set("gc-sell", {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    purpose: "GRID_SELL",
    inventoryLotId: "buy-fill-1",
  })
  fixture.dependencies.evaluateLatest = async () => ({
    ok: true,
    data: {
      decision: {
        action: "NO_ACTION",
        blockers: ["AGGRESSIVE_GRID_SELL_COVERAGE_RECONCILIATION_REQUIRED"],
      },
    },
  })

  const result = await fixture.workflow.stopAggressiveMarket({
    symbol: market.symbol,
    drainUserDataEvents: async () => {},
  })

  assert.equal(result.ok, false,
    "GC STOP must not accept an order-count match when production evaluation reports incomplete per-lot SELL coverage.")
  assert.equal(fixture.stoppedMarkets.has(market.id), true,
    "An unproven SELL must keep GC BUY admission closed.")
})


test("invalidates GC STOP coverage when a late SELL fill changes the canonical order after evaluation", async () => {
  const fixture = createFixture({
    orders: [createOrder({
      clientOrderId: "gc-sell",
      side: "SELL",
    })],
  })
  fixture.ownershipByClientOrderId.set("gc-sell", {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    purpose: "GRID_SELL",
    inventoryLotId: "buy-fill-1",
  })
  let drainCount = 0

  const result = await fixture.workflow.stopAggressiveMarket({
    symbol: market.symbol,
    drainUserDataEvents: async () => {
      drainCount += 1
      if (drainCount === 3) {
        fixture.dependencies.getOrders()[0].remainingQuantity = { amount: "0.4" }
      }
    },
  })

  assert.equal(result.ok, false,
    "A late SELL fill must invalidate the earlier coverage snapshot before GC STOP can complete.")
  assert.equal(fixture.stoppedMarkets.has(market.id), true,
    "A changed SELL quantity must keep GC BUY admission closed.")
})

