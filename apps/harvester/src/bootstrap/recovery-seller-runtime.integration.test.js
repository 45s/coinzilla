import assert from "node:assert/strict"
import test from "node:test"
import {
  Asset,
  Balance,
  CanonicalOrder,
  Fill,
  Market,
  Money,
  Quantity,
  TradingRules,
} from "@coinzilla/entities"
import { Portfolio } from "../domain/portfolio/portfolio.js"
import { multiplyDecimal } from "@coinzilla/utils"
import { OrderRegistry } from "../domain/orders/order-registry.js"
import { createMixedSellFillAllocation } from "../domain/strategies/recovery-seller/mixed-sell-fill-allocation.js"
import {
  createMixedSellFillReconciliation,
  stageMixedSellFillAllocation,
} from "../domain/strategies/recovery-seller/mixed-sell-fill-reconciliation.js"
import {
  createLegacyPosition,
  createLegacyPositionAccounting,
} from "../domain/strategies/recovery-seller/legacy-position.js"
import { createRecoverySellerRuntimeDispatch } from "./create-recovery-seller-runtime-dispatch.js"
import { createRecoverySellerAccountingWorkflow } from "../use-cases/create-recovery-seller-accounting-workflow.js"
import { createRecoverySellerOrderSubmitter } from "../use-cases/create-recovery-seller-order-submitter.js"
import { createRecoverySellerStopWorkflow } from "../use-cases/create-recovery-seller-stop-workflow.js"
import { runRecoverySellerApplicationScenario } from "../../test/scenarios/recovery-seller/runners/run-application-scenario.js"
import { recoverySellerSimpleCycleScenario } from "../../test/scenarios/recovery-seller/registry/index.js"

const baseAsset = new Asset({
  id: "zro",
  code: "ZRO",
})
const quoteAsset = new Asset({
  id: "usdt",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "ZROUSDT",
  baseAsset,
  quoteAsset,
})
const marketMetadata = {
  market,
  orderType: "LIMIT_MAKER",
  supportedOrderTypes: [
    "LIMIT_MAKER",
    "LIMIT",
  ],
  tradingRules: new TradingRules({
    market,
    constraints: [
      {
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: new Money({
          amount: "0.001",
          asset: quoteAsset,
        }),
      },
      {
        type: "QUANTITY_INCREMENT",
        status: "SUPPORTED",
        value: new Quantity({
          amount: "0.01",
          asset: baseAsset,
        }),
      },
      {
        type: "MIN_QUANTITY",
        status: "SUPPORTED",
        value: new Quantity({
          amount: "0.01",
          asset: baseAsset,
        }),
      },
      {
        type: "MIN_NOTIONAL",
        status: "SUPPORTED",
        value: new Money({
          amount: "5",
          asset: quoteAsset,
        }),
      },
    ],
  }),
}

function createStore() {
  const records = []
  return {
    records,
    append: async (fact) => {
      records.push(fact)
      return {
        ok: true,
        data: {
          durable: true,
          record: fact,
        },
      }
    },
    readAll: async () => ({
      ok: true,
      data: {
        records: [...records],
      },
    }),
  }
}

function createSharedState() {
  return {
    portfolio: new Portfolio(),
    recoveryLedgers: new Map(),
    orderRegistry: OrderRegistry.empty(),
    legacyPositions: new Map(),
    recoverySellerBuyExecutionByCycle: new Map(),
    recoverySellerSellReservations: new Map(),
    recoverySellerCycleStates: new Map(),
    recoverySellerCycleOutcomes: new Map(),
    updateQueue: Promise.resolve(),
  }
}

function createAccountSnapshot() {
  return {
    balances: [
      new Balance({
        free: new Quantity({
          amount: "100",
          asset: baseAsset,
        }),
        locked: new Quantity({
          amount: "0",
          asset: baseAsset,
        }),
      }),
      new Balance({
        free: new Quantity({
          amount: "1000",
          asset: quoteAsset,
        }),
        locked: new Quantity({
          amount: "0",
          asset: quoteAsset,
        }),
      }),
    ],
  }
}

function createOfflineBroker({ placeOrderFailure = false } = {}) {
  let acknowledgedOrder
  let nextBrokerOrderId = 0
  return {
    getAcknowledgedOrder: () => acknowledgedOrder,
    broker: {
      providerInstanceId: "binance-offline-integration",
      providerType: "binance",
      accountId: "offline-integration-account",
      placeOrder: async ({ order }) => {
        acknowledgedOrder = new CanonicalOrder({
          clientOrderId: order.clientOrderId,
          brokerOrderId: `offline-broker-order-${++nextBrokerOrderId}`,
          providerInstanceId: "binance-offline-integration",
          providerType: "binance",
          accountId: "offline-integration-account",
          market,
          side: order.side,
          type: order.type,
          limitPrice: new Money({
            amount: order.price,
            asset: quoteAsset,
          }),
          originalQuantity: new Quantity({
            amount: order.quantity,
            asset: baseAsset,
          }),
          executedQuantity: new Quantity({
            amount: "0",
            asset: baseAsset,
          }),
          status: "OPEN",
          createdAt: 1,
          acknowledgedAt: 2,
          updatedAt: 2,
        })
        if (placeOrderFailure) {
          throw new Error("offline simulated acknowledgement timeout")
        }
        return {
          ok: true,
          data: acknowledgedOrder,
        }
      },
    },
  }
}

function createSubmitterFixture({ store, accounting, stopWorkflow, broker }) {
  const unresolved = []
  const submit = createRecoverySellerOrderSubmitter({
    broker,
    recoverySellerAccountingWorkflow: accounting,
    onDurableSubmissionIntent: async (fact) => store.append({
      factType: "ORDER_SUBMISSION_INTENT",
      data: fact,
    }),
    onDurableSubmissionOutcome: async (fact) => store.append({
      factType: "ORDER_SUBMISSION_OUTCOME",
      data: fact,
    }),
    onUnresolvedSubmission: async (fact) => {
      unresolved.push(fact)
      return stopWorkflow.latch({
        explanation: "Offline integration observed an unresolved submission",
        orderIdentity: {
          clientOrderId: fact.order?.clientOrderId,
        },
      })
    },
    onSellReserved: async ({
      order,
      ownership,
      durableIntent,
    }) =>
      accounting.reserveSellCycle({
        order,
        ownership,
        durableIntent,
      }),
    canSubmit: () => true,
  })
  return {
    submit,
    unresolved,
  }
}

function createDispatchFixture({ accounting, stopWorkflow }) {
  const pairConfig = {
    enabled: true,
    investment: "100",
    orderQuantity: "5",
    sellQuantity: "50",
    minProfit: 0.01,
    priceStepPercent: "0.05",
    makerPercent: "0",
    takerPercent: "0",
  }
  return createRecoverySellerRuntimeDispatch({
    recoverySellerWorkflow: accounting,
    recoverySellerStopWorkflow: stopWorkflow,
    recoverySellerPairs: {
      ZROUSDT: pairConfig,
    },
    getRecoverySellerMarketMetadata: async () => marketMetadata,
    getAccountSnapshot: async () => createAccountSnapshot(),
   })
}

async function createIntegrationFixture({ placeOrderFailure = false } = {}) {
  const store = createStore()
  const stopResult = await createRecoverySellerStopWorkflow({
    operationalStateStore: store,
  })
  assert.equal(stopResult.ok, true, stopResult.errors?.[0]?.message)
  const stopWorkflow = stopResult.data
  const sharedState = createSharedState()
  let cycleSequence = 0
  const accounting = createRecoverySellerAccountingWorkflow({
    sharedState,
    createCycleId: () => `integration-cycle-${++cycleSequence}`,
    onOperationalStateExecutionFill: async (fact) => store.append({
      factType: "EXECUTION_FILL",
      data: fact,
    }),
    onOperationalStateRecoverySellerMixedSellReconciled: async (fact) => store.append({
      factType: "MIXED_SELL_RECONCILED",
      data: fact,
    }),
  })
  const legacyInitialized = await accounting.initializeLegacyPositions({
    records: [
      {
        market,
        position: createLegacyPosition({
          invested: "100",
          quantity: "50",
        }),
        accounting: createLegacyPositionAccounting(),
      },
    ],
  })
  assert.equal(legacyInitialized.ok, true, legacyInitialized.errors?.[0]?.message)
  const offlineBroker = createOfflineBroker({ placeOrderFailure })
  const submitter = createSubmitterFixture({
    store,
    accounting,
    stopWorkflow,
    broker: offlineBroker.broker,
  })
  const dispatch = createDispatchFixture({
    accounting,
    stopWorkflow,
  })
  return {
    store,
    stopWorkflow,
    accounting,
    sharedState,
    offlineBroker,
    submitter,
    dispatch,
  }
}

async function dispatchInitialBuy(fixture) {
  return fixture.dispatch({
    symbol: "ZROUSDT",
    state: {
      prices: new Map([
        [
          "ZROUSDT",
          {
            symbol: "ZROUSDT",
            price: "2.002",
          },
        ],
      ]),
      paused: new Set(),
      durablePausedMarkets: new Set(),
      operatorPausedMarkets: new Set(),
    },
    isMarketPriceFresh: () => true,
    isStopping: () => false,
    hasBlockingOpenOrdersForSymbol: () => false,
    authorizeRecoverySellerAction: async ({ action }) => ({
      ok: true,
      data: {
        allowed: action.strategyId === "RS_recoverySeller",
      },
    }),
    submitRecoverySellerOrder: fixture.submitter.submit,
  })
}

async function assertAppliedBuyFill({ fixture, order, ownership }) {
  const fill = new Fill({
    tradeId: "offline-trade-1",
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    providerInstanceId: "binance-offline-integration",
    providerType: "binance",
    accountId: "offline-integration-account",
    market,
    side: "BUY",
    price: new Money({
      amount: "2",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "5",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "10",
      asset: quoteAsset,
    }),
    executedAt: 3,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
  const applied = await fixture.accounting.applyBuyFill({
    fill,
  })
  assert.equal(applied.ok, true, applied.errors?.[0]?.message)
  assert.equal(applied.data.applied, true)
  assert.equal(fixture.accounting.getBuyExecutionQuantity({
    cycleId: "integration-cycle-1",
  }), "5")
  assert.equal(fixture.accounting.getBuyExecutionVwap({
    cycleId: "integration-cycle-1",
  }), "2")
  assert.equal(fixture.accounting.getPortfolio().getPosition({
    marketId: market.id,
    positionId: ownership.positionId,
  }).baseQuantity.amount, "5")
  assert.equal(fixture.store.records.at(-1).factType, "EXECUTION_FILL")
}

async function runRuntimeIntegrationScenario() {
  const fixture = await createIntegrationFixture()
  const result = await dispatchInitialBuy(fixture)

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(result.data.submitted, true)
  assert.ok(fixture.offlineBroker.getAcknowledgedOrder())
  assert.equal(fixture.submitter.unresolved.length, 0)
  assert.equal(fixture.accounting.getActiveOrders().length, 1)
  const order = fixture.offlineBroker.getAcknowledgedOrder()
  const ownership = fixture.accounting.getOrderRegistry().getOwnership({
    clientOrderId: order.clientOrderId,
  })
  assert.equal(ownership.strategyId, "RS_recoverySeller")
  assert.equal(ownership.purpose, "RECOVERY_BUY")
  assert.equal(ownership.cycleId, "integration-cycle-1")
  assert.deepEqual(fixture.store.records.map(({ factType }) => factType), [
    "ORDER_SUBMISSION_INTENT",
    "ORDER_SUBMISSION_OUTCOME",
  ])

  await assertAppliedBuyFill({
    fixture,
    order,
    ownership,
  })
  assert.equal(fixture.stopWorkflow.getStopState().status, "CLEAR")
}

async function runUnknownSubmissionScenario() {
  const fixture = await createIntegrationFixture({
    placeOrderFailure: true,
  })
  const result = await dispatchInitialBuy(fixture)

  assert.equal(result.ok, false)
  assert.equal(fixture.submitter.unresolved.length, 1)
  assert.equal(fixture.stopWorkflow.getStopState().status, "STOPPED")
  assert.ok(fixture.store.records.some((record) =>
    record.factType === "SAFETY_BLOCKER_RAISED"))
}

test("composes the real RS BUY policy, durable submission, shared ownership and BUY-fill accounting offline", async () => {
  await runRuntimeIntegrationScenario()
})

test("latches durable terminal STOP when the offline broker acknowledgement is unknown", async () => {
  await runUnknownSubmissionScenario()
})


function createFilledOrder({
  order,
  executedQuantity,
  completedAt,
}) {
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
    market: order.market,
    side: order.side,
    type: order.type,
    limitPrice: order.limitPrice,
    originalQuantity: order.originalQuantity,
    executedQuantity: new Quantity({
      amount: executedQuantity,
      asset: order.market.baseAsset,
    }),
    status: "FILLED",
    createdAt: order.createdAt,
    acknowledgedAt: order.acknowledgedAt,
    updatedAt: completedAt,
    completedAt,
  })
}

async function dispatchAtPrice({
  fixture,
  price,
}) {
  return fixture.dispatch({
    symbol: "ZROUSDT",
    state: {
      prices: new Map([
        ["ZROUSDT", {
          symbol: "ZROUSDT",
          price,
        }],
      ]),
      paused: new Set(),
      durablePausedMarkets: new Set(),
      operatorPausedMarkets: new Set(),
    },
    isMarketPriceFresh: () => true,
    isStopping: () => false,
    hasBlockingOpenOrdersForSymbol: () => false,
    authorizeRecoverySellerAction: async ({ action }) => ({
      ok: true,
      data: { allowed: action.strategyId === "RS_recoverySeller" },
    }),
    submitRecoverySellerOrder: fixture.submitter.submit,
  })
}

async function submitAndAssertRecoverySell({
  fixture,
  ownership,
}) {
  const transition = await dispatchAtPrice({
    fixture,
    price: "2.1",
  })
  assert.equal(transition.ok, true, transition.errors?.[0]?.message)
  assert.equal(transition.data.submitted, true,
    "The real SELL policy must submit after its profitability trigger is reached.")

  const order = fixture.offlineBroker.getAcknowledgedOrder()
  assert.equal(order.side, "SELL")
  assert.ok(Number(order.originalQuantity.amount) > 10,
    "The mixed SELL must include recovery inventory and eligible legacy inventory.")
  const sellOwnership = fixture.accounting.getOrderRegistry().getOwnership({
    clientOrderId: order.clientOrderId,
  })
  assert.equal(sellOwnership.strategyId, "RS_recoverySeller")
  assert.equal(sellOwnership.purpose, "RECOVERY_SELL")
  assert.equal(sellOwnership.positionId, ownership.positionId)
  assert.equal(sellOwnership.cycleId, ownership.cycleId)
  assert.equal(fixture.accounting.getReservedSellCycle({
    cycleId: ownership.cycleId,
  }).clientOrderId, order.clientOrderId)
  assert.equal(fixture.submitter.unresolved.length, 0)
  return order
}

async function reconcileRecoverySellFill({
  fixture,
  order,
  cycleId,
}) {
  const fill = new Fill({
    tradeId: "offline-sell-trade-1",
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
    market,
    side: "SELL",
    price: new Money({
      amount: "2.1",
      asset: quoteAsset,
    }),
    quantity: order.originalQuantity,
    quoteQuantity: new Money({
      amount: "126",
      asset: quoteAsset,
    }),
    executedAt: 5,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
  const terminalOrder = createFilledOrder({
    order,
    executedQuantity: order.originalQuantity.amount,
    completedAt: 6,
  })
  const terminalRegistry = fixture.sharedState.orderRegistry.applyUpdate({
    order: terminalOrder,
  })
  assert.equal(terminalRegistry.ok, true, terminalRegistry.errors?.[0]?.message)
  const allocation = createMixedSellFillAllocation({
    fill,
    orderRegistry: terminalRegistry.data.registry,
    recoveryQuantity: "10",
    legacyQuantity: "50",
  })
  const reconciliation = createMixedSellFillReconciliation({
    order,
    orderRegistry: fixture.sharedState.orderRegistry,
  })
  const staged = stageMixedSellFillAllocation({
    reconciliation,
    allocation,
  })
  const result = await fixture.accounting.reconcileTerminalMixedSell({
    reconciliation: staged.reconciliation,
    terminalOrder,
    canonicalFills: [fill],
    canonicalFillAllocations: [allocation],
    minProfit: "0.01",
  })
  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(result.data.applied, true)
  assert.equal(fixture.accounting.getCycleOutcome({
    cycleId,
  }).status, "CLOSED")
  assert.equal(fixture.accounting.getReservedSellCycle({
    cycleId,
  }), undefined)
  assert.equal(fixture.accounting.getActiveOrders().length, 0)
  const durableMixedSellRecorded = fixture.store.records.some(({ factType }) =>
    factType === "MIXED_SELL_RECONCILED")
  assert.equal(durableMixedSellRecorded, true,
    "The mixed-SELL accounting result must be durably recorded.")
  return {
    applied: result.data.applied,
    cycleClosed: fixture.accounting.getCycleOutcome({ cycleId }).status === "CLOSED",
    reservationReleased: fixture.accounting.getReservedSellCycle({ cycleId }) === undefined,
    durableMixedSellRecorded,
  }
}

async function applyStandingBuyFill({
  fixture,
  order,
  tradeId,
  completedAt,
}) {
  const fill = new Fill({
    tradeId,
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
    market,
    side: "BUY",
    price: order.limitPrice,
    quantity: order.originalQuantity,
    quoteQuantity: new Money({
      amount: multiplyDecimal({
        left: order.limitPrice.amount,
        right: order.originalQuantity.amount,
      }),
      asset: quoteAsset,
    }),
    executedAt: completedAt - 1,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
  const applied = await fixture.accounting.applyBuyFill({ fill })
  assert.equal(applied.ok, true, applied.errors?.[0]?.message)
  assert.equal(applied.data.applied, true)
  const terminalOrder = createFilledOrder({
    order,
    executedQuantity: order.originalQuantity.amount,
    completedAt,
  })
  const update = fixture.sharedState.orderRegistry.applyUpdate({
    order: terminalOrder,
  })
  assert.equal(update.ok, true, update.errors?.[0]?.message)
  fixture.sharedState.orderRegistry = update.data.registry
  assert.equal(fixture.accounting.getActiveOrders().length, 0)
}

async function submitNextCycleBuy({
  fixture,
  previousCycleId,
}) {
  const result = await dispatchAtPrice({
    fixture,
    price: "2.1",
  })
  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(result.data.submitted, true,
    "A closed prior cycle must allow the real BUY policy to submit the next cycle's initial BUY.")
  const order = fixture.offlineBroker.getAcknowledgedOrder()
  assert.equal(order.side, "BUY")
  const ownership = fixture.accounting.getOrderRegistry().getOwnership({
    clientOrderId: order.clientOrderId,
  })
  assert.notEqual(ownership.cycleId, previousCycleId)
  assert.equal(ownership.purpose, "RECOVERY_BUY")
  return {
    submitted: result.data.submitted,
    side: order.side,
    nextCycleIdentityDistinct: ownership.cycleId !== previousCycleId,
  }
}

async function completeInitialAndBelowTargetBuys({ fixture }) {
  const initialBuy = await dispatchInitialBuy(fixture)
  assert.equal(initialBuy.ok, true, initialBuy.errors?.[0]?.message)
  assert.equal(initialBuy.data.submitted, true)
  const buyOrder = fixture.offlineBroker.getAcknowledgedOrder()
  assert.equal(buyOrder.side, "BUY")
  const ownership = fixture.accounting.getOrderRegistry().getOwnership({
    clientOrderId: buyOrder.clientOrderId,
  })
  assert.equal(ownership.purpose, "RECOVERY_BUY")
  await assertAppliedBuyFill({
    fixture,
    order: buyOrder,
    ownership,
  })
  const terminalBuy = createFilledOrder({
    order: buyOrder,
    executedQuantity: "5",
    completedAt: 4,
  })
  const update = fixture.sharedState.orderRegistry.applyUpdate({
    order: terminalBuy,
  })
  assert.equal(update.ok, true, update.errors?.[0]?.message)
  fixture.sharedState.orderRegistry = update.data.registry
  assert.equal(fixture.accounting.getActiveOrders().length, 0)

  const nextBuy = await dispatchAtPrice({
    fixture,
    price: "1.9",
  })
  assert.equal(nextBuy.ok, true, nextBuy.errors?.[0]?.message)
  assert.equal(nextBuy.data?.submitted, true,
    `Below the planned SELL profitability threshold, the real BUY policy must submit the next standing BUY tranche: ${JSON.stringify(nextBuy)}`)
  const nextOrder = fixture.offlineBroker.getAcknowledgedOrder()
  assert.equal(nextOrder.side, "BUY")
  const nextOwnership = fixture.accounting.getOrderRegistry().getOwnership({
    clientOrderId: nextOrder.clientOrderId,
  })
  assert.equal(nextOwnership.cycleId, ownership.cycleId)
  await applyStandingBuyFill({
    fixture,
    order: nextOrder,
    tradeId: "offline-trade-2",
    completedAt: 5,
  })
  return {
    ownership,
    initialBuySubmitted: initialBuy.data.submitted,
    nextStandingBuySubmitted: nextBuy.data.submitted,
  }
}

function assertThreeOrderSubmissionsWereDurable({ fixture }) {
  assert.deepEqual(fixture.store.records
    .filter(({ factType }) => ["ORDER_SUBMISSION_INTENT", "ORDER_SUBMISSION_OUTCOME"].includes(factType))
    .map(({ factType }) => factType), [
    "ORDER_SUBMISSION_INTENT",
    "ORDER_SUBMISSION_OUTCOME",
    "ORDER_SUBMISSION_INTENT",
    "ORDER_SUBMISSION_OUTCOME",
    "ORDER_SUBMISSION_INTENT",
    "ORDER_SUBMISSION_OUTCOME",
  ])
}

async function runRealPolicyRecoverySellScenario() {
  const fixture = await createIntegrationFixture()
  const buyProgress = await completeInitialAndBelowTargetBuys({ fixture })
  const sellOrder = await submitAndAssertRecoverySell({
    fixture,
    ownership: buyProgress.ownership,
  })
  const sellAccounting = await reconcileRecoverySellFill({
    fixture,
    order: sellOrder,
    cycleId: buyProgress.ownership.cycleId,
  })
  const nextBuy = await submitNextCycleBuy({
    fixture,
    previousCycleId: buyProgress.ownership.cycleId,
  })
  assertThreeOrderSubmissionsWereDurable({ fixture })
  return {
    initialBuySubmitted: buyProgress.initialBuySubmitted,
    buyFillApplied: true,
    nextStandingBuySubmitted: buyProgress.nextStandingBuySubmitted,
    mixedSellSubmitted: sellOrder.side === "SELL",
    sellReservationCreated: true,
    terminalSellFillReconciled: sellAccounting.applied,
    durableMixedAccountingRecorded: sellAccounting.durableMixedSellRecorded,
    priorCycleClosed: sellAccounting.cycleClosed,
    sellReservationReleased: sellAccounting.reservationReleased,
    nextBuySubmitted: nextBuy.submitted,
    nextCycleIdentityDistinct: nextBuy.nextCycleIdentityDistinct,
  }
}

test("RS-005-001: the real production path completes BUY, below-target next BUY, mixed SELL reconciliation, and a distinct next cycle offline", async () => {
  const execution = await runRecoverySellerApplicationScenario({
    scenario: recoverySellerSimpleCycleScenario,
    handlers: {
      "execute-real-production-rs-simple-cycle": async () =>
        runRealPolicyRecoverySellScenario(),
    },
  })
  assert.deepEqual(execution.results[0], recoverySellerSimpleCycleScenario.then)
})
