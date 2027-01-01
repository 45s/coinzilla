import test from "node:test"
import assert from "node:assert/strict"
import { Asset, Balance, CanonicalOrder, Commission, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { addDecimal } from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { Portfolio } from "../../../domain/portfolio/portfolio.js"
import { createOrderOwnership } from "../../../domain/orders/order-ownership.js"
import { createLegacyPositionMap } from "../domain/legacy-accounting-state.js"
import { OrderRegistry } from "../../../domain/orders/order-registry.js"
import {
  createLegacyPosition,
  createLegacyPositionAccounting,
} from "../domain/legacy-position.js"
import { createMixedSellFillAllocation } from "../domain/mixed-sell-fill-allocation.js"
import {
  createMixedSellFillReconciliation,
  stageMixedSellFillAllocation,
} from "../domain/mixed-sell-fill-reconciliation.js"
import {
  LegacyPositionReducerAccountingError,
  LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES,
} from "../domain/accounting-error.js"
import { createLegacyPositionReducerAccountingWorkflow } from "./create-accounting-workflow.js"
import { createConservativePortfolioWorkflow } from "../../../../test-support/conservative-portfolio-workflow.js"

const baseAsset = new Asset({
  id: "binance:ZRO",
  code: "ZRO",
})
const quoteAsset = new Asset({
  id: "binance:USDT",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "ZROUSDT",
  baseAsset,
  quoteAsset,
})
const positionId = "rs-position-1"
const strategyId = StrategyId.LEGACY_POSITION_REDUCER

function makeFill({ tradeId = "sell-1", quantity = "5.01", quoteQuantity = "10.5", price = "2", commissions = [] } = {}) {
  return new Fill({
    tradeId,
    brokerOrderId: "broker-sell-1",
    clientOrderId: "rs-sell-1",
    market,
    side: "SELL",
    price: new Money({
      amount: price,
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: quantity,
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: quoteQuantity,
      asset: quoteAsset,
    }),
    commissions,
    commissionStatus: "COMPLETE",
  })
}

function makeOrder({
  status = "OPEN",
  executedQuantity = "0",
  clientOrderId = "rs-sell-1",
  brokerOrderId = status === "PENDING" ? undefined : "broker-sell-1",
  side = "SELL",
} = {}) {
  return new CanonicalOrder({
    clientOrderId,
    brokerOrderId,
    market,
    side,
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "2",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "5.01",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: executedQuantity,
      asset: baseAsset,
    }),
    status,
    createdAt: 100,
    ...(status === "PENDING" ? {} : { acknowledgedAt: 101 }),
    updatedAt: 102,
    ...(["CANCELED", "EXPIRED", "REJECTED", "FILLED"].includes(status)
      ? { completedAt: 103 }
      : {}),
  })
}

function makeRegistry(order) {
  const ownership = createOrderOwnership({
    ownership: {
      strategyId,
      positionId,
      purpose: "RECOVERY_SELL",
      cycleId: "rs-cycle-1",
    },
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  return new OrderRegistry({
    orders: [order],
    ownerships: [ownership],
  })
}

function makeRecoveryBuyPortfolio() {
  const buyFill = new Fill({
    tradeId: "buy-1",
    brokerOrderId: "broker-buy-1",
    clientOrderId: "rs-buy-1",
    market,
    side: "BUY",
    price: new Money({
      amount: "2",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "5.01",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "10.02",
      asset: quoteAsset,
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
  return new Portfolio().applyFill({
    fill: buyFill,
    positionId,
    strategyId,
  }).portfolio
}

function makeContext({
  fill = makeFill(),
  terminalOrderStatus = "FILLED",
  executedQuantity,
  recoveryQuantity = "5",
  legacyQuantity = "0.01",
} = {}) {
  const portfolio = makeRecoveryBuyPortfolio()
  const openOrder = makeOrder()
  const rejectedWithoutExecution = terminalOrderStatus === "REJECTED"
  const effectiveFill = rejectedWithoutExecution ? undefined : fill
  const terminalOrder = makeOrder({
    status: terminalOrderStatus,
    executedQuantity: executedQuantity ??
      (effectiveFill ? effectiveFill.quantity.amount : "0"),
  })
  const openRegistry = makeRegistry(openOrder)
  const terminalRegistry = makeRegistry(terminalOrder)
  const allocation = effectiveFill
    ? createMixedSellFillAllocation({
        fill: effectiveFill,
        orderRegistry: terminalRegistry,
        recoveryQuantity,
        legacyQuantity,
      })
    : undefined
  let reconciliation = createMixedSellFillReconciliation({
    order: openOrder,
    orderRegistry: openRegistry,
  })
  if (allocation) {
    ({ reconciliation } = stageMixedSellFillAllocation({
      reconciliation,
      allocation,
    }))
  }
  return {
    portfolio,
    openRegistry,
    terminalOrder,
    reconciliation,
    fill: effectiveFill,
    allocation,
    fills: effectiveFill ? [effectiveFill] : [],
    allocations: allocation ? [allocation] : [],
    legacyPosition: createLegacyPosition({
      invested: "100",
      quantity: "50",
    }),
    legacyAccounting: createLegacyPositionAccounting(),
  }
}

function makeTransitionSnapshotInput() {
  return {
    marketMetadata: { market },
    pairConfig: {
      sellQuantity: "50",
      fees: {
        makerRate: "0",
        takerRate: "0.001",
      },
    },
    accountSnapshot: {
      balances: [
        new Balance({
          free: new Quantity({
            amount: "55.01",
            asset: baseAsset,
          }),
          locked: new Quantity({
            amount: "0",
            asset: baseAsset,
          }),
        }),
      ],
    },
    stopState: { status: "RUNNING" },
    strategyStopped: false,
    marketPaused: false,
    reconciliationComplete: true,
  }
}

function makeWorkflow({
  context,
  onOperationalStateLegacyPositionReducerMixedSellReconciled = async () => ({
    ok: true,
    data: { durable: true },
  }),
} = {}) {
  return createLegacyPositionReducerAccountingWorkflow({
    initialPortfolio: context.portfolio,
    initialOrderRegistry: context.openRegistry,
    initialLegacyPositions: [{
      market,
      position: context.legacyPosition,
      accounting: context.legacyAccounting,
    }],
    onOperationalStateLegacyPositionReducerMixedSellReconciled,
  })
}

test("keeps LPR accounting maps inside its workflow when composing mutable or frozen account state", () => {
  const sharedState = {
    portfolio: new Portfolio(),
    orderRegistry: OrderRegistry.empty(),
    legacyPositions: new Map(),
    updateQueue: Promise.resolve(),
  }
  const workflow = createLegacyPositionReducerAccountingWorkflow({ sharedState })

  for (const key of [
    "legacyPositionReducerBuyExecutionByCycle",
    "legacyPositionReducerSellReservations",
    "legacyPositionReducerCycleStates",
    "legacyPositionReducerCycleOutcomes",
  ]) {
    assert.equal(Object.hasOwn(sharedState, key), false,
      `The generic account state must not acquire the LPR-owned ${key} map.`)
  }
  assert.equal(workflow.getOrderRegistry(), sharedState.orderRegistry)
  assert.equal(workflow.getOrCreateCycleState({ marketId: market.id }).status, "ACCUMULATING",
    "The LPR workflow must initialize and use its private cycle-state map.")

  const frozenState = Object.freeze({
    portfolio: new Portfolio(),
    orderRegistry: OrderRegistry.empty(),
    legacyPositions: new Map(),
    updateQueue: Promise.resolve(),
  })
  const frozenWorkflow = createLegacyPositionReducerAccountingWorkflow({ sharedState: frozenState })
  assert.equal(frozenWorkflow.getOrderRegistry(), frozenState.orderRegistry)
  assert.equal(frozenWorkflow.getOrCreateCycleState({ marketId: market.id }).status, "ACCUMULATING",
    "The LPR workflow must compose over frozen generic account state without mutating it.")
})

test("keeps a stable current cycle identity until the cycle is completed", () => {
  let nextCycle = 0
  const workflow = createLegacyPositionReducerAccountingWorkflow({
    createCycleId: () => `rs-cycle-${++nextCycle}`,
  })

  const first = workflow.getOrCreateCycleState({
    marketId: market.id,
  })
  const repeated = workflow.getOrCreateCycleState({
    marketId: market.id,
  })

  assert.deepEqual(repeated, first)
  assert.equal(first.cycleId, "rs-cycle-1")
  assert.equal(first.status, "ACCUMULATING")
  assert.equal(workflow.getLatestBuyExecutionForMarket({
    marketId: market.id,
  }), undefined)
})

test("builds a normalized transition snapshot from active SELL and verified legacy Spot state", () => {
  const context = makeContext()
  const workflow = makeWorkflow({ context })
  const snapshot = workflow.getTransitionSnapshot(makeTransitionSnapshotInput())

  assert.equal(snapshot.cycleState.cycleId, "rs-cycle-1")
  assert.equal(snapshot.cycleState.status, "SELL_SUBMITTED")
  assert.equal(snapshot.recoveryPosition.quantity, "5.01")
  assert.equal(snapshot.recoveryPosition.spent, "10.02")
  assert.equal(snapshot.planInput.configuredLegacyQuantity, "50")
  assert.equal(snapshot.planInput.legacyRemainingQuantity, "50")
  assert.equal(snapshot.planInput.verifiedUnreservedLegacyQuantity, "50")
  assert.equal(snapshot.planInput.recoveryCostBasis, "10.02")
  assert.equal(snapshot.planInput.legacyAverageCost, "2")
  assert.equal(snapshot.pendingBuyCommitment, "0")
  assert.equal(snapshot.activeOrders[0].ownership.cycleId, "rs-cycle-1")
  assert.equal(snapshot.reconciliationComplete, true)
})

test("excludes known foreign strategy orders while preserving unowned active orders for fail-closed handling", () => {
  const context = makeContext()
  const recoveryBuyOrder = makeOrder({
    clientOrderId: "rs-buy-1",
    brokerOrderId: "broker-rs-buy-1",
    side: "BUY",
  })
  const conservativeBuyOrder = makeOrder({
    clientOrderId: "cg-buy-1",
    brokerOrderId: "broker-cg-buy-1",
    side: "BUY",
  })
  const externalBuyOrder = makeOrder({
    clientOrderId: "external-buy-1",
    brokerOrderId: "broker-external-buy-1",
    side: "BUY",
  })
  const recoveryOwnership = createOrderOwnership({
    ownership: {
      strategyId,
      positionId,
      purpose: "RECOVERY_BUY",
      cycleId: "rs-cycle-buy",
    },
    clientOrderId: recoveryBuyOrder.clientOrderId,
    brokerOrderId: recoveryBuyOrder.brokerOrderId,
  })
  const conservativeOwnership = createOrderOwnership({
    ownership: {
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "cg-position-1",
      purpose: "CONSERVATIVE_BUY",
      cycleId: "cg-cycle-1",
    },
    clientOrderId: conservativeBuyOrder.clientOrderId,
    brokerOrderId: conservativeBuyOrder.brokerOrderId,
  })
  const orderRegistry = new OrderRegistry({
    orders: [recoveryBuyOrder, conservativeBuyOrder, externalBuyOrder],
    ownerships: [recoveryOwnership, conservativeOwnership],
  })
  const workflow = makeWorkflow({
    context: {
      ...context,
      openRegistry: orderRegistry,
    },
  })
  const snapshot = workflow.getTransitionSnapshot(makeTransitionSnapshotInput())

  assert.deepEqual(
    snapshot.activeOrders.map((order) => order.clientOrderId),
    ["rs-buy-1", "external-buy-1"],
  )
  assert.equal(snapshot.activeOrders[0].ownership.strategyId, StrategyId.LEGACY_POSITION_REDUCER)
  assert.equal(snapshot.activeOrders[1].ownership, undefined)
  assert.equal(snapshot.pendingBuyCommitment, "10.02")
})

test("includes pending BUY quote commitment in the transition snapshot", () => {
  const context = makeContext()
  const order = makeOrder({
    clientOrderId: "rs-buy-1",
    brokerOrderId: "broker-buy-1",
    side: "BUY",
  })
  const ownership = createOrderOwnership({
    ownership: {
      strategyId,
      positionId,
      purpose: "RECOVERY_BUY",
      cycleId: "rs-cycle-buy",
    },
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  const workflow = makeWorkflow({
    context: {
      ...context,
      openRegistry: new OrderRegistry({
        orders: [order],
        ownerships: [ownership],
      }),
    },
  })
  const snapshot = workflow.getTransitionSnapshot(makeTransitionSnapshotInput())

  assert.equal(snapshot.cycleState.cycleId, "rs-cycle-buy")
  assert.equal(snapshot.cycleState.status, "ACCUMULATING")
  assert.equal(snapshot.pendingBuyCommitment, "10.02")
  assert.equal(snapshot.activeOrders[0].ownership.purpose, "RECOVERY_BUY")
})

test("creates a stable first-cycle snapshot when the market has no active orders or BUY fills", () => {
  let nextCycle = 0
  const context = makeContext()
  const workflow = createLegacyPositionReducerAccountingWorkflow({
    initialPortfolio: context.portfolio,
    initialOrderRegistry: new OrderRegistry(),
    initialLegacyPositions: [{
      market,
      position: context.legacyPosition,
      accounting: context.legacyAccounting,
    }],
    createCycleId: () => `new-cycle-${++nextCycle}`,
  })
  const snapshot = workflow.getTransitionSnapshot(makeTransitionSnapshotInput())

  assert.equal(snapshot.cycleState.cycleId, "new-cycle-1")
  assert.equal(snapshot.cycleState.status, "ACCUMULATING")
  assert.equal(snapshot.recoveryPosition, undefined)
  assert.equal(snapshot.pendingBuyCommitment, "0")
  assert.equal(workflow.getOrCreateCycleState({ marketId: market.id }).cycleId, "new-cycle-1")
})




function createReservedLegacyPositionReducerSellFixture() {
  const context = makeContext()
  const workflow = makeWorkflow({
    context: {
      ...context,
      openRegistry: new OrderRegistry(),
    },
  })
  const ownership = createOrderOwnership({
    ownership: {
      strategyId,
      positionId,
      purpose: "RECOVERY_SELL",
      cycleId: "rs-cycle-1",
    },
    clientOrderId: "rs-sell-1",
    brokerOrderId: "broker-sell-1",
  })
  return {
    workflow,
    ownership,
    order: makeOrder(),
  }
}

test("reserves one durable LPR SELL per cycle before shared order registration", async () => {
  const { workflow, ownership, order } = createReservedLegacyPositionReducerSellFixture()
  const withoutDurableIntent = await workflow.reserveSellCycle({
    order,
    ownership,
    durableIntent: false,
  })
  assert.equal(
    withoutDurableIntent.ok,
    false,
    "A process-local reservation must never substitute for the durable submission intent.",
  )
  const reserved = await workflow.reserveSellCycle({
    order,
    ownership,
    durableIntent: true,
  })
  assert.equal(reserved.ok, true, "A durable SELL intent must permit the matching cycle reservation.")
  assert.equal(reserved.data.durable, true, "The reservation must confirm its durable intent boundary.")
  assert.equal(
    workflow.getOrderRegistry().getActiveOrders().length,
    0,
    "The cycle reservation must exist before the order enters the shared registry.",
  )
  assert.equal(
    workflow.getReservedSellCycle({ cycleId: "rs-cycle-1" }).clientOrderId,
    "rs-sell-1",
    "The reserved cycle must point to the exact owned SELL client order.",
  )
})

test("rejects a second SELL reservation for the same recovery cycle", async () => {
  const { workflow, ownership, order } = createReservedLegacyPositionReducerSellFixture()
  await workflow.reserveSellCycle({
    order,
    ownership,
    durableIntent: true,
  })
  const duplicateOwnership = createOrderOwnership({
    ownership: {
      strategyId,
      positionId,
      purpose: "RECOVERY_SELL",
      cycleId: "rs-cycle-1",
    },
    clientOrderId: "rs-sell-2",
    brokerOrderId: "broker-sell-2",
  })
  const duplicate = await workflow.reserveSellCycle({
    order: makeOrder({
      clientOrderId: "rs-sell-2",
      brokerOrderId: "broker-sell-2",
    }),
    ownership: duplicateOwnership,
    durableIntent: true,
  })
  assert.equal(duplicate.ok, false, "A second SELL must not reserve the same recovery cycle.")
  assert.equal(duplicate.errors[0].code, "RS_MIXED_SELL_RESERVATION_CONFLICT", "Duplicate cycle reservations must expose the stable accounting conflict code.")
  assert.match(duplicate.errors[0].message, /already reserved/i, "The duplicate reservation error must explain the conflict.")
})


function assertSuccessfulTerminalMixedSellCommit({ workflow, result } = {}) {
  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(result.data.applied, true,
    "A fully reconciled mixed SELL must apply both immutable accounting projections.")
  assert.equal(result.data.profitability.recovery.eligible, true,
    "The recovery gate must use allocated net recovery proceeds and the pre-commit recovery cost basis.")
  assert.equal(result.data.profitability.legacy.eligible, true,
    "The legacy gate must independently use the fixed average cost and allocated legacy debit/proceeds.")
  assert.equal(workflow.getPortfolio().getPosition({ positionId }).baseQuantity.amount, "0.01",
    "Only the recovery-allocated SELL quantity may debit the recovery Position.")
  assert.equal(workflow.getLegacyPosition({ marketId: market.id }).remainingQuantity, "49.99",
    "Only the legacy-allocated SELL quantity may debit authorized legacy inventory.")
  assert.equal(workflow.getOrderRegistry().getActiveOrders().length, 0,
    "The central SELL reservation must be released only after both projections commit.")
  assert.equal(workflow.getReservedSellCycle({ cycleId: "rs-cycle-1" }), undefined,
    "The cycle-scoped SELL reservation must release only after both accounting projections commit.")
  const cycleOutcome = workflow.getCycleOutcome({ cycleId: "rs-cycle-1" })
  assert.equal(cycleOutcome.status, "CLOSED",
    "A fully reconciled profitable mixed SELL must close its cycle.")
  assert.equal(workflow.getCycleStateForMarket({ marketId: market.id }).status, "CLOSED",
    "The market cycle state must publish the same terminal CLOSED outcome.")
  assert.equal(workflow.getCycleStateForMarket({ marketId: market.id }).sellOrderIdentity.clientOrderId, "rs-sell-1",
    "The published cycle state must retain the canonical sole-SELL identity.")
  assert.equal(workflow.getCycleStateForMarket({ marketId: market.id }).terminalOrderStatus, "FILLED",
    "The published cycle state must retain the authoritative terminal order status.")
  assert.equal(workflow.getCycleStateForMarket({ marketId: market.id }).terminalReconciled, true,
    "The published cycle state must expose completed canonical reconciliation.")
  assert.equal(workflow.getCycleStateForMarket({ marketId: market.id }).profitabilityEligible, true,
    "The published cycle state must expose the independently evaluated profitability result.")
  const nextCycle = workflow.getOrCreateCycleState({ marketId: market.id })
  assert.notEqual(nextCycle.cycleId, "rs-cycle-1",
    "A new cycle may be allocated only after the prior mixed SELL has fully reconciled and closed.")
  assert.equal(nextCycle.status, "ACCUMULATING",
    "A fully reconciled profitable cycle may transition to a fresh accumulating cycle.")
}

async function reserveLegacyPositionReducerSell({ workflow, openOrder } = {}) {
  const ownership = createOrderOwnership({
    ownership: {
      strategyId,
      positionId,
      purpose: "RECOVERY_SELL",
      cycleId: "rs-cycle-1",
    },
    clientOrderId: openOrder.clientOrderId,
    brokerOrderId: openOrder.brokerOrderId,
  })
  return workflow.reserveSellCycle({
    order: openOrder,
    ownership,
    durableIntent: true,
  })
}

async function ensureLegacyPositionReducerSellReserved({ workflow, context } = {}) {
  const cycleState = workflow.getCycleStateForMarket({ marketId: market.id })
  if (["SELL_SUBMITTED", "RECONCILIATION_REQUIRED"].includes(cycleState?.status)) {
    return
  }
  const openOrder = context.openRegistry.getOrder({
    clientOrderId: context.terminalOrder.clientOrderId,
  })
  const reservation = await reserveLegacyPositionReducerSell({
    workflow,
    openOrder,
  })
  if (reservation?.ok !== true) {
    throw reservation?.errors?.[0] ?? new Error("Legacy Position Reducer SELL reservation was not created")
  }
}

async function reconcileTerminalMixedSell({ workflow, context, minProfit = "0.2" } = {}) {
  await ensureLegacyPositionReducerSellReserved({
    workflow,
    context,
  })
  return workflow.reconcileTerminalMixedSell({
    reconciliation: context.reconciliation,
    terminalOrder: context.terminalOrder,
    canonicalFills: context.fills,
    canonicalFillAllocations: context.allocations,
    minProfit,
  })
}

test("commits reconciled LPR projections and releases the shared SELL reservation atomically", async () => {
  const context = makeContext()
  const workflow = makeWorkflow({ context })
  const openOrder = context.openRegistry.getOrder({ clientOrderId: "rs-sell-1" })
  const reservation = await reserveLegacyPositionReducerSell({
    workflow,
    openOrder,
  })

  assert.equal(reservation.ok, true, reservation.errors?.[0]?.message)
  assert.equal(
    workflow.getReservedSellCycle({ cycleId: "rs-cycle-1" }).clientOrderId,
    openOrder.clientOrderId,
    "The cycle reservation must retain the exact SELL identity until terminal reconciliation commits.",
  )
  assert.equal(workflow.getOrderRegistry().getActiveOrders().length, 1,
    "An open LPR SELL must remain in the shared reservation registry before terminal reconciliation.")
  const result = await reconcileTerminalMixedSell({
    workflow,
    context,
  })
  assertSuccessfulTerminalMixedSellCommit({
    workflow,
    result,
  })
})

test("reconciles a canonical terminal SELL from its durable reserved allocation plan", async () => {
  const context = makeContext()
  const workflow = makeWorkflow({ context })
  const order = context.openRegistry.getOrder({
    clientOrderId: context.terminalOrder.clientOrderId,
  })
  const ownership = context.openRegistry.getOwnership({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  const reserved = await workflow.reserveSellCycle({
    order,
    ownership,
    sellPlan: {
      quantity: "5.01",
      recoverySellQuantity: "5",
      legacySellQuantity: "0.01",
      minProfit: "0.2",
    },
    durableIntent: true,
  })
  assert.equal(reserved.ok, true, reserved.errors?.[0]?.message)

  const result = await workflow.reconcileTerminalMixedSellFromCanonicalOrder({
    order: context.terminalOrder,
    canonicalFills: context.fills,
  })

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(result.data.applied, true)
  assert.equal(workflow.getReservedSellCycle({ cycleId: "rs-cycle-1" }), undefined)
  assert.equal(workflow.getCycleOutcome({ cycleId: "rs-cycle-1" }).status, "CLOSED")
})

test("rejects canonical terminal reconciliation when the durable reservation has no SELL plan", async () => {
  const context = makeContext()
  const workflow = makeWorkflow({ context })
  await ensureLegacyPositionReducerSellReserved({
    workflow,
    context,
  })

  const result = await workflow.reconcileTerminalMixedSellFromCanonicalOrder({
    order: context.terminalOrder,
    canonicalFills: context.fills,
  })

  assert.equal(result.ok, false, "Terminal reconciliation must fail when the durable reservation lacks its original allocation plan.")
  assert.equal(result.errors[0].code, "RS_MIXED_SELL_RESERVATION_MISSING", "A missing durable allocation plan must expose the stable reservation-missing code.")
  assert.match(result.errors[0].message, /missing its original allocation plan/, "The error must identify the missing allocation-plan fact.")
  assert.equal(workflow.getReservedSellCycle({ cycleId: "rs-cycle-1" }).clientOrderId, "rs-sell-1", "The reservation must remain active after incomplete terminal reconciliation.")
})

test("keeps both accounting projections and the SELL reservation unchanged when durable reconciliation commit fails", async () => {
  const context = makeContext()
  const workflow = makeWorkflow({
    context,
    onOperationalStateLegacyPositionReducerMixedSellReconciled: async () => ({
      ok: false,
      errors: [new Error("durable fact append failed")],
    }),
  })
  const openOrder = context.openRegistry.getOrder({
    clientOrderId: "rs-sell-1",
  })
  const ownership = createOrderOwnership({
    ownership: {
      strategyId,
      positionId,
      purpose: "RECOVERY_SELL",
      cycleId: "rs-cycle-1",
    },
    clientOrderId: openOrder.clientOrderId,
    brokerOrderId: openOrder.brokerOrderId,
  })
  await workflow.reserveSellCycle({
    order: openOrder,
    ownership,
    durableIntent: true,
  })
  const portfolioBefore = workflow.getPortfolio()
  const legacyBefore = workflow.getLegacyPosition({ marketId: market.id })
  const registryBefore = workflow.getOrderRegistry()

  const result = await reconcileTerminalMixedSell({
    workflow,
    context,
  })

  assert.equal(result.ok, false, "A failed durable reconciliation append must abort the terminal accounting transition.")
  assert.equal(result.errors[0].code, "RS_MIXED_SELL_DURABLE_FACT_COMMIT_FAILED", "A durable append failure must expose a stable Legacy Position Reducer error code.")
  assert.match(result.errors[0].cause.message, /durable fact append failed/, "The original durable append failure must remain available as the native cause.")
  assert.equal(workflow.getPortfolio(), portfolioBefore, "Portfolio publication must wait for durable reconciliation.")
  assert.equal(workflow.getLegacyPosition({ marketId: market.id }), legacyBefore, "Legacy accounting publication must wait for durable reconciliation.")
  assert.equal(workflow.getOrderRegistry(), registryBefore, "The terminal OrderRegistry projection must not publish after a failed append.")
  assert.equal(workflow.getOrderRegistry().getActiveOrders().length, 1, "The failed append must leave the prior active order registered.")
  assert.equal(
    workflow.getReservedSellCycle({ cycleId: "rs-cycle-1" }).clientOrderId,
    openOrder.clientOrderId,
  )
})

test("keeps the SELL reservation and both projections unchanged when terminal fill history is incomplete", async () => {
  const context = makeContext()
  const workflow = makeWorkflow({ context })
  const portfolioBefore = workflow.getPortfolio()
  const legacyBefore = workflow.getLegacyPosition({ marketId: market.id })
  const registryBefore = workflow.getOrderRegistry()

  await ensureLegacyPositionReducerSellReserved({
    workflow,
    context,
  })
  const result = await workflow.reconcileTerminalMixedSell({
    reconciliation: context.reconciliation,
    terminalOrder: context.terminalOrder,
    canonicalFills: [],
    canonicalFillAllocations: [],
    minProfit: "0.2",
  })

  assert.equal(result.ok, false, "An executed terminal order without its complete canonical Fill history must fail closed.")
  assert.equal(workflow.getPortfolio(), portfolioBefore,
    "Failed terminal reconciliation must not mutate the shared Portfolio.")
  assert.equal(workflow.getLegacyPosition({ marketId: market.id }), legacyBefore,
    "Failed terminal reconciliation must not mutate the legacy projection.")
  assert.equal(workflow.getOrderRegistry(), registryBefore,
    "A failed projection commit must keep the order active so its base reservation is not released.")
  assert.equal(workflow.getOrderRegistry().getActiveOrders().length, 1,
    "The unresolved SELL must continue reserving its unfilled quantity.")
})

test("exposes separately tracked legacy quote proceeds to the shared account snapshot baseline", async () => {
  const context = makeContext()
  const workflow = makeWorkflow({ context })
  const result = await reconcileTerminalMixedSell({
    workflow,
    context,
  })

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.deepEqual(workflow.getAdditionalTrackedQuoteCashFlow(), [{
    assetId: quoteAsset.id,
    amount: result.data.legacyAccounting.realizedQuoteProceeds,
  }], "The snapshot baseline must include net legacy proceeds without seeding them into Portfolio.")
})

test("exposes only verified untracked Spot legacy quantity outside the shared Portfolio", async () => {
  const context = makeContext()
  const workflow = makeWorkflow({ context })
  const result = await reconcileTerminalMixedSell({
    workflow,
    context,
  })

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  const balance = new Balance({
    free: new Quantity({
      amount: "50",
      asset: baseAsset,
    }),
    locked: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
  })
  const additionalTracked = workflow.getAdditionalTrackedBaseQuantity({
    balances: [balance],
    portfolio: workflow.getPortfolio(),
  })

  assert.deepEqual(additionalTracked, [{
    assetId: baseAsset.id,
    amount: "49.99",
  }], "Only remaining operator-authorized legacy quantity beyond aggregate Portfolio inventory may be exposed as tracked Spot custody.")
  assert.equal(workflow.getPortfolio().getPosition({ positionId }).baseQuantity.amount, "0.01",
    "Verified legacy Spot inventory must never be seeded into the recovery Portfolio.")
})

test("fails closed when the legacy Spot base asset is missing from the authoritative account snapshot", () => {
  const context = makeContext()
  const workflow = makeWorkflow({ context })
  assert.throws(
    () => workflow.getAdditionalTrackedBaseQuantity({
      balances: [],
      portfolio: workflow.getPortfolio(),
    }),
    /omits an authorized base asset/i,
    "A missing account balance must not be treated as zero or as verified legacy custody.",
  )
})

test("fails closed when a terminal SELL has no registered LPR ownership", async () => {
  const context = makeContext()
  const openOrder = context.openRegistry.getOrder({
    clientOrderId: context.terminalOrder.clientOrderId,
  })
  const unownedRegistry = new OrderRegistry({
    orders: [openOrder],
  })
  const workflow = makeWorkflow({
    context: {
      ...context,
      openRegistry: unownedRegistry,
    },
  })

  const result = await workflow.reconcileTerminalMixedSell({
    reconciliation: context.reconciliation,
    terminalOrder: context.terminalOrder,
    canonicalFills: [context.fill],
    canonicalFillAllocations: [context.allocation],
    minProfit: "0.2",
  })

  assert.equal(result.ok, false,
    "A terminal SELL without registered LPR ownership must not reconcile legacy accounting.")
  assert.equal(
    result.errors[0].code,
    LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.OWNERSHIP_MISSING,
  )
  assert.equal(result.errors[0].context.clientOrderId, context.terminalOrder.clientOrderId,
    "The ownership error must retain the exact terminal client-order identity.")
  assert.equal(result.errors[0].context.brokerOrderId, context.terminalOrder.brokerOrderId,
    "The ownership error must retain the exact terminal broker-order identity.")
})

test("treats a repeated terminal LPR accounting event as an exact no-op", async () => {
  const context = makeContext()
  const workflow = makeWorkflow({ context })
  await ensureLegacyPositionReducerSellReserved({
    workflow,
    context,
  })
  const input = {
    reconciliation: context.reconciliation,
    terminalOrder: context.terminalOrder,
    canonicalFills: [context.fill],
    canonicalFillAllocations: [context.allocation],
    minProfit: "0.2",
  }

  const [first, replay] = await Promise.all([
    workflow.reconcileTerminalMixedSell(input),
    workflow.reconcileTerminalMixedSell(input),
  ])
  assert.equal(first.ok, true, first.errors?.[0]?.message)
  assert.equal(replay.ok, true, replay.errors?.[0]?.message)
  const portfolioAfterFirst = workflow.getPortfolio()
  const legacyPositionAfterFirst = workflow.getLegacyPosition({ marketId: market.id })
  const legacyAccountingAfterFirst = workflow.getLegacyAccounting({ marketId: market.id })
  const registryAfterFirst = workflow.getOrderRegistry()

  assert.equal(replay.ok, true, replay.errors?.[0]?.message)
  assert.equal(replay.data.duplicate, true,
    "An identical terminal fill replay must be classified as a duplicate.")
  assert.equal(workflow.getPortfolio(), portfolioAfterFirst,
    "A replay must preserve the exact shared Portfolio snapshot.")
  assert.equal(workflow.getLegacyPosition({ marketId: market.id }), legacyPositionAfterFirst,
    "A replay must preserve the exact legacy Position snapshot.")
  assert.equal(workflow.getLegacyAccounting({ marketId: market.id }), legacyAccountingAfterFirst,
    "A replay must preserve the exact legacy P&L snapshot.")
  assert.equal(workflow.getOrderRegistry(), registryAfterFirst,
    "A replay must not release or recreate the terminal order reservation a second time.")
})

test("accounts a loss-making legacy allocation without vetoing a profitable mixed SELL", async () => {
  const context = makeContext()
  const legacyPosition = createLegacyPosition({
    invested: "150",
    quantity: "50",
  })
  const workflow = createLegacyPositionReducerAccountingWorkflow({
    initialPortfolio: context.portfolio,
    initialOrderRegistry: context.openRegistry,
    initialLegacyPositions: [{
      market,
      position: legacyPosition,
      accounting: createLegacyPositionAccounting(),
    }],
    onOperationalStateLegacyPositionReducerMixedSellReconciled: async () => ({
      ok: true,
      data: { durable: true },
    }),
  })

  const result = await reconcileTerminalMixedSell({
    workflow,
    context,
  })

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(result.data.applied, true,
    "Confirmed exchange executions are accounted even though the legacy allocation is individually loss-making.")
  assert.equal(result.data.profitability.recovery.eligible, true,
    "The recovery allocation remains profitable.")
  assert.equal(result.data.profitability.legacy.eligible, false,
    "The legacy allocation must independently fail its non-loss profitability gate.")
  assert.equal(result.data.profitability.cycle.eligible, true,
    "The combined cycle result remains visible even though one allocation gate fails.")
  assert.equal(result.data.profitability.eligible, true,
    "Public eligibility depends on recovery and combined-cycle profitability, not legacy allocation break-even.")
  assert.equal(workflow.getLegacyPosition({ marketId: market.id }).remainingQuantity, "49.99",
    "Actual legacy base debit must still be recorded after a loss-making execution.")
  assert.equal(workflow.getActiveOrders().length, 0,
    "A fully reconciled terminal order releases its reservation after actual fills are committed, even when profitability is ineligible.")
})


test("commits actual fills when the combined cycle misses minProfit", async () => {
  const context = makeContext()
  const legacyPosition = createLegacyPosition({
    invested: "150",
    quantity: "50",
  })
  const workflow = createLegacyPositionReducerAccountingWorkflow({
    initialPortfolio: context.portfolio,
    initialOrderRegistry: context.openRegistry,
    initialLegacyPositions: [{
      market,
      position: legacyPosition,
      accounting: createLegacyPositionAccounting(),
    }],
    onOperationalStateLegacyPositionReducerMixedSellReconciled: async () => ({
      ok: true,
      data: { durable: true },
    }),
  })

  const result = await reconcileTerminalMixedSell({
    workflow,
    context,
    minProfit: "1",
  })

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(result.data.applied, true,
    "Confirmed exchange executions must always be accounted even when the combined profitability target is missed.")
  assert.equal(result.data.profitability.recovery.eligible, false,
    "Recovery allocation must independently fail when it does not meet minProfit.")
  assert.equal(result.data.profitability.legacy.eligible, false,
    "Legacy allocation eligibility must remain independently visible.")
  assert.equal(result.data.profitability.cycle.eligible, false,
    "The combined cycle must fail when total net profit is below minProfit.")
  assert.equal(result.data.profitability.eligible, false,
    "The public eligibility result must require every applicable profitability gate.")
  assert.equal(workflow.getLegacyPosition({ marketId: market.id }).remainingQuantity, "49.99",
    "Actual legacy base debit must still be recorded after a loss-making execution.")
  assert.equal(workflow.getActiveOrders().length, 0,
    "A fully reconciled terminal order releases its reservation even when realized profitability is below its gate.")
})

test("allocates quote, base and valued third-asset commissions before independent profitability", async () => {
  const feeAsset = new Asset({
    id: "binance:BNB",
    code: "BNB",
  })
  const fill = makeFill({
    commissions: [
      new Commission({
        amount: new Money({
          amount: "0.001",
          asset: quoteAsset,
        }),
      }),
      new Commission({
        amount: new Money({
          amount: "0.001",
          asset: baseAsset,
        }),
      }),
      new Commission({
        amount: new Money({
          amount: "0.01",
          asset: feeAsset,
        }),
        quoteValue: new Money({
          amount: "0.02",
          asset: quoteAsset,
        }),
      }),
    ],
  })
  const context = makeContext({ fill })
  const workflow = makeWorkflow({ context })
  const result = await reconcileTerminalMixedSell({
    workflow,
    context,
  })

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(result.data.profitability.legacy.baseDebit, "0.010001996007984031936127744510978044",
    "Legacy historical cost must include the exact proportional base commission debit.")
  assert.equal(
    addDecimal({
      left: result.data.profitability.recovery.netQuoteProceeds,
      right: result.data.profitability.legacy.netQuoteProceeds,
    }),
    "10.479",
    "Combined net proceeds must subtract the actual quote fee and reliably valued third-asset fee exactly once.",
  )
  assert.equal(
    result.data.legacyAccounting.realizedQuoteProceeds,
    result.data.profitability.legacy.netQuoteProceeds,
    "The legacy accounting projection and profitability calculation must use the same allocated net quote proceeds.",
  )
})

test("rejects inconsistent restored legacy basis before exposing custody providers", () => {
  const context = makeContext()
  assert.throws(
    () => createLegacyPositionReducerAccountingWorkflow({
      initialPortfolio: context.portfolio,
      initialOrderRegistry: context.openRegistry,
      initialLegacyPositions: [{
        market,
        position: Object.freeze({
          ...context.legacyPosition,
          averageCost: "3",
        }),
        accounting: context.legacyAccounting,
      }],
    }),
    /original invested\/quantity basis/,
    "Restored legacy state must preserve the original operator-declared average cost.",
  )
})


function makeRecoveryBuyOrder({
  targetMarket = market,
  clientOrderId = "rs-buy-1",
  brokerOrderId = "broker-buy-1",
} = {}) {
  return new CanonicalOrder({
    clientOrderId,
    brokerOrderId,
    market: targetMarket,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "2",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "5.01",
      asset: targetMarket.baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: targetMarket.baseAsset,
    }),
    status: "OPEN",
    createdAt: 100,
    acknowledgedAt: 101,
    updatedAt: 101,
  })
}

function makeRecoveryBuyFill({
  tradeId,
  brokerOrderId = "broker-buy-1",
  clientOrderId = "rs-buy-1",
  targetMarket = market,
  quantity,
  quoteQuantity,
} = {}) {
  return new Fill({
    tradeId,
    brokerOrderId,
    clientOrderId,
    market: targetMarket,
    side: "BUY",
    price: new Money({
      amount: "2",
      asset: targetMarket.quoteAsset,
    }),
    quantity: new Quantity({
      amount: quantity,
      asset: targetMarket.baseAsset,
    }),
    quoteQuantity: new Money({
      amount: quoteQuantity,
      asset: quoteAsset,
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

function makeRecoveryBuyRegistry({ order, targetPositionId = positionId } = {}) {
  const ownership = createOrderOwnership({
    ownership: {
      strategyId,
      positionId: targetPositionId,
      purpose: "RECOVERY_BUY",
      cycleId: "rs-cycle-1",
    },
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  return new OrderRegistry({
    orders: [order],
    ownerships: [ownership],
  })
}

async function assertMissingLprClientOrderIdFillUsesBrokerIdentity({ order } = {}) {
  const workflow = createLegacyPositionReducerAccountingWorkflow({
    initialPortfolio: new Portfolio(),
    initialOrderRegistry: makeRecoveryBuyRegistry({ order }),
  })
  const result = await workflow.applyBuyFill({
    fill: makeRecoveryBuyFill({
      tradeId: "rs-buy-fill-missing-client-id",
      clientOrderId: null,
      quantity: "1",
      quoteQuantity: "2",
    }),
  })
  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(result.data.applied, true)
  assert.equal(result.data.ownership.clientOrderId, order.clientOrderId)
  assert.equal(workflow.getPortfolio().getPosition({ positionId }).baseQuantity.amount, "1")
}

async function assertMismatchedLprClientOrderIdIsRejected({ workflow } = {}) {
  const result = await workflow.applyBuyFill({
    fill: makeRecoveryBuyFill({
      tradeId: "rs-buy-fill-wrong-client",
      clientOrderId: "unowned-client-order",
      quantity: "1",
      quoteQuantity: "2",
    }),
  })
  assert.equal(result.ok, false)
}


async function assertLprBuyFillReplayIsIdempotent({ workflow, firstFill } = {}) {
  const portfolioAfterFills = workflow.getPortfolio()
  const duplicate = await workflow.applyBuyFill({ fill: firstFill })
  const replayedWorkflow = createLegacyPositionReducerAccountingWorkflow({
    initialPortfolio: portfolioAfterFills,
    initialOrderRegistry: workflow.getOrderRegistry(),
  })
  const replayed = await replayedWorkflow.applyBuyFill({ fill: firstFill })
  assert.equal(duplicate.ok, true, duplicate.errors?.[0]?.message)
  assert.equal(duplicate.data.applied, false)
  assert.equal(duplicate.data.duplicate, true)
  assert.equal(duplicate.data.portfolio, portfolioAfterFills)
  assert.equal(replayed.ok, true, replayed.errors?.[0]?.message)
  assert.equal(replayed.data.duplicate, true)
  assert.equal(replayed.data.portfolio, portfolioAfterFills)
  return portfolioAfterFills
}

test("applies LPR BUY fills to the registered Position exactly once and rejects mismatched order identity", async () => {
  const order = makeRecoveryBuyOrder()
  const workflow = createLegacyPositionReducerAccountingWorkflow({
    initialPortfolio: new Portfolio(),
    initialOrderRegistry: makeRecoveryBuyRegistry({ order }),
  })
  await assertMissingLprClientOrderIdFillUsesBrokerIdentity({ order })

  const firstFill = makeRecoveryBuyFill({
    tradeId: "rs-buy-fill-1",
    quantity: "2.5",
    quoteQuantity: "5",
  })
  const secondFill = makeRecoveryBuyFill({
    tradeId: "rs-buy-fill-2",
    quantity: "2.51",
    quoteQuantity: "5.02",
  })

  const first = await workflow.applyBuyFill({ fill: firstFill })
  const second = await workflow.applyBuyFill({ fill: secondFill })
  const portfolioAfterFills = await assertLprBuyFillReplayIsIdempotent({
    workflow,
    firstFill,
  })
  const mismatched = await workflow.applyBuyFill({
    fill: makeRecoveryBuyFill({
      tradeId: "rs-buy-fill-wrong-broker",
      brokerOrderId: "unowned-broker-order",
      quantity: "1",
      quoteQuantity: "2",
    }),
  })
  const position = workflow.getPortfolio().getPosition({ positionId })
  await assertMismatchedLprClientOrderIdIsRejected({ workflow })

  assert.equal(first.ok, true, first.errors?.[0]?.message)
  assert.equal(first.data.applied, true)
  assert.equal(second.ok, true, second.errors?.[0]?.message)
  assert.equal(second.data.applied, true)
  assert.equal(position.strategyId, strategyId)
  assert.equal(position.baseQuantity.amount, "5.01")
  assert.equal(position.spent.amount, "10.02",
    "Accumulated LPR BUY basis must use the actual quote quantities of both canonical fills.")
  assert.equal(workflow.getPortfolio().appliedFillIds.length, 2)
  assert.equal(first.data.ownership.cycleId, "rs-cycle-1")
  assert.equal(mismatched.ok, false,
    "A Fill attributed to a different broker order must fail closed.")
  assert.equal(workflow.getPortfolio(), portfolioAfterFills,
    "A rejected Fill must not mutate the LPR Portfolio.")
})


function makePendingRecoveryBuyOrder({ clientOrderId = "rs-buy-pending" } = {}) {
  return new CanonicalOrder({
    ...(clientOrderId === null ? {} : { clientOrderId }),
    market,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "2",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "5.01",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "PENDING",
    createdAt: 100,
    updatedAt: 100,
  })
}

function makeAcknowledgedRecoveryBuyOrder({ pendingOrder, brokerOrderId = "broker-buy-ack" } = {}) {
  return new CanonicalOrder({
    clientOrderId: pendingOrder.clientOrderId,
    brokerOrderId,
    market: pendingOrder.market,
    side: pendingOrder.side,
    type: pendingOrder.type,
    limitPrice: pendingOrder.limitPrice,
    originalQuantity: pendingOrder.originalQuantity,
    executedQuantity: pendingOrder.executedQuantity,
    status: "OPEN",
    createdAt: pendingOrder.createdAt,
    acknowledgedAt: 101,
    updatedAt: 101,
  })
}

function makeLegacyPositionReducerVwapBuyOrder() {
  return new CanonicalOrder({
    clientOrderId: "rs-buy-vwap-1",
    brokerOrderId: "broker-rs-buy-vwap-1",
    market,
    side: "BUY",
    type: "LIMIT",
    limitPrice: new Money({
      amount: "6",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "3",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "OPEN",
    createdAt: 100,
    acknowledgedAt: 101,
    updatedAt: 102,
  })
}

function makeLegacyPositionReducerVwapFills({ buyOrder } = {}) {
  return [
    new Fill({
      tradeId: "rs-buy-vwap-fill-1",
      brokerOrderId: buyOrder.brokerOrderId,
      clientOrderId: buyOrder.clientOrderId,
      market,
      side: "BUY",
      price: new Money({
        amount: "5",
        asset: quoteAsset,
      }),
      quantity: new Quantity({
        amount: "2",
        asset: baseAsset,
      }),
      quoteQuantity: new Money({
        amount: "10",
        asset: quoteAsset,
      }),
      commissions: [],
      commissionStatus: "COMPLETE",
    }),
    new Fill({
      tradeId: "rs-buy-vwap-fill-2",
      brokerOrderId: buyOrder.brokerOrderId,
      clientOrderId: buyOrder.clientOrderId,
      market,
      side: "BUY",
      price: new Money({
        amount: "6",
        asset: quoteAsset,
      }),
      quantity: new Quantity({
        amount: "1",
        asset: baseAsset,
      }),
      quoteQuantity: new Money({
        amount: "6",
        asset: quoteAsset,
      }),
      commissions: [],
      commissionStatus: "COMPLETE",
    }),
  ]
}

function makeLegacyPositionReducerVwapWorkflow({ buyOrder } = {}) {
  const ownership = createOrderOwnership({
    ownership: {
      strategyId,
      positionId,
      purpose: "RECOVERY_BUY",
      cycleId: "rs-cycle-vwap-1",
    },
    clientOrderId: buyOrder.clientOrderId,
    brokerOrderId: buyOrder.brokerOrderId,
  })
  return createLegacyPositionReducerAccountingWorkflow({
    initialPortfolio: new Portfolio(),
    initialOrderRegistry: new OrderRegistry({
      orders: [buyOrder],
      ownerships: [ownership],
    }),
    initialLegacyPositions: [],
    onOperationalStateExecutionFill: async () => ({
      ok: true,
      data: { durable: true },
    }),
  })
}

test("tracks cycle-scoped actual BUY execution VWAP from distinct canonical fills", async () => {
  const buyOrder = makeLegacyPositionReducerVwapBuyOrder()
  const workflow = makeLegacyPositionReducerVwapWorkflow({ buyOrder })
  const fills = makeLegacyPositionReducerVwapFills({ buyOrder })

  for (const fill of fills) {
    const result = await workflow.applyBuyFill({
      order: buyOrder,
      fill,
    })
    assert.equal(result.ok, true, result.errors?.[0]?.message)
  }
  const duplicateFill = await workflow.applyBuyFill({
    order: buyOrder,
    fill: fills[0],
  })
  assert.equal(duplicateFill.ok, true, duplicateFill.errors?.[0]?.message)
  assert.equal(workflow.getBuyExecutionQuantity({ cycleId: "rs-cycle-vwap-1" }), "3")
  assert.equal(workflow.getBuyExecutionVwap({ cycleId: "rs-cycle-vwap-1" }), "5.333333333333333333")
  assert.equal(workflow.getBuyExecutionVwap({ cycleId: "different-cycle" }), undefined)
  const executionState = workflow.getBuyExecutionState({ cycleId: "rs-cycle-vwap-1" })
  assert.equal(executionState.quantity, "3",
    "The cycle execution snapshot must expose the exact accumulated canonical BUY quantity.")
  assert.equal(executionState.vwap, "5.333333333333333333",
    "The cycle execution snapshot must expose the same canonical-fill VWAP as the direct accessor.")
  assert.equal(workflow.getBuyExecutionState({ cycleId: "different-cycle" }), undefined,
    "A missing cycle must not fabricate a BUY execution snapshot.")
})

test("exposes LPR submission callbacks that preserve ownership across acknowledgement, uncertainty, rejection and deferral", () => {
  const ownership = {
    strategyId,
    positionId,
    purpose: "RECOVERY_BUY",
    cycleId: "rs-cycle-callbacks",
  }
  const workflow = createLegacyPositionReducerAccountingWorkflow()
  const callbacks = workflow.getExecutionCallbacks()
  const pendingOrder = makePendingRecoveryBuyOrder()

  callbacks.onPendingOrder({
    order: pendingOrder,
    ownership,
  })
  assert.deepEqual(workflow.getOrderRegistry().getOwnership({ clientOrderId: pendingOrder.clientOrderId }), {
    clientOrderId: pendingOrder.clientOrderId,
    ...ownership,
  })

  callbacks.onAcknowledgedOrder({
    order: makeAcknowledgedRecoveryBuyOrder({ pendingOrder }),
  })
  callbacks.onSubmissionFailure({
    order: pendingOrder,
    outcome: "UNKNOWN",
    ownership,
  })
  assert.equal(workflow.getOrderRegistry().getOrder({ clientOrderId: pendingOrder.clientOrderId }).status, "UNKNOWN")
  assert.deepEqual(workflow.getOrderRegistry().getOwnership({ brokerOrderId: "broker-buy-ack" }).positionId, positionId)

  const rejectedWorkflow = createLegacyPositionReducerAccountingWorkflow()
  const rejectedCallbacks = rejectedWorkflow.getExecutionCallbacks()
  const rejectedOrder = makePendingRecoveryBuyOrder({ clientOrderId: "rs-buy-rejected" })
  rejectedCallbacks.onPendingOrder({
    order: rejectedOrder,
    ownership,
  })
  rejectedCallbacks.onSubmissionFailure({
    order: rejectedOrder,
    outcome: "REJECTED",
    ownership,
  })
  assert.equal(rejectedWorkflow.getOrderRegistry().getOrder({ clientOrderId: rejectedOrder.clientOrderId }), undefined)
  assert.equal(rejectedWorkflow.getOrderRegistry().getOwnership({ clientOrderId: rejectedOrder.clientOrderId }), undefined)

  const deferredWorkflow = createLegacyPositionReducerAccountingWorkflow()
  const deferredCallbacks = deferredWorkflow.getExecutionCallbacks()
  const deferredOrder = makePendingRecoveryBuyOrder({ clientOrderId: "rs-buy-deferred" })
  deferredCallbacks.onPendingOrder({
    order: deferredOrder,
    ownership,
  })
  deferredCallbacks.onSubmissionDeferred({
    order: deferredOrder,
    registered: true,
    ownership,
  })
  assert.equal(deferredWorkflow.getOrderRegistry().getOrder({ clientOrderId: deferredOrder.clientOrderId }), undefined)
})


test("migrates historical legacy accounting when Fill IDs predate fingerprints", () => {
  const context = makeContext()
  const accounting = {
    ...context.legacyAccounting,
    appliedFillIds: ["historical-fill-1"],
  }
  delete accounting.appliedFillFingerprints

  const positions = createLegacyPositionMap([{
    market,
    position: context.legacyPosition,
    accounting,
  }])
  const restored = positions.get(market.id).accounting

  assert.deepEqual(restored.appliedFillIds, ["historical-fill-1"])
  assert.deepEqual(restored.appliedFillFingerprints, [])
})

test("rejects malformed restored legacy Fill identity records", () => {
  const context = makeContext()
  const accounting = {
    ...context.legacyAccounting,
    appliedFillIds: ["fill-1"],
    appliedFillFingerprints: [{
      id: "fill-2",
      fillFingerprint: "fill-fingerprint",
      allocationFingerprint: "allocation-fingerprint",
    }],
  }

  assert.throws(
    () => createLegacyPositionReducerAccountingWorkflow({
      initialPortfolio: context.portfolio,
      initialOrderRegistry: context.openRegistry,
      initialLegacyPositions: [{
        market,
        position: context.legacyPosition,
        accounting,
      }],
    }),
    (error) => error instanceof LegacyPositionReducerAccountingError &&
      !(error instanceof TypeError) &&
      error.code === LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.FILL_IDENTITY_INVALID,
    "Malformed restored Fill identity records must fail closed instead of recursing or being accepted.",
  )
})


test("persists a BUY execution fact before publishing LPR Portfolio accounting", async () => {
  const order = makeRecoveryBuyOrder()
  const fill = makeRecoveryBuyFill({
    tradeId: "rs-buy-durable-1",
    quantity: "5.01",
    quoteQuantity: "10.02",
  })
  const persistenceCalls = []
  const workflow = createLegacyPositionReducerAccountingWorkflow({
    initialPortfolio: new Portfolio(),
    initialOrderRegistry: makeRecoveryBuyRegistry({ order }),
    onOperationalStateExecutionFill: async ({ fill: received }) => {
      persistenceCalls.push(received)
      assert.equal(workflow.getPortfolio().positions.length, 0,
        "LPR Portfolio state must remain unchanged while the durable fill append is pending.")
      return {
        ok: true,
        data: { durable: true },
      }
    },
  })

  const applied = await workflow.applyBuyFill({ fill })
  const duplicate = await workflow.applyBuyFill({ fill })

  assert.equal(applied.ok, true, applied.errors?.[0]?.message)
  assert.equal(applied.data.applied, true)
  assert.equal(duplicate.ok, true, duplicate.errors?.[0]?.message)
  assert.equal(duplicate.data.duplicate, true)
  assert.deepEqual(persistenceCalls, [fill],
    "A replayed canonical Fill must not append a second durable execution fact.")
  assert.equal(workflow.getPortfolio().getPosition({ positionId }).spent.amount, "10.02")
})

test("does not publish LPR BUY accounting when the durable execution-fill append fails", async () => {
  const order = makeRecoveryBuyOrder()
  const fill = makeRecoveryBuyFill({
    tradeId: "rs-buy-durable-failure",
    quantity: "5.01",
    quoteQuantity: "10.02",
  })
  const workflow = createLegacyPositionReducerAccountingWorkflow({
    initialPortfolio: new Portfolio(),
    initialOrderRegistry: makeRecoveryBuyRegistry({ order }),
    onOperationalStateExecutionFill: async () => ({
      ok: false,
      errors: [new Error("execution fact fsync failed")],
    }),
  })

  const result = await workflow.applyBuyFill({ fill })

  assert.equal(result.ok, false,
    "A BUY Fill must not be committed to the LPR Portfolio before its durable fact is confirmed.")
  assert.match(result.errors[0].message, /execution fact fsync failed/)
  assert.equal(workflow.getPortfolio().positions.length, 0)
  assert.deepEqual(workflow.getPortfolio().appliedFillIds, [])
})


function createSharedAccountWorkflowFixture() {
  const buyOrder = makeRecoveryBuyOrder()
  const sharedState = {
    portfolio: new Portfolio(),
    recoveryLedgers: new Map(),
    orderRegistry: makeRecoveryBuyRegistry({ order: buyOrder }),
    legacyPositions: new Map(),
    legacyPositionReducerBuyExecutionByCycle: new Map(),
    updateQueue: Promise.resolve(),
  }
  const conservative = createConservativePortfolioWorkflow({
    sharedState,
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
    logger: {},
  })
  const legacyPositionReducer = createLegacyPositionReducerAccountingWorkflow({ sharedState })
  const recoveryBuyFill = makeRecoveryBuyFill({
    tradeId: "shared-account-rs-buy",
    quantity: "5.01",
    quoteQuantity: "10.02",
  })
  const conservativeBuyFill = new Fill({
    tradeId: "shared-account-cg-buy",
    brokerOrderId: "broker-shared-cg-buy",
    clientOrderId: "cg-shared-buy",
    market,
    side: "BUY",
    price: new Money({
      amount: "2",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "1",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "2",
      asset: quoteAsset,
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
  return {
    sharedState,
    conservative,
    legacyPositionReducer,
    recoveryBuyFill,
    conservativeBuyFill,
  }
}

test("initializes operator-authorized legacy positions once in the shared account workflow", async () => {
  const sharedState = {
    portfolio: new Portfolio(),
    recoveryLedgers: new Map(),
    orderRegistry: OrderRegistry.empty(),
    legacyPositions: new Map(),
    legacyPositionReducerBuyExecutionByCycle: new Map(),
    updateQueue: Promise.resolve(),
  }
  const workflow = createLegacyPositionReducerAccountingWorkflow({ sharedState })
  const record = {
    market,
    position: createLegacyPosition({
      invested: "50",
      quantity: "10",
    }),
    accounting: createLegacyPositionAccounting(),
  }

  const initialized = await workflow.initializeLegacyPositions({
    records: [record],
  })

  assert.equal(initialized.ok, true, initialized.errors?.[0]?.message)
  assert.equal(initialized.data.initialized, 1)
  assert.deepEqual(workflow.getLegacyPosition({ marketId: market.id }), record.position)
  assert.deepEqual(workflow.getLegacyAccounting({ marketId: market.id }), record.accounting)

  const duplicate = await workflow.initializeLegacyPositions({
    records: [record],
  })

  assert.equal(duplicate.ok, false)
  assert.match(duplicate.errors[0].message, /already has a Position/i)
  assert.deepEqual(workflow.getLegacyPosition({ marketId: market.id }), record.position)
})

for (const terminalOrderStatus of ["CANCELED", "EXPIRED"]) {
  test(`keeps a reconciled ${terminalOrderStatus} Legacy Position Reducer SELL unresolved`, async () => {
    const partialFill = makeFill({
      quantity: "2.5",
      quoteQuantity: "10.5",
      price: "4.2",
    })
    const context = makeContext({
      fill: partialFill,
      terminalOrderStatus,
      executedQuantity: "2.5",
      recoveryQuantity: "2.49",
      legacyQuantity: "0.01",
    })
    const workflow = makeWorkflow({ context })
    const openOrder = context.openRegistry.getOrder({ clientOrderId: "rs-sell-1" })
    const reservation = await reserveLegacyPositionReducerSell({
      workflow,
      openOrder,
    })
    assert.equal(reservation.ok, true, reservation.errors?.[0]?.message)

    const result = await reconcileTerminalMixedSell({
    workflow,
    context,
  })
    assert.equal(result.ok, true, result.errors?.[0]?.message)
    assert.equal(result.data.profitability.eligible, true,
      "The partial CANCELED/EXPIRED fixture must be profitable so terminal status alone controls cycle closure.")
    const cycleState = workflow.getCycleStateForMarket({ marketId: market.id })
    assert.equal(cycleState.status, "UNRESOLVED",
      "Only a FILLED terminal SELL may close the Legacy Position Reducer cycle.")
    assert.equal(cycleState.terminalOrderStatus, terminalOrderStatus,
      "The canonical cycle state must retain the exact non-FILLED terminal status.")
    assert.equal(cycleState.terminalReconciled, true,
      "The terminal partial-fill history must remain explicitly reconciled.")
    assert.equal(cycleState.profitabilityEligible, true,
      "The canonical state must retain profitability without confusing it with terminal status.")
    assert.equal(cycleState.sellOrderIdentity.clientOrderId, openOrder.clientOrderId,
      "The unresolved cycle must retain its one SELL identity.")
  })
}


test("releases a reconciled profitable partial SELL for an explicitly authorized replacement", async () => {
  const partialFill = makeFill({
    quantity: "2.5",
    quoteQuantity: "10.5",
    price: "4.2",
  })
  const context = makeContext({
    fill: partialFill,
    terminalOrderStatus: "CANCELED",
    executedQuantity: "2.5",
    recoveryQuantity: "2.49",
    legacyQuantity: "0.01",
  })
  const workflow = makeWorkflow({ context })
  const openOrder = context.openRegistry.getOrder({ clientOrderId: "rs-sell-1" })
  const reservation = await reserveLegacyPositionReducerSell({
    workflow,
    openOrder,
  })
  assert.equal(reservation.ok, true, reservation.errors?.[0]?.message)

  const result = await workflow.reconcileTerminalMixedSell({
    reconciliation: context.reconciliation,
    terminalOrder: context.terminalOrder,
    canonicalFills: context.fills,
    canonicalFillAllocations: context.allocations,
    minProfit: "0.2",
    replacementAuthorized: true,
  })

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(result.data.profitability.eligible, true,
    "The partial SELL must pass the independent profitability gates before replacement is allowed.")
  const cycleState = workflow.getCycleStateForMarket({ marketId: market.id })
  assert.equal(cycleState.status, "ACCUMULATING",
    "A fully reconciled, profitable repricing cancellation must release the active SELL slot.")
  assert.equal(cycleState.sellOrderIdentity, null,
    "The canceled SELL identity must no longer be represented as active.")
  assert.equal(workflow.getActiveOrders().length, 0,
    "The canceled SELL reservation must be released before its replacement is submitted.")
})

async function assertZeroFillRejectedLegacyPositionReducerTerminal({
  workflow,
  context,
  durableFacts,
}) {
  const result = await reconcileTerminalMixedSell({
    workflow,
    context,
  })
  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(result.data.applied, true,
    "The terminal lifecycle transition must commit even though there are no fill projections.")
  assert.equal(result.data.accountingApplied, false,
    "A zero-fill REJECTED order must not claim that Portfolio or legacy fill accounting changed.")
  assert.equal(result.data.duplicate, false)
  assert.equal(result.data.profitability, undefined)

  const cycleState = workflow.getCycleStateForMarket({
    marketId: market.id,
  })
  assert.equal(cycleState.status, "UNRESOLVED")
  assert.equal(cycleState.terminalOrderStatus, "REJECTED")
  assert.equal(cycleState.terminalReconciled, true)
  assert.equal(cycleState.profitabilityEligible, false)
  assert.equal(workflow.getReservedSellCycle({
    cycleId: "rs-cycle-1",
  }), undefined)
  assert.equal(workflow.getOrderRegistry().getOrder({
    clientOrderId: "rs-sell-1",
  }).status, "REJECTED")
  assert.deepEqual(workflow.getPortfolio(), context.portfolio)
  assert.deepEqual(workflow.getLegacyPosition({
    marketId: market.id,
  }), context.legacyPosition)
  assert.equal(durableFacts.length, 1)
  assert.equal(durableFacts[0].accountingApplied, false)
  assert.deepEqual(durableFacts[0].canonicalFills, [])

  const duplicate = await reconcileTerminalMixedSell({
    workflow,
    context,
  })
  assert.equal(duplicate.ok, true, duplicate.errors?.[0]?.message)
  assert.equal(duplicate.data.applied, false)
  assert.equal(duplicate.data.duplicate, true)
  assert.equal(durableFacts.length, 1,
    "Replaying the zero-fill terminal boundary must not append a second durable fact.")
}

test("commits a zero-fill REJECTED Legacy Position Reducer SELL as reconciled UNRESOLVED", async () => {
  const context = makeContext({
    terminalOrderStatus: "REJECTED",
    executedQuantity: "0",
  })
  const durableFacts = []
  const workflow = makeWorkflow({
    context,
    onOperationalStateLegacyPositionReducerMixedSellReconciled: async (fact) => {
      durableFacts.push(fact)
      return {
        ok: true,
        data: {
          durable: true,
        },
      }
    },
  })
  const openOrder = context.openRegistry.getOrder({
    clientOrderId: "rs-sell-1",
  })
  const reservation = await reserveLegacyPositionReducerSell({
    workflow,
    openOrder,
  })
  assert.equal(reservation.ok, true, reservation.errors?.[0]?.message)
  await assertZeroFillRejectedLegacyPositionReducerTerminal({
    workflow,
    context,
    durableFacts,
  })
})

test("keeps a FILLED but under-target Legacy Position Reducer SELL unresolved", async () => {
  const context = makeContext()
  const workflow = makeWorkflow({ context })
  const openOrder = context.openRegistry.getOrder({ clientOrderId: "rs-sell-1" })
  const reservation = await reserveLegacyPositionReducerSell({
      workflow,
      openOrder,
    })
  assert.equal(reservation.ok, true, reservation.errors?.[0]?.message)

  const result = await reconcileTerminalMixedSell({
    workflow,
    context,
    minProfit: "0.5",
  })
  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(result.data.profitability.eligible, false,
    "The fixture must miss the approved absolute quote-asset profit threshold.")
  const cycleState = workflow.getCycleStateForMarket({ marketId: market.id })
  assert.equal(cycleState.status, "UNRESOLVED",
    "A FILLED SELL below the profitability threshold must not close the cycle.")
  assert.equal(cycleState.terminalOrderStatus, "FILLED")
  assert.equal(cycleState.terminalReconciled, true)
  assert.equal(cycleState.profitabilityEligible, false)
})

function createAdditionalTestMarket() {
  const additionalBaseAsset = new Asset({
    id: "binance:SOL",
    code: "SOL",
  })
  return new Market({
    venue: "binance",
    symbol: "SOLUSDT",
    baseAsset: additionalBaseAsset,
    quoteAsset,
  })
}

function makeConservativeBuyFill({ targetMarket, tradeId } = {}) {
  return new Fill({
    tradeId,
    brokerOrderId: `broker-${tradeId}`,
    clientOrderId: tradeId,
    market: targetMarket,
    side: "BUY",
    price: new Money({
      amount: "2",
      asset: targetMarket.quoteAsset,
    }),
    quantity: new Quantity({
      amount: "1",
      asset: targetMarket.baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "2",
      asset: targetMarket.quoteAsset,
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

async function assertConcurrentStrategyAccounting({ recoveryMarket, conservativeMarket, scenario } = {}) {
  const recoveryOrder = makeRecoveryBuyOrder({
    targetMarket: recoveryMarket,
    clientOrderId: `rs-buy-${scenario}`,
    brokerOrderId: `broker-rs-buy-${scenario}`,
  })
  const sharedState = {
    portfolio: new Portfolio(),
    recoveryLedgers: new Map(),
    orderRegistry: makeRecoveryBuyRegistry({
      order: recoveryOrder,
      targetPositionId: `rs-position-${scenario}`,
    }),
    legacyPositions: new Map(),
    legacyPositionReducerBuyExecutionByCycle: new Map(),
    updateQueue: Promise.resolve(),
  }
  const conservative = createConservativePortfolioWorkflow({
    sharedState,
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
    logger: {},
  })
  const legacyPositionReducer = createLegacyPositionReducerAccountingWorkflow({ sharedState })
  const recoveryFill = makeRecoveryBuyFill({
    tradeId: `rs-fill-${scenario}`,
    brokerOrderId: recoveryOrder.brokerOrderId,
    clientOrderId: recoveryOrder.clientOrderId,
    targetMarket: recoveryMarket,
    quantity: "5.01",
    quoteQuantity: "10.02",
  })
  const conservativeFill = makeConservativeBuyFill({
    targetMarket: conservativeMarket,
    tradeId: `cg-fill-${scenario}`,
  })

  const [recoveryResult, conservativeResult] = await Promise.all([
    legacyPositionReducer.applyBuyFill({ fill: recoveryFill }),
    conservative.updateTradingAccounting({ fill: conservativeFill }),
  ])

  assert.equal(recoveryResult.ok, true, recoveryResult.errors?.[0]?.message)
  assert.equal(conservativeResult.ok, true, conservativeResult.errors?.[0]?.message)
  assert.strictEqual(conservative.getPortfolio(), legacyPositionReducer.getPortfolio(),
    "Both strategies must publish into the exact same account Portfolio instance.")
  assert.equal(sharedState.portfolio.positions.length, 2,
    "Concurrent strategy fills must create two independently owned Positions.")
  assert.equal(sharedState.portfolio.appliedFillIds.length, 2,
    "Both canonical fills must be accounted exactly once.")
  assert.equal(sharedState.portfolio.getPosition({
    marketId: recoveryMarket.id,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: `rs-position-${scenario}`,
  }).baseQuantity.amount, "5.01",
  "The LPR fill must update only its owned Position with its exact base quantity.")
  assert.equal(sharedState.portfolio.getPosition({
    marketId: conservativeMarket.id,
    strategyId: StrategyId.COIN_GRABBER,
  }).baseQuantity.amount, "1",
  "The CG fill must update only its owned Position with its exact base quantity.")
}

test("accounts concurrent CG and LPR fills on the same market without cross-attribution", async () => {
  await assertConcurrentStrategyAccounting({
    recoveryMarket: market,
    conservativeMarket: market,
    scenario: "same-market",
  })
})

test("accounts concurrent CG and LPR fills on different markets within one account", async () => {
  await assertConcurrentStrategyAccounting({
    recoveryMarket: market,
    conservativeMarket: createAdditionalTestMarket(),
    scenario: "different-markets",
  })
})

test("Conservative and LPR accounting workflows can share one serialized account Portfolio", async () => {
  const fixture = createSharedAccountWorkflowFixture()
  const { sharedState, conservative, legacyPositionReducer } = fixture
  const rsResult = await legacyPositionReducer.applyBuyFill({ fill: fixture.recoveryBuyFill })
  const cgResult = await conservative.updateTradingAccounting({ fill: fixture.conservativeBuyFill })

  assert.equal(rsResult.ok, true, rsResult.errors?.[0]?.message)
  assert.equal(cgResult.ok, true, cgResult.errors?.[0]?.message)
  assert.equal(conservative.getPortfolio(), legacyPositionReducer.getPortfolio())
  assert.equal(conservative.getPortfolio(), sharedState.portfolio)
  assert.equal(legacyPositionReducer.getOrderRegistry(), sharedState.orderRegistry)
  assert.equal(
    conservative.getPortfolio().getPosition({
      marketId: market.id,
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    }).baseQuantity.amount,
    "5.01",
  )
  assert.equal(
    conservative.getPortfolio().getPosition({
      marketId: market.id,
      strategyId: StrategyId.COIN_GRABBER,
    }).baseQuantity.amount,
    "1",
  )
})


test("RS-008-018-B: concurrent same-market CG and LPR fills retain independent Positions", async () => {
  await assertConcurrentStrategyAccounting({
    recoveryMarket: market,
    conservativeMarket: market,
    scenario: "RS-008-018-B",
  })
})

async function createSellReservationWorkflow({ order, ownership, sellPlan } = {}) {
  const workflow = createLegacyPositionReducerAccountingWorkflow({
    initialPortfolio: makeRecoveryBuyPortfolio(),
    initialOrderRegistry: OrderRegistry.empty(),
    initialLegacyPositions: [{
      market,
      position: createLegacyPosition({
        invested: "100",
        quantity: "50",
      }),
      accounting: createLegacyPositionAccounting(),
    }],
  })
  if (sellPlan) {
    await workflow.reserveSellCycle({
      order,
      ownership,
      durableIntent: true,
      sellPlan,
    })
  }
  workflow.getExecutionCallbacks().onPendingOrder({
    order,
    ownership,
  })
  return workflow
}

function createPartiallyFilledSellOrder({ order, executedAmount } = {}) {
  return {
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    market: order.market,
    side: order.side,
    status: "PARTIALLY_FILLED",
    executedQuantity: new Quantity({
      amount: executedAmount,
      asset: baseAsset,
    }),
  }
}

test("returns the remaining legacy quantity owned by the matching active SELL reservation", async () => {
  const order = makeOrder({ status: "PENDING" })
  const ownership = createOrderOwnership({
    ownership: {
      strategyId,
      positionId,
      purpose: "RECOVERY_SELL",
      cycleId: "rs-cycle-1",
    },
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  const workflow = createLegacyPositionReducerAccountingWorkflow({
    initialPortfolio: makeRecoveryBuyPortfolio(),
    initialOrderRegistry: OrderRegistry.empty(),
    initialLegacyPositions: [{
      market,
      position: createLegacyPosition({
        invested: "100",
        quantity: "50",
      }),
      accounting: createLegacyPositionAccounting(),
    }],
  })
  const reserved = await workflow.reserveSellCycle({
    order,
    ownership,
    durableIntent: true,
    sellPlan: {
      quantity: "5.01",
      recoverySellQuantity: "4.008",
      legacySellQuantity: "1.002",
      minProfit: "0.1",
    },
  })
  assert.equal(reserved.ok, true)
  workflow.getExecutionCallbacks().onPendingOrder({
    order,
    ownership,
  })

  const partiallyFilledOrder = createPartiallyFilledSellOrder({
    order,
    executedAmount: "1.0025",
  })
  assert.equal(workflow.getRemainingLegacySellReservationQuantity({ order: partiallyFilledOrder }), "0.8015")
  const snapshot = workflow.getTransitionSnapshot(makeTransitionSnapshotInput())
  assert.equal(snapshot.planInput.verifiedUnreservedLegacyQuantity, "48.998",
    "The current SELL reservation must be excluded from unreserved legacy custody.")
  const reservationBeforePreview = workflow.getReservedSellCycle({ cycleId: "rs-cycle-1" })
  const previewInput = workflow.getSellPlanPreviewInput({ snapshot })
  const reservationAfterPreview = workflow.getReservedSellCycle({ cycleId: "rs-cycle-1" })
  assert.deepEqual(reservationAfterPreview, reservationBeforePreview,
    "A hypothetical SELL-plan preview must not mutate the durable reservation.")
  assert.equal(previewInput.verifiedUnreservedLegacyQuantity, "50",
    "The target preview must restore only the current SELL's remaining legacy reservation.")
})

test("fails closed when the active SELL legacy reservation is missing or over-consumed", async () => {
  const order = makeOrder({ status: "PENDING" })
  const ownership = createOrderOwnership({
    ownership: {
      strategyId,
      positionId,
      purpose: "RECOVERY_SELL",
      cycleId: "rs-cycle-1",
    },
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  const missingWorkflow = await createSellReservationWorkflow({
    order,
    ownership,
  })
  assert.throws(
    () => missingWorkflow.getRemainingLegacySellReservationQuantity({ order }),
    (error) => error.code === LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RESERVATION_MISSING,
  )

  const reservedOrder = makeOrder({ status: "PENDING" })
  const reservedOwnership = createOrderOwnership({
    ownership: {
      strategyId,
      positionId,
      purpose: "RECOVERY_SELL",
      cycleId: "rs-cycle-1",
    },
    clientOrderId: reservedOrder.clientOrderId,
    brokerOrderId: reservedOrder.brokerOrderId,
  })
  const workflow = await createSellReservationWorkflow({
    order: reservedOrder,
    ownership: reservedOwnership,
    sellPlan: {
      quantity: "5.01",
      recoverySellQuantity: "5",
      legacySellQuantity: "0.01",
      minProfit: "0.1",
    },
  })
  const overConsumedOrder = {
    clientOrderId: reservedOrder.clientOrderId,
    brokerOrderId: reservedOrder.brokerOrderId,
    market: reservedOrder.market,
    side: reservedOrder.side,
    status: reservedOrder.status,
    executedQuantity: new Quantity({
      amount: "5.02",
      asset: baseAsset,
    }),
  }
  assert.throws(
    () => workflow.getRemainingLegacySellReservationQuantity({ order: overConsumedOrder }),
    (error) => error.code === LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RECONCILIATION_INVALID,
  )
})


test("recovers the serialized workflow queue after a previously rejected queue promise", async () => {
  const sharedState = {
    portfolio: new Portfolio(),
    orderRegistry: OrderRegistry.empty(),
    legacyPositions: new Map(),
    updateQueue: Promise.reject(new Error("prior transition queue failure")),
  }
  const workflow = createLegacyPositionReducerAccountingWorkflow({ sharedState })

  await assert.rejects(
    workflow.initializeLegacyPositions({ records: [] }),
    /prior transition queue failure/,
    "The first operation must observe the previously rejected serialization boundary.",
  )
  const recovered = await workflow.initializeLegacyPositions({ records: [] })
  assert.equal(recovered.ok, true,
    "A failed prior queue task must not permanently poison subsequent serialized accounting operations.")
  assert.deepEqual(recovered.data, { initialized: 0 })
})
