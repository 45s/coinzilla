import assert from "node:assert/strict"
import test from "node:test"
import { projectHarvesterJournalRecovery as projectHarvesterJournalRecoveryWithoutAdapters } from "../../src/journal/infrastructure/project-harvester-journal-recovery-with-deferrals.js"
import { restoreHarvesterJournalState } from "../../src/journal/application/restore-state.js"
import { createHarvesterJournalReplayAdapters } from "../../src/shared/bootstrap/create-harvester-journal-replay-adapters.js"
import { createRecoveryCrashFixture } from "../../test-support/recovery/recovery-crash-fixtures.js"

function mapRestoredOrders({ orderRegistry }) {
  return orderRegistry.orders.map((order) => ({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId ?? null,
    side: order.side,
    status: order.status,
    originalQuantity: order.originalQuantity.amount,
    executedQuantity: order.executedQuantity.amount,
  }))
}

function mapRestoredPositions({ portfolio }) {
  return portfolio.positions.map((position) => ({
    symbol: position.market.symbol,
    activeQuantity: position.baseQuantity.amount,
    freeQuantity: position.freeBaseQuantity.amount,
    totalQuantity: position.totalBaseQuantity.amount,
    spent: position.spent.amount,
    quoteNetCashFlow: position.quoteNetCashFlow.amount,
  }))
}

function mapRestoredLedgers({ recoveryLedgers }) {
  return [...recoveryLedgers].map(([marketId, ledger]) => ({
    marketId,
    buyCost: ledger.buyCost,
    netSellProceeds: ledger.netSellProceeds,
    outstandingRecoveryAmount: ledger.outstandingRecoveryAmount,
    appliedFillIds: [...ledger.appliedFillIds],
  }))
}

function mapRestoredJournalFills({ journalFills }) {
  return journalFills.map((fill) => ({
    fillId: fill.fillId,
    side: fill.side,
    quantity: fill.quantity,
    quoteQuantity: fill.quoteQuantity,
  }))
}

function createRestoredSnapshotSummary({ state, projection }) {
  return {
    orders: mapRestoredOrders({ orderRegistry: state.orderRegistry }),
    positions: mapRestoredPositions({ portfolio: state.portfolio }),
    ledgers: mapRestoredLedgers({ recoveryLedgers: state.recoveryLedgers }),
    appliedFillIds: [...state.portfolio.appliedFillIds],
    journalFills: mapRestoredJournalFills({ journalFills: state.journalFills }),
    pausedMarkets: [...state.pausedMarkets],
    durablePausedMarkets: [...state.durablePausedMarkets],
    recoveryManagedPausedMarkets: [...state.recoveryManagedPausedMarkets],
    completedOrderClientIds: [...state.completedOrderClientIds],
    requiresExchangeReconciliation: state.requiresExchangeReconciliation,
    sessions: projection.data.sessions.map((session) => ({
      fileName: session.fileName,
      tradingEnabled: session.tradingEnabled,
      hasTradingActivity: session.hasTradingActivity,
      uncleanTradingShutdown: session.uncleanTradingShutdown,
    })),
  }
}

const strategyReplayAdapters = createHarvesterJournalReplayAdapters()
const projectHarvesterJournalRecovery = (options = {}) =>
  projectHarvesterJournalRecoveryWithoutAdapters({ strategyProjectionAdapters: strategyReplayAdapters, ...options })

function restoreSnapshot({ fixture, recordCount }) {
  const records = fixture.records.slice(0, recordCount)
  const projection = projectHarvesterJournalRecovery({ records, strategyProjectionAdapters: strategyReplayAdapters })
  assert.equal(
    projection.ok,
    true,
    projection.errors?.map((error) => error.message).join("; "),
  )
  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map([[fixture.market.symbol, fixture.market]]),
    strategyReplayAdapters,
  })
  assert.equal(
    restored.ok,
    true,
    restored.errors?.map((error) => error.message).join("; "),
  )
  return {
    state: createRestoredSnapshotSummary({
      state: restored.data,
      projection,
    }),
    projection,
  }
}

const noPosition = []
const noLedger = []
const noFills = []
const noPause = []
const noCompletedOrders = []

test("reconstructs the complete state when the process crashes after durable order intent", () => {
  const fixture = createRecoveryCrashFixture()
  const { state } = restoreSnapshot({
    fixture,
    recordCount: fixture.checkpoints.afterOrderIntent,
  })

  assert.deepEqual(state, {
    orders: [{
      clientOrderId: "harvester-BTCUSDT-buy-001",
      brokerOrderId: null,
      side: "BUY",
      status: "UNKNOWN",
      originalQuantity: "1",
      executedQuantity: "0",
    }],
    positions: noPosition,
    ledgers: noLedger,
    appliedFillIds: noFills,
    journalFills: noFills,
    pausedMarkets: noPause,
    durablePausedMarkets: noPause,
    recoveryManagedPausedMarkets: noPause,
    completedOrderClientIds: noCompletedOrders,
    requiresExchangeReconciliation: true,
    sessions: [{
      fileName: "process-001.jsonl",
      tradingEnabled: true,
      hasTradingActivity: true,
      uncleanTradingShutdown: true,
    }],
  })
})

test("keeps an acknowledged order unresolved when the process crashes before any fill publication", () => {
  const fixture = createRecoveryCrashFixture()
  const { state } = restoreSnapshot({
    fixture,
    recordCount: fixture.checkpoints.beforeFillAppliedPublication,
  })

  assert.deepEqual(state, {
    orders: [{
      clientOrderId: "harvester-BTCUSDT-buy-001",
      brokerOrderId: "9001",
      side: "BUY",
      status: "UNKNOWN",
      originalQuantity: "1",
      executedQuantity: "0",
    }],
    positions: noPosition,
    ledgers: noLedger,
    appliedFillIds: noFills,
    journalFills: noFills,
    pausedMarkets: noPause,
    durablePausedMarkets: noPause,
    recoveryManagedPausedMarkets: noPause,
    completedOrderClientIds: noCompletedOrders,
    requiresExchangeReconciliation: true,
    sessions: [{
      fileName: "process-001.jsonl",
      tradingEnabled: true,
      hasTradingActivity: true,
      uncleanTradingShutdown: true,
    }],
  })
})

test("reconstructs partial-fill inventory and accounting exactly at the fill-applied boundary", () => {
  const fixture = createRecoveryCrashFixture()
  const { state } = restoreSnapshot({
    fixture,
    recordCount: fixture.checkpoints.afterPartialFillApplied,
  })

  assert.deepEqual(state, {
    orders: [{
      clientOrderId: "harvester-BTCUSDT-buy-001",
      brokerOrderId: "9001",
      side: "BUY",
      status: "UNKNOWN",
      originalQuantity: "1",
      executedQuantity: "0.4",
    }],
    positions: [{
      symbol: "BTCUSDT",
      activeQuantity: "0.3996",
      freeQuantity: "0",
      totalQuantity: "0.3996",
      spent: "40",
      quoteNetCashFlow: "-40",
    }],
    ledgers: [{
      marketId: fixture.market.id,
      buyCost: "40",
      netSellProceeds: "0",
      outstandingRecoveryAmount: "40",
      appliedFillIds: ["binance:BTCUSDT:buy-trade-001"],
    }],
    appliedFillIds: ["binance:BTCUSDT:buy-trade-001"],
    journalFills: [{
      fillId: "binance:BTCUSDT:buy-trade-001",
      side: "BUY",
      quantity: "0.4",
      quoteQuantity: "40",
    }],
    pausedMarkets: noPause,
    durablePausedMarkets: noPause,
    recoveryManagedPausedMarkets: noPause,
    completedOrderClientIds: noCompletedOrders,
    requiresExchangeReconciliation: true,
    sessions: [{
      fileName: "process-001.jsonl",
      tradingEnabled: true,
      hasTradingActivity: true,
      uncleanTradingShutdown: true,
    }],
  })
})

const expectedFinalBuyFillIds = [
  "binance:BTCUSDT:buy-trade-001",
  "binance:BTCUSDT:buy-trade-002",
]

function createExpectedFinalBuyFillOrders() {
  return [{
    clientOrderId: "harvester-BTCUSDT-buy-001",
    brokerOrderId: "9001",
    side: "BUY",
    status: "UNKNOWN",
    originalQuantity: "1",
    executedQuantity: "1",
  }]
}

function createExpectedFinalBuyFillPositions() {
  return [{
    symbol: "BTCUSDT",
    activeQuantity: "0.9992",
    freeQuantity: "0",
    totalQuantity: "0.9992",
    spent: "100",
    quoteNetCashFlow: "-100",
  }]
}

function createExpectedFinalBuyFillLedgers({ fixture }) {
  return [{
    marketId: fixture.market.id,
    buyCost: "100",
    netSellProceeds: "0",
    outstandingRecoveryAmount: "100",
    appliedFillIds: [...expectedFinalBuyFillIds],
  }]
}

function createExpectedFinalBuyFillJournalFills() {
  return [
    {
      fillId: expectedFinalBuyFillIds[0],
      side: "BUY",
      quantity: "0.4",
      quoteQuantity: "40",
    },
    {
      fillId: expectedFinalBuyFillIds[1],
      side: "BUY",
      quantity: "0.6",
      quoteQuantity: "60",
    },
  ]
}

function createExpectedFinalBuyFillState({ fixture }) {
  return {
    orders: createExpectedFinalBuyFillOrders(),
    positions: createExpectedFinalBuyFillPositions(),
    ledgers: createExpectedFinalBuyFillLedgers({ fixture }),
    appliedFillIds: [...expectedFinalBuyFillIds],
    journalFills: createExpectedFinalBuyFillJournalFills(),
    pausedMarkets: noPause,
    durablePausedMarkets: noPause,
    recoveryManagedPausedMarkets: noPause,
    completedOrderClientIds: noCompletedOrders,
    requiresExchangeReconciliation: true,
    sessions: [
      {
        fileName: "process-001.jsonl",
        tradingEnabled: true,
        hasTradingActivity: true,
        uncleanTradingShutdown: true,
      },
      {
        fileName: "process-002.jsonl",
        tradingEnabled: true,
        hasTradingActivity: true,
        uncleanTradingShutdown: true,
      },
    ],
  }
}

test("reconstructs final BUY fill facts across two process sessions without losing fee-adjusted inventory", () => {
  const fixture = createRecoveryCrashFixture()
  const { state } = restoreSnapshot({
    fixture,
    recordCount: fixture.checkpoints.afterFinalBuyFillApplied,
  })

  assert.deepEqual(state, createExpectedFinalBuyFillState({ fixture }))
})

test("fails closed when a full SELL is present but its cycle outcome has not yet been published", () => {
  const fixture = createRecoveryCrashFixture()
  const projection = projectHarvesterJournalRecovery({
    strategyProjectionAdapters: strategyReplayAdapters,
    records: fixture.records.slice(0, fixture.checkpoints.afterRecoverySellFillApplied),
  })

  assert.equal(projection.ok, false)
  assert.match(projection.errors[0].message, /fully filled SELL has no explicit recovery-cycle outcome/)
})

const expectedRecoveryCrashSessions = [
  {
    fileName: "process-001.jsonl",
    tradingEnabled: true,
    hasTradingActivity: true,
    uncleanTradingShutdown: true,
  },
  {
    fileName: "process-002.jsonl",
    tradingEnabled: true,
    hasTradingActivity: true,
    uncleanTradingShutdown: true,
  },
];

function createExpectedRecoveredCrashOrders() {
  return [
    {
      clientOrderId: "harvester-BTCUSDT-buy-001",
      brokerOrderId: "9001",
      side: "BUY",
      status: "UNKNOWN",
      originalQuantity: "1",
      executedQuantity: "1",
    },
    {
      clientOrderId: "harvester-BTCUSDT-sell-001",
      brokerOrderId: "9002",
      side: "SELL",
      status: "UNKNOWN",
      originalQuantity: "0.9892",
      executedQuantity: "0.9892",
    },
  ]
}

function createExpectedRecoveredCrashPosition() {
  return [{
    symbol: "BTCUSDT",
    activeQuantity: "0",
    freeQuantity: "0.01",
    totalQuantity: "0.01",
    spent: "0",
    quoteNetCashFlow: "2",
  }]
}

function createExpectedRecoveredCrashLedger({ fixture }) {
  return [{
    marketId: fixture.market.id,
    buyCost: "0",
    netSellProceeds: "0",
    outstandingRecoveryAmount: "0",
    appliedFillIds: [
      "binance:BTCUSDT:buy-trade-001",
      "binance:BTCUSDT:buy-trade-002",
      "binance:BTCUSDT:sell-trade-001",
    ],
  }]
}

function createExpectedRecoveredCrashJournalFills() {
  return [
    {
      fillId: "binance:BTCUSDT:buy-trade-001",
      side: "BUY",
      quantity: "0.4",
      quoteQuantity: "40",
    },
    {
      fillId: "binance:BTCUSDT:buy-trade-002",
      side: "BUY",
      quantity: "0.6",
      quoteQuantity: "60",
    },
    {
      fillId: "binance:BTCUSDT:sell-trade-001",
      side: "SELL",
      quantity: "0.9892",
      quoteQuantity: "102",
    },
  ]
}

function createExpectedRecoveredCrashState(fixture) {
  const appliedFillIds = [
    "binance:BTCUSDT:buy-trade-001",
    "binance:BTCUSDT:buy-trade-002",
    "binance:BTCUSDT:sell-trade-001",
  ]
  return {
    orders: createExpectedRecoveredCrashOrders(),
    positions: createExpectedRecoveredCrashPosition(),
    ledgers: createExpectedRecoveredCrashLedger({ fixture }),
    appliedFillIds,
    journalFills: createExpectedRecoveredCrashJournalFills(),
    pausedMarkets: ["BTCUSDT"],
    durablePausedMarkets: ["BTCUSDT"],
    recoveryManagedPausedMarkets: [],
    completedOrderClientIds: ["harvester-BTCUSDT-sell-001"],
    requiresExchangeReconciliation: true,
    sessions: expectedRecoveryCrashSessions,
  }
}

test("restores retained inventory, reset basis, and sticky pause after cycle and blocker publication", () => {
  const fixture = createRecoveryCrashFixture();
  const { state, projection } = restoreSnapshot({
    fixture,
    recordCount: fixture.checkpoints.afterStrategyPausePublication,
  });

  assert.equal(
    fixture.records[fixture.checkpoints.afterRecoveryCycleCompletion].payload.name,
    "execution.unowned_order",
    "The safety blocker must be published after recovery-cycle completion.",
  );
  assert.equal(
    projection.data.pausedMarkets.some((item) => item.symbol === "BTCUSDT" && item.reason === "UNOWNED_ORDER"),
    true,
    "An unowned order must remain a durable pause after replay.",
  );
  assert.deepEqual(
    state,
    createExpectedRecoveredCrashState(fixture),
    "The restored projection must preserve the completed recovery, retained inventory, and sticky pause exactly.",
  );
});
