import assert from "node:assert/strict"
import test from "node:test"
import { Asset, CanonicalOrder, Commission, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { projectHarvesterJournalRecovery as projectHarvesterJournalRecoveryWithoutPolicy } from "./project-harvester-journal-recovery-with-deferrals.js"
import { restoreHarvesterJournalState as restoreHarvesterJournalStateWithoutAdapters } from "../application/restore-state.js"
import { createHarvesterJournalReplayAdapters } from "../../shared/bootstrap/create-harvester-journal-replay-adapters.js"
import { createHarvesterStrategySubmissionOwnershipValidator } from "../../shared/bootstrap/create-harvester-strategy-submission-ownership-validator.js"
import {
  mapExecutionAccountingFailedData,
  mapExecutionInvalidFillData,
  mapExecutionUnownedOrderData,
  mapFillAppliedData,
} from "../../application/events/lifecycle-event-dtos.js"
import { Portfolio } from "../../domain/portfolio/portfolio.js"
import { RecoveryLedger, updateTradingAccounting } from "../../strategies/coin-grabber/conservative/index.js"
import { isLegacyPositionReducerOrder } from "../../strategies/legacy-position-reducer/index.js"
import { StrategyId } from "../../shared/domain/strategy-ids.js"
const validateStrategySubmissionOwnership = createHarvesterStrategySubmissionOwnershipValidator()
const strategyReplayAdapters = createHarvesterJournalReplayAdapters()
const projectHarvesterJournalRecovery = (options = {}) =>
  projectHarvesterJournalRecoveryWithoutPolicy({
    validateStrategySubmissionOwnership,
    isStrategyManagedSellOrder: ({ order } = {}) => isLegacyPositionReducerOrder({ order }),
    strategyProjectionAdapters: strategyReplayAdapters,
    ...options,
  })
const restoreHarvesterJournalState = (options = {}) =>
  restoreHarvesterJournalStateWithoutAdapters({
    strategyReplayAdapters,
    ...options,
  })

const record = (...args) => {
  const [name, data, id = name] = args
  return {
    id,
    payload: { id,
name,
data },
    position: { fileName: "session.jsonl",
lineNumber: 1 },
  }
}

const submissionRequested = (overrides = {}) => record("order.submission_requested", {
  clientOrderId: "h-BTCUSDT-1",
  symbol: "BTCUSDT",
  side: "BUY",
  type: "LIMIT",
  price: "100",
  quantity: "1",
  status: "PENDING",
  ...overrides,
})

const submitted = (overrides = {}) => record("order.submitted", {
  clientOrderId: "h-BTCUSDT-1",
  brokerOrderId: "9001",
  symbol: "BTCUSDT",
  side: "BUY",
  type: "LIMIT",
  price: "100",
  quantity: "1",
  status: "NEW",
  ...overrides,
})

const conservativeSubmissionRequested = (overrides = {}) => {
  const side = overrides.side ?? "BUY"
  return submissionRequested({
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:coin-grabber:BTCUSDT",
    purpose: side === "BUY" ? "CONSERVATIVE_BUY" : "CONSERVATIVE_SELL",
    ...overrides,
  })
}

const conservativeSubmitted = (overrides = {}) => {
  const side = overrides.side ?? "BUY"
  return submitted({
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:coin-grabber:BTCUSDT",
    purpose: side === "BUY" ? "CONSERVATIVE_BUY" : "CONSERVATIVE_SELL",
    ...overrides,
  })
}

const fill = (overrides = {}) => record("execution.fill_applied", {
  fillId: "binance:BTCUSDT:trade-1",
  tradeId: "trade-1",
  brokerOrderId: "9001",
  clientOrderId: "h-BTCUSDT-1",
  symbol: "BTCUSDT",
  side: "BUY",
  price: "100",
  quantity: "0.4",
  quoteQuantity: "40",
  liquidityRole: "MAKER",
  commissions: [{ amount: "0.0004",
assetId: "binance:BTC",
asset: "BTC" }],
  commissionStatus: "COMPLETE",
  ...overrides,
})

test("inherits Conservative recovery ownership from the durable order when the Fill has no strategy fields", () => {
  const ownership = {
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:cg:BTCUSDT",
    purpose: "RECOVERY_SELL",
  }
  const providerIdentity = {
    providerInstanceId: "binance-testnet-primary",
    providerType: "binance",
    accountId: "harvester-testnet",
  }
  const result = projectHarvesterJournalRecovery({
    records: [
      submissionRequested({
        ...providerIdentity,
        side: "SELL",
        purpose: ownership.purpose,
        strategyId: ownership.strategyId,
        positionId: ownership.positionId,
      }),
      submitted({
        ...providerIdentity,
        side: "SELL",
        purpose: ownership.purpose,
        strategyId: ownership.strategyId,
        positionId: ownership.positionId,
      }),
      fill({
        ...providerIdentity,
        side: "SELL",
      }),
    ],
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.equal(result.data.orders[0].strategyId, StrategyId.COIN_GRABBER)
  assert.equal(result.data.orders[0].positionId, ownership.positionId)
  assert.equal(result.data.fills[0].strategyId, undefined)
})

test("projects durable order identity and exact fill facts without claiming exchange state is restored", () => {
  const result = projectHarvesterJournalRecovery({
    records: [submissionRequested(), submitted(), fill()],
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.orders.length, 1)
  assert.equal(result.data.orders[0].clientOrderId, "h-BTCUSDT-1")
  assert.equal(result.data.orders[0].brokerOrderId, "9001")
  assert.equal(result.data.orders[0].submissionOutcome, "ACKNOWLEDGED")
  assert.equal(result.data.orders[0].recoveryStatus, "UNKNOWN")
  assert.equal(result.data.orders[0].cumulativeFillQuantity, "0.4")
  assert.deepEqual(result.data.orders[0].fillIds, ["binance:BTCUSDT:trade-1"])
  assert.equal(result.data.fills[0].commissions[0].amount, "0.0004")
  assert.equal(result.data.requiresExchangeReconciliation, true)
})

test("preserves a submission whose broker outcome was unknown", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(),
      record("order.submission_failed", {
        clientOrderId: "h-BTCUSDT-1",
        symbol: "BTCUSDT",
        side: "BUY",
        outcome: "REJECTED_OR_UNKNOWN",
      }),
    ],
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.orders[0].submissionOutcome, "REJECTED_OR_UNKNOWN")
  assert.equal(result.data.orders[0].recoveryStatus, "UNKNOWN")
  assert.equal(result.data.orders[0].requiresExchangeReconciliation, true)
})

test("closes a durable pending submission with local deferral evidence without creating an exchange order", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(),
      record("order.submission_deferred", {
        clientOrderId: "h-BTCUSDT-1",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        reason: "MARKET_BOOK_STALE",
      }),
    ],
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.deepEqual(result.data.orders, [],
    "A locally deferred request must not survive as a pending or exchange-reconcilable order.")
  assert.deepEqual(result.data.deferredSubmissions, [{
    fileName: "session.jsonl",
    sequence: 1,
    clientOrderId: "h-BTCUSDT-1",
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    price: "100",
    quantity: "1",
    reason: "MARKET_BOOK_STALE",
  }], "The projection must retain bounded terminal deferral evidence with the original client identity.")
})

test("rejects a local deferral after broker acknowledgement or with an unsafe reason", () => {
  const acknowledged = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(),
      submitted(),
      record("order.submission_deferred", {
        clientOrderId: "h-BTCUSDT-1",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        reason: "MARKET_BOOK_STALE",
      }),
    ],
  })
  assert.equal(acknowledged.ok, false,
    "A broker-acknowledged order cannot later be reclassified as a local pre-submission deferral.")

  const unsafeReason = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(),
      record("order.submission_deferred", {
        clientOrderId: "h-BTCUSDT-1",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        reason: "raw broker error apiKey=secret",
      }),
    ],
  })
  assert.equal(unsafeReason.ok, false,
    "The replay projector must reject unbounded or secret-bearing deferral diagnostics.")
})

test("preserves a durable cancellation intent without assuming the exchange canceled the order", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(),
      submitted(),
      record("order.cancel_requested", {
        clientOrderId: "h-BTCUSDT-1",
        brokerOrderId: "9001",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        executedQuantity: "0",
        status: "OPEN",
        reason: "restart-test",
      }),
    ],
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.orders[0].cancellationState, "REQUESTED")
  assert.equal(result.data.orders[0].recoveryStatus, "UNKNOWN")
})

test("requires a durable cancellation intent before accepting a confirmed cancellation", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(),
      submitted(),
      record("order.cancelled", {
        clientOrderId: "h-BTCUSDT-1",
        brokerOrderId: "9001",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        executedQuantity: "0",
        status: "CANCELED",
      }),
    ],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /preceding durable cancellation intent/)
})

test("rejects fill facts that conflict with the owned order identity", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(),
      submitted(),
      fill({ brokerOrderId: "other-order" }),
    ],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /identity conflicts/)
})

test("rejects cumulative fill quantity beyond the original order quantity", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(),
      submitted(),
      fill({ quantity: "1.01",
quoteQuantity: "101" }),
    ],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /exceed original order quantity/)
})

test("accepts an explicitly marked exact duplicate fill without increasing cumulative execution", () => {
  const original = fill()
  const duplicate = fill({ duplicate: true })
  const result = projectHarvesterJournalRecovery({ records: [submissionRequested(), submitted(), original, duplicate] })

  assert.equal(result.ok, true)
  assert.equal(result.data.fills.length, 1)
  assert.equal(result.data.orders[0].cumulativeFillQuantity, "0.4")
})

test("rejects a duplicate fill ID with changed execution facts", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(),
      submitted(),
      fill(),
      fill({ duplicate: true,
quantity: "0.5",
quoteQuantity: "50" }),
    ],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /conflicting or unmarked replay facts/)
})

test("rejects an applied fill with no durable owned-order intent", () => {
  const result = projectHarvesterJournalRecovery({ records: [fill()] })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /unknown clientOrderId/)
})

function createRecoveryCycleCompletionRecords() {
  return [
        record("order.submission_requested", {
          clientOrderId: "h-BTCUSDT-sell-1",
          symbol: "BTCUSDT",
          side: "SELL",
          type: "LIMIT",
          price: "100",
          quantity: "0.4",
          status: "PENDING",
        }),
        record("order.submitted", {
          clientOrderId: "h-BTCUSDT-sell-1",
          brokerOrderId: "9002",
          symbol: "BTCUSDT",
          side: "SELL",
          type: "LIMIT",
          price: "100",
          quantity: "0.4",
          status: "FILLED",
        }),
        record("execution.fill_applied", {
          fillId: "binance:BTCUSDT:trade-2",
          tradeId: "trade-2",
          brokerOrderId: "9002",
          clientOrderId: "h-BTCUSDT-sell-1",
          symbol: "BTCUSDT",
          side: "SELL",
          price: "100",
          quantity: "0.4",
          quoteQuantity: "40",
          liquidityRole: "MAKER",
          commissions: [],
          commissionStatus: "COMPLETE",
        }),
        record("recovery.cycle_completed", {
          symbol: "BTCUSDT",
          marketId: "binance:BTCUSDT",
          freeQuantity: "0.01",
          keepQuantity: "0.01",
          minProfit: "0.01",
          realizedNetProfit: "0.25",
        }),
        record("strategy.paused", {
          symbol: "BTCUSDT",
          reason: "UNKNOWN_ORDER_OUTCOME",
        }),
  ]
}

test("projects recovery-cycle completions and paused strategy state", () => {
  const result = projectHarvesterJournalRecovery({
    records: createRecoveryCycleCompletionRecords(),
  })

  assert.equal(result.ok, true)
  assert.deepEqual(result.data.recoveryCycles, [{
    symbol: "BTCUSDT",
    marketId: "binance:BTCUSDT",
    freeQuantity: "0.01",
    keepQuantity: "0.01",
    minProfit: "0.01",
    realizedNetProfit: "0.25",
    completedOrderClientId: "h-BTCUSDT-sell-1",
    completedOrderBrokerOrderId: "9002",
    sequence: 3,
  }])
  assert.deepEqual(result.data.pausedMarkets, [{
    symbol: "BTCUSDT",
    reason: "UNKNOWN_ORDER_OUTCOME",
  }])
})


test("fails closed on malformed recognized recovery records", () => {
  const result = projectHarvesterJournalRecovery({
    records: [record("order.submission_requested", { clientOrderId: "missing-other-fields" })],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /symbol/)
})

test("requires records to be an array", () => {
  const result = projectHarvesterJournalRecovery({ records: null })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /must be an array/)
})


test("projects account audit snapshots and recognizes a complete prior trading shutdown", () => {
  const balances = [{
    asset: "BTC",
    free: "0.5",
    locked: "0",
    total: "0.5",
  }]
  const result = projectHarvesterJournalRecovery({
    records: [
      record("account.snapshot_captured", {
        phase: "PREFLIGHT",
        sourceTime: 100,
        auditStatus: "COMPLETE",
        balances,
        auditReasons: [],
      }),
      record("account.open_orders_captured", {
        phase: "PREFLIGHT",
        observedAt: 101,
        readiness: "READY",
        orderCount: 0,
        orders: [],
        blockReasons: [],
      }),
      record("harvester.started", {
        broker: "binance",
        strategyMode: "conservative",
        enabledMarkets: ["BTCUSDT"],
        tradingEnabled: true,
      }),
      record("account.snapshot_captured", {
        phase: "CLOSING",
        sourceTime: 200,
        auditStatus: "COMPLETE",
        balances,
        auditReasons: [],
      }),
      record("harvester.stopped", { reason: "SIGTERM",
outcome: "success" }),
    ],
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.accountSnapshots.length, 2)
  assert.equal(result.data.openOrderSnapshots.length, 1)
  assert.equal(result.data.sessions[0].tradingEnabled, true)
  assert.equal(result.data.sessions[0].uncleanTradingShutdown, false)
  assert.equal(result.data.requiresExchangeReconciliation, true)
})

test("marks a trading session without a complete closing audit as unclean", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      record("harvester.started", {
        broker: "binance",
        strategyMode: "conservative",
        enabledMarkets: ["BTCUSDT"],
        tradingEnabled: true,
      }),
      record("harvester.stopped", { reason: "SIGTERM",
outcome: "success" }),
    ],
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.sessions[0].uncleanTradingShutdown, true)
})

test("rejects account snapshot totals that do not equal free plus locked", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      record("account.snapshot_captured", {
        phase: "PREFLIGHT",
        sourceTime: 100,
        auditStatus: "COMPLETE",
        balances: [{ asset: "BTC",
free: "0.5",
locked: "0.1",
total: "0.5" }],
        auditReasons: [],
      }),
    ],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /free plus locked/)
})

test("rejects open orders in a READY account open-order snapshot", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      record("account.open_orders_captured", {
        phase: "PREFLIGHT",
        observedAt: 100,
        readiness: "READY",
        orderCount: 1,
        orders: [{
          brokerOrderId: "9001",
          symbol: "BTCUSDT",
          side: "BUY",
          type: "LIMIT",
          price: "100",
          quantity: "1",
          executedQuantity: "0",
          status: "NEW",
        }],
        blockReasons: [],
      }),
    ],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /READY open-order snapshot requires no orders/)
})


test("marks a trading session with order activity but no start event as unclean", () => {
  const result = projectHarvesterJournalRecovery({ records: [submissionRequested()] })

  assert.equal(result.ok, true)
  assert.equal(result.data.sessions[0].hasTradingActivity, true)
  assert.equal(result.data.sessions[0].uncleanTradingShutdown, true)
})

test("flags cancellation snapshots whose cumulative execution is not fully represented by Journal fills", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(),
      submitted(),
      record("order.cancel_requested", {
        clientOrderId: "h-BTCUSDT-1",
        brokerOrderId: "9001",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        executedQuantity: "0.8",
        status: "PARTIALLY_FILLED",
        reason: "restart-test",
      }),
      record("order.cancelled", {
        clientOrderId: "h-BTCUSDT-1",
        brokerOrderId: "9001",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        executedQuantity: "0.8",
        status: "CANCELED",
      }),
    ],
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.orders[0].requiresFillHistoryReconciliation, true)
})

test("rejects cancellation execution quantities above the original order quantity", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(),
      submitted(),
      record("order.cancel_requested", {
        clientOrderId: "h-BTCUSDT-1",
        brokerOrderId: "9001",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        executedQuantity: "1.01",
        status: "PARTIALLY_FILLED",
        reason: "restart-test",
      }),
    ],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /exceeds original order quantity/)
})


test("marks a trading session with order activity but no start event as unclean", () => {
  const result = projectHarvesterJournalRecovery({ records: [submissionRequested()] })

  assert.equal(result.ok, true)
  assert.equal(result.data.sessions[0].hasTradingActivity, true)
  assert.equal(result.data.sessions[0].uncleanTradingShutdown, true)
})

test("flags cancellation snapshots whose cumulative execution is not fully represented by Journal fills", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(),
      submitted(),
      record("order.cancel_requested", {
        clientOrderId: "h-BTCUSDT-1",
        brokerOrderId: "9001",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        executedQuantity: "0.8",
        status: "PARTIALLY_FILLED",
        reason: "restart-test",
      }),
      record("order.cancelled", {
        clientOrderId: "h-BTCUSDT-1",
        brokerOrderId: "9001",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        executedQuantity: "0.8",
        status: "CANCELED",
      }),
    ],
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.orders[0].requiresFillHistoryReconciliation, true)
})

test("rejects cancellation execution quantities above the original order quantity", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(),
      submitted(),
      record("order.cancel_requested", {
        clientOrderId: "h-BTCUSDT-1",
        brokerOrderId: "9001",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        executedQuantity: "1.01",
        status: "PARTIALLY_FILLED",
        reason: "restart-test",
      }),
    ],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /exceeds original order quantity/)
})


const canonicalMarket = new Market({
  venue: "binance",
  symbol: "BTCUSDT",
  baseAsset: new Asset({ id: "binance:BTC",
code: "BTC" }),
  quoteAsset: new Asset({ id: "binance:USDT",
code: "USDT" }),
})

test("projects exact third-asset commission amount and historical quote valuation", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      conservativeSubmissionRequested(),
      conservativeSubmitted(),
      fill({
        commissions: [{
          amount: "0.0001",
          assetId: "binance:BNB",
          asset: "BNB",
          quoteValue: {
            amount: "0.123456789012345678",
            assetId: "binance:USDT",
            asset: "USDT",
          },
        }],
      }),
    ],
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.deepEqual(result.data.fills[0].commissions[0], {
    amount: "0.0001",
    assetId: "binance:BNB",
    asset: "BNB",
    quoteValue: {
      amount: "0.123456789012345678",
      assetId: "binance:USDT",
      asset: "USDT",
    },
  })
})

test("fails closed when a restored third-asset commission has no historical quote valuation", () => {
  const projection = projectHarvesterJournalRecovery({
    records: [
      conservativeSubmissionRequested(),
      conservativeSubmitted(),
      fill({
        commissions: [{
          amount: "0.0001",
          assetId: "binance:BNB",
          asset: "BNB",
        }],
      }),
    ],
  })
  assert.equal(projection.ok, true)

  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map([["BTCUSDT", canonicalMarket]]),
  })

  assert.equal(restored.ok, false)
  assert.match(restored.errors[0].message, /missing its historical quote valuation/)
})

test("restores a zero third-asset commission without inventing a quote valuation", () => {
  const projection = projectHarvesterJournalRecovery({
    records: [
      conservativeSubmissionRequested(),
      conservativeSubmitted(),
      fill({
        commissions: [{
          amount: "0",
          assetId: "binance:BNB",
          asset: "BNB",
        }],
      }),
    ],
  })
  assert.equal(projection.ok, true)

  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map([["BTCUSDT", canonicalMarket]]),
  })

  assert.equal(restored.ok, true, restored.errors?.map(({ message }) => message).join("; "))
  const [restoredFill] = restored.data.journalFills
  assert.equal(restoredFill.commissions[0].amount, "0")
  assert.equal(restoredFill.commissions[0].assetId, "binance:BNB")
  assert.equal(restoredFill.commissions[0].quoteValue, undefined)
})

test("rejects a commission whose asset code contradicts a known market asset ID", () => {
  const projection = projectHarvesterJournalRecovery({
    records: [
      conservativeSubmissionRequested(),
      conservativeSubmitted(),
      fill({
        commissions: [{
          amount: "0.0001",
          assetId: "binance:BTC",
          asset: "BNB",
          quoteValue: {
            amount: "0.123",
            assetId: "binance:USDT",
            asset: "USDT",
          },
        }],
      }),
    ],
  })
  assert.equal(projection.ok, true)

  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map([["BTCUSDT", canonicalMarket]]),
  })

  assert.equal(restored.ok, false)
  assert.match(restored.errors[0].message, /asset code contradicts the market base asset identity/)
})

test("fails closed when a positive third-asset commission has a zero historical quote valuation", () => {
  const projection = projectHarvesterJournalRecovery({
    records: [
      conservativeSubmissionRequested(),
      conservativeSubmitted(),
      fill({
        commissions: [{
          amount: "0.0001",
          assetId: "binance:BNB",
          asset: "BNB",
          quoteValue: {
            amount: "0",
            assetId: "binance:USDT",
            asset: "USDT",
          },
        }],
      }),
    ],
  })
  assert.equal(projection.ok, true)

  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map([["BTCUSDT", canonicalMarket]]),
  })

  assert.equal(restored.ok, false)
  assert.match(restored.errors[0].message, /must be greater than zero/)
})

test("rejects a third-asset commission valued in an asset other than the market quote asset", () => {
  const projection = projectHarvesterJournalRecovery({
    records: [
      conservativeSubmissionRequested(),
      conservativeSubmitted(),
      fill({
        commissions: [{
          amount: "0.0001",
          assetId: "binance:BNB",
          asset: "BNB",
          quoteValue: {
            amount: "0.123",
            assetId: "binance:USDC",
            asset: "USDC",
          },
        }],
      }),
    ],
  })
  assert.equal(projection.ok, true)

  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map([["BTCUSDT", canonicalMarket]]),
  })

  assert.equal(restored.ok, false)
  assert.match(restored.errors[0].message, /does not match the market quote asset/)
})

function createAccountingParityFill({
  bnbAsset,
  tradeId,
  brokerOrderId,
  clientOrderId,
  side,
  price,
  quantity,
  quoteQuantity,
  baseCommission,
  quoteCommission,
  thirdAssetQuoteValue,
}) {
  return new Fill({
    tradeId,
    brokerOrderId,
    clientOrderId,
    market: canonicalMarket,
    side,
    price: new Money({
      amount: price,
      asset: canonicalMarket.quoteAsset,
    }),
    quantity: new Quantity({
      amount: quantity,
      asset: canonicalMarket.baseAsset,
    }),
    quoteQuantity: new Money({
      amount: quoteQuantity,
      asset: canonicalMarket.quoteAsset,
    }),
    liquidityRole: "MAKER",
    commissions: [
      new Commission({
        amount: new Money({
          amount: baseCommission,
          asset: canonicalMarket.baseAsset,
        }),
      }),
      new Commission({
        amount: new Money({
          amount: quoteCommission,
          asset: canonicalMarket.quoteAsset,
        }),
      }),
      new Commission({
        amount: new Money({
          amount: "0.001",
          asset: bnbAsset,
        }),
        quoteValue: new Money({
          amount: thirdAssetQuoteValue,
          asset: canonicalMarket.quoteAsset,
        }),
      }),
    ],
    commissionStatus: "COMPLETE",
  })
}

function createAccountingParityFills({ bnbAsset }) {
  return [
    createAccountingParityFill({
      bnbAsset,
      tradeId: "parity-buy",
      brokerOrderId: "9101",
      clientOrderId: "h-BTCUSDT-parity-buy",
      side: "BUY",
      price: "0.1",
      quantity: "100",
      quoteQuantity: "10",
      baseCommission: "1",
      quoteCommission: "0.01",
      thirdAssetQuoteValue: "0.02",
    }),
    createAccountingParityFill({
      bnbAsset,
      tradeId: "parity-sell",
      brokerOrderId: "9102",
      clientOrderId: "h-BTCUSDT-parity-sell",
      side: "SELL",
      price: "0.12",
      quantity: "50",
      quoteQuantity: "6",
      baseCommission: "0.5",
      quoteCommission: "0.02",
      thirdAssetQuoteValue: "0.03",
    }),
  ]
}

function appendAccountingParityFillRecords({ records, fillValue }) {
  const dto = mapFillAppliedData({ fill: fillValue })
  assert.equal(dto.ok, true, dto.errors?.map(({ message }) => message).join("; "))
  const orderFacts = {
    clientOrderId: fillValue.clientOrderId,
    symbol: canonicalMarket.symbol,
    side: fillValue.side,
    type: "LIMIT",
    price: fillValue.price.amount,
    quantity: fillValue.side === "SELL" ? "100" : fillValue.quantity.amount,
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:coin-grabber:BTCUSDT",
    purpose: fillValue.side === "BUY" ? "CONSERVATIVE_BUY" : "CONSERVATIVE_SELL",
  }
  records.push(record("order.submission_requested", {
    ...orderFacts,
    status: "PENDING",
  }, `requested-${fillValue.tradeId}`))
  records.push(record("order.submitted", {
    ...orderFacts,
    brokerOrderId: fillValue.brokerOrderId,
    status: fillValue.side === "SELL" ? "PARTIALLY_FILLED" : "NEW",
  }, `submitted-${fillValue.tradeId}`))
  records.push(record("execution.fill_applied", dto.data, `fill-${fillValue.tradeId}`))
}

function assertAccountingParity({ livePortfolio, liveLedger, restored }) {
  const livePosition = livePortfolio.getPosition({ marketId: canonicalMarket.id })
  const restoredPosition = restored.data.portfolio.getPosition({ marketId: canonicalMarket.id })
  const restoredLedger = restored.data.recoveryLedgers.get(canonicalMarket.id)
  assert.deepEqual(restoredPosition.value, livePosition.value)
  assert.deepEqual(restoredLedger.value, liveLedger.value)
}

test("matches live BUY/SELL accounting through DTO, projection, and restore for base, quote, and third-asset fees", () => {
  const bnbAsset = new Asset({ id: "binance:BNB",
code: "BNB" })
  const fills = createAccountingParityFills({ bnbAsset })
  let livePortfolio = new Portfolio()
  let liveLedger = RecoveryLedger.empty({ market: canonicalMarket })
  const records = []
  for (const fillValue of fills) {
    const live = updateTradingAccounting({
      portfolio: livePortfolio,
      recoveryLedger: liveLedger,
      fill: fillValue,
    })
    assert.equal(live.ok, true, live.errors?.map(({ message }) => message).join("; "))
    livePortfolio = live.data.portfolio
    liveLedger = live.data.recoveryLedger
    appendAccountingParityFillRecords({ records,
fillValue })
  }

  const projection = projectHarvesterJournalRecovery({ records })
  assert.equal(projection.ok, true, projection.errors?.map(({ message }) => message).join("; "))
  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map([[canonicalMarket.symbol, canonicalMarket]]),
  })
  assert.equal(restored.ok, true, restored.errors?.map(({ message }) => message).join("; "))
  assertAccountingParity({ livePortfolio,
liveLedger,
restored })

  const livePosition = livePortfolio.getPosition({ marketId: canonicalMarket.id })
  assert.equal(livePosition.baseQuantity.amount, "48.5")
  assert.equal(livePosition.spent.amount, "10.03")
  assert.equal(livePosition.quoteNetCashFlow.amount, "-4.08")
  assert.equal(liveLedger.buyCost, "10.03")
  assert.equal(liveLedger.netSellProceeds, "5.95")
})

test("restores third-asset commission facts and historical quote valuation into both accounting projections", () => {
  const projection = projectHarvesterJournalRecovery({
    records: [
      conservativeSubmissionRequested(),
      conservativeSubmitted(),
      fill({
        commissions: [{
          amount: "0.0001",
          assetId: "binance:BNB",
          asset: "BNB",
          quoteValue: {
            amount: "0.123456789012345678",
            assetId: "binance:USDT",
            asset: "USDT",
          },
        }],
      }),
    ],
  })
  assert.equal(projection.ok, true, projection.errors?.map(({ message }) => message).join("; "))

  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map([["BTCUSDT", canonicalMarket]]),
  })

  assert.equal(restored.ok, true, restored.errors?.map(({ message }) => message).join("; "))
  const position = restored.data.portfolio.getPosition({ symbol: "BTCUSDT" })
  const ledger = restored.data.recoveryLedgers.get(canonicalMarket.id)
  assert.equal(position.baseQuantity.amount, "0.4")
  assert.equal(position.spent.amount, "40.123456789012345678")
  assert.equal(position.quoteNetCashFlow.amount, "-40.123456789012345678")
  assert.equal(ledger.buyCost, "40.123456789012345678")
  assert.equal(ledger.netSellProceeds, "0")
})

const completedCycleRecords = Object.freeze([
  record("order.submission_requested", {
    clientOrderId: "h-BTCUSDT-buy-1",
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    price: "100",
    quantity: "0.5",
    status: "PENDING",
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:coin-grabber:BTCUSDT",
    purpose: "CONSERVATIVE_BUY",
  }),
  record("order.submitted", {
    clientOrderId: "h-BTCUSDT-buy-1",
    brokerOrderId: "9001",
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    price: "100",
    quantity: "0.5",
    status: "FILLED",
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:coin-grabber:BTCUSDT",
    purpose: "CONSERVATIVE_BUY",
  }),
  record("execution.fill_applied", {
    fillId: "binance:BTCUSDT:trade-1",
    tradeId: "trade-1",
    brokerOrderId: "9001",
    clientOrderId: "h-BTCUSDT-buy-1",
    symbol: "BTCUSDT",
    side: "BUY",
    price: "100",
    quantity: "0.5",
    quoteQuantity: "50",
    liquidityRole: "MAKER",
    commissions: [{ amount: "0.0004",
assetId: "binance:BTC",
asset: "BTC" }],
    commissionStatus: "COMPLETE",
  }),
  record("order.submission_requested", {
    clientOrderId: "h-BTCUSDT-sell-1",
    symbol: "BTCUSDT",
    side: "SELL",
    type: "LIMIT",
    price: "102.757352941176470588",
    quantity: "0.4896",
    status: "PENDING",
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:coin-grabber:BTCUSDT",
    purpose: "CONSERVATIVE_SELL",
  }),
  record("order.submitted", {
    clientOrderId: "h-BTCUSDT-sell-1",
    brokerOrderId: "9002",
    symbol: "BTCUSDT",
    side: "SELL",
    type: "LIMIT",
    price: "102.757352941176470588",
    quantity: "0.4896",
    status: "FILLED",
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:coin-grabber:BTCUSDT",
    purpose: "CONSERVATIVE_SELL",
  }),
  record("execution.fill_applied", {
    fillId: "binance:BTCUSDT:trade-2",
    tradeId: "trade-2",
    brokerOrderId: "9002",
    clientOrderId: "h-BTCUSDT-sell-1",
    symbol: "BTCUSDT",
    side: "SELL",
    price: "102.757352941176470588",
    quantity: "0.4896",
    quoteQuantity: "50.25",
    liquidityRole: "MAKER",
    commissions: [],
    commissionStatus: "COMPLETE",
  }),
  record("recovery.cycle_completed", {
    symbol: "BTCUSDT",
    marketId: "binance:BTCUSDT",
    freeQuantity: "0.01",
    keepQuantity: "0.01",
    minProfit: "0.01",
    realizedNetProfit: "0.25",
  }),
])

test("rejects a journal completion whose free quantity is not keepQuantity plus dust", () => {
  const records = completedCycleRecords.slice()
  records[6] = record("recovery.cycle_completed", {
    symbol: "BTCUSDT",
    marketId: "binance:BTCUSDT",
    freeQuantity: "0.01",
    keepQuantity: "0.02",
    minProfit: "0.01",
    realizedNetProfit: "0.25",
  })
  const result = projectHarvesterJournalRecovery({ records })
  assert.equal(result.ok, false)
  assert.match(result.errors?.[0]?.message ?? "", /freeQuantity must equal keepQuantity/)
})

test("rejects a journal completion whose realized profit misses its recorded configured threshold", () => {
  const records = completedCycleRecords.slice()
  records[6] = record("recovery.cycle_completed", {
    symbol: "BTCUSDT",
    marketId: "binance:BTCUSDT",
    freeQuantity: "0.01",
    keepQuantity: "0.01",
    minProfit: "0.3",
    realizedNetProfit: "0.25",
  })
  const result = projectHarvesterJournalRecovery({ records })
  assert.equal(result.ok, false)
  assert.match(result.errors?.[0]?.message ?? "", /does not meet minProfit/)
})

test("replays exchange-constrained dust as a bonus above keepQuantity", () => {
  const records = completedCycleRecords.slice()
  records[6] = record("recovery.cycle_completed", {
    symbol: "BTCUSDT",
    marketId: "binance:BTCUSDT",
    freeQuantity: "0.01",
    keepQuantity: "0.005",
    minProfit: "0.01",
    realizedNetProfit: "0.25",
    dust: {
      status: "EXCHANGE_CONSTRAINED_DUST",
      quantity: "0.005",
      reason: "QUANTITY_INCREMENT",
      quantityStepSize: "0.01",
      evaluatedQuantity: "0",
    },
  })
  const projection = projectHarvesterJournalRecovery({ records })
  assert.equal(projection.ok, true, projection.errors?.map(({ message }) => message).join("; "))
  assert.equal(projection.data.recoveryCycles[0].dust.quantity, "0.005")

  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map([["BTCUSDT", canonicalMarket]]),
  })
  assert.equal(restored.ok, true, restored.errors?.map(({ message }) => message).join("; "))
  const position = restored.data.portfolio.getPosition({ symbol: "BTCUSDT" })
  assert.equal(position.baseQuantity.amount, "0")
  assert.equal(position.freeBaseQuantity.amount, "0.01")
})

test("restores Portfolio, RecoveryLedger, free inventory, and order ownership from replayed fills", () => {
  const projection = projectHarvesterJournalRecovery({ records: completedCycleRecords.slice() })
  assert.equal(projection.ok, true, projection.errors?.map(({ message }) => message).join('; '))

  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map([["BTCUSDT", canonicalMarket]]),
  })

  assert.equal(restored.ok, true, restored.errors?.map(({ message }) => message).join('; '))
  const position = restored.data.portfolio.getPosition({ symbol: "BTCUSDT" })
  assert.equal(position.baseQuantity.amount, "0")
  assert.equal(position.freeBaseQuantity.amount, "0.01")
  assert.equal(position.totalBaseQuantity.amount, "0.01")
  assert.equal(position.spent.amount, "0", "A completed cycle must reset the restored Position cost basis.")
  const ledger = restored.data.recoveryLedgers.get(canonicalMarket.id)
  assert.equal(ledger.buyCost, "0")
  assert.equal(ledger.netSellProceeds, "0")
  assert.equal(ledger.appliedFillIds.length, 2)
  assert.equal(restored.data.orderRegistry.orders.length, 2)
  assert.ok(restored.data.orderRegistry.orders.every((order) => order.status === "UNKNOWN"))
  assert.deepEqual([...restored.data.completedOrderClientIds], ["h-BTCUSDT-sell-1"])
  assert.deepEqual([...restored.data.trailingBuySymbols], ["BTCUSDT"])
})

test("fails closed when a completed-cycle journal record leaves active sellable inventory", () => {
  const records = completedCycleRecords.slice()
  records[6] = record("recovery.cycle_completed", {
    symbol: "BTCUSDT",
    marketId: "binance:BTCUSDT",
    freeQuantity: "0.009",
    keepQuantity: "0.009",
    minProfit: "0.01",
    realizedNetProfit: "0.25",
  })
  const projection = projectHarvesterJournalRecovery({ records })
  assert.equal(projection.ok, true, projection.errors?.map(({ message }) => message).join("; "))

  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map([["BTCUSDT", canonicalMarket]]),
  })

  assert.equal(restored.ok, false)
  assert.match(restored.errors?.[0]?.message ?? "", /must allocate all replayed active inventory/)
})

test("fails closed when canonical market metadata is missing for a recovered fill", () => {
  const projection = projectHarvesterJournalRecovery({ records: completedCycleRecords.slice() })
  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map(),
  })

  assert.equal(restored.ok, false)
  assert.match(restored.errors[0].message, /Market metadata is unavailable/)
})

test("fails closed when recovery-cycle profit contradicts replayed fills", () => {
  const records = completedCycleRecords.slice()
  records[6] = record("recovery.cycle_completed", {
    symbol: "BTCUSDT",
    marketId: "binance:BTCUSDT",
    freeQuantity: "0.01",
    keepQuantity: "0.01",
    minProfit: "0.01",
    realizedNetProfit: "0.26",
  })
  const projection = projectHarvesterJournalRecovery({ records })
  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map([["BTCUSDT", canonicalMarket]]),
  })

  assert.equal(restored.ok, false)
  assert.match(restored.errors[0].message, /profit conflicts/)
})


test("rejects a replacement submission while the previous cancellation remains unresolved", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(),
      submitted(),
      record("order.cancel_requested", {
        clientOrderId: "h-BTCUSDT-1",
        brokerOrderId: "9001",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        executedQuantity: "0",
        status: "OPEN",
        reason: "TRAILING_BUY_REPRICE",
      }),
      record("order.submission_requested", {
        clientOrderId: "h-BTCUSDT-2",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        price: "99",
        quantity: "1",
        status: "PENDING",
      }),
    ],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /prior cancellation remains UNKNOWN/)
})

test("restores a replacement intent after confirmed cancellation but before the replacement submission", () => {
  const projection = projectHarvesterJournalRecovery({
    records: [
      record("order.submission_requested", {
        clientOrderId: "h-BTCUSDT-1",
        symbol: "BTCUSDT",
        side: "SELL",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        status: "PENDING",
      }),
      record("order.submitted", {
        clientOrderId: "h-BTCUSDT-1",
        brokerOrderId: "9001",
        symbol: "BTCUSDT",
        side: "SELL",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        status: "NEW",
      }),
      record("order.cancel_requested", {
        clientOrderId: "h-BTCUSDT-1",
        brokerOrderId: "9001",
        symbol: "BTCUSDT",
        side: "SELL",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        executedQuantity: "0",
        status: "OPEN",
        reason: "BUY_FILLED_RECALCULATE_RECOVERY_SELL",
      }),
      record("order.cancelled", {
        clientOrderId: "h-BTCUSDT-1",
        brokerOrderId: "9001",
        symbol: "BTCUSDT",
        side: "SELL",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        executedQuantity: "0",
        status: "CANCELED",
      }),
    ],
  })
  assert.equal(projection.ok, true)

  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map([["BTCUSDT", canonicalMarket]]),
  })

  assert.equal(restored.ok, true)
  assert.deepEqual([...restored.data.replacementIntents], ["BTCUSDT"])
})

function createReplacementSubmittedRecords() {
  return [
        record("order.submission_requested", {
          clientOrderId: "h-BTCUSDT-1",
          symbol: "BTCUSDT",
          side: "SELL",
          type: "LIMIT",
          price: "100",
          quantity: "1",
          status: "PENDING",
        }),
        record("order.submitted", {
          clientOrderId: "h-BTCUSDT-1",
          brokerOrderId: "9001",
          symbol: "BTCUSDT",
          side: "SELL",
          type: "LIMIT",
          price: "100",
          quantity: "1",
          status: "NEW",
        }),
        record("order.cancel_requested", {
          clientOrderId: "h-BTCUSDT-1",
          brokerOrderId: "9001",
          symbol: "BTCUSDT",
          side: "SELL",
          type: "LIMIT",
          price: "100",
          quantity: "1",
          executedQuantity: "0",
          status: "OPEN",
          reason: "BUY_FILLED_RECALCULATE_RECOVERY_SELL",
        }),
        record("order.cancelled", {
          clientOrderId: "h-BTCUSDT-1",
          brokerOrderId: "9001",
          symbol: "BTCUSDT",
          side: "SELL",
          type: "LIMIT",
          price: "100",
          quantity: "1",
          executedQuantity: "0",
          status: "CANCELED",
        }),
        record("order.submission_requested", {
          clientOrderId: "h-BTCUSDT-2",
          symbol: "BTCUSDT",
          side: "SELL",
          type: "LIMIT",
          price: "101",
          quantity: "1",
          status: "PENDING",
        }),
  ]
}

test("does not restore a replacement intent after the replacement submission is journaled", () => {
  const projection = projectHarvesterJournalRecovery({
    records: createReplacementSubmittedRecords(),
  })
  assert.equal(projection.ok, true)
  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map([["BTCUSDT", canonicalMarket]]),
  })
  assert.equal(restored.ok, true)
  assert.deepEqual([...restored.data.replacementIntents], [])
})


test("recovers broker order identity from a durable fill when the acknowledgement event was lost", () => {
  const result = projectHarvesterJournalRecovery({
    records: [submissionRequested(), fill()],
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.orders[0].brokerOrderId, "9001")
  assert.equal(result.data.orders[0].submissionOutcome, "ACKNOWLEDGED")
  assert.equal(result.data.orders[0].recoveryStatus, "UNKNOWN")
  assert.equal(result.data.orders[0].cumulativeFillQuantity, "0.4")
  assert.equal(result.data.requiresExchangeReconciliation, true)
})


test("recovers broker order identity from a durable cancellation intent when the acknowledgement event was lost", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(),
      record("order.cancel_requested", {
        clientOrderId: "h-BTCUSDT-1",
        brokerOrderId: "9001",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        executedQuantity: "0",
        status: "OPEN",
        reason: "TRAILING_BUY_REPRICE",
      }),
    ],
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.orders[0].brokerOrderId, "9001")
  assert.equal(result.data.orders[0].submissionOutcome, "ACKNOWLEDGED")
  assert.equal(result.data.orders[0].cancellationState, "REQUESTED")
})


test("accepts a RECONCILED account open-order snapshot with durable Harvester ownership", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      record("order.submission_requested", {
        clientOrderId: "h-BTCUSDT-open-1",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        status: "PENDING",
      }),
      record("order.submitted", {
        clientOrderId: "h-BTCUSDT-open-1",
        brokerOrderId: "9001",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        price: "100",
        quantity: "1",
        status: "NEW",
      }),
      record("account.open_orders_captured", {
        phase: "OPENING",
        observedAt: 100,
        readiness: "RECONCILED",
        orderCount: 1,
        orders: [{
          clientOrderId: "h-BTCUSDT-open-1",
          brokerOrderId: "9001",
          symbol: "BTCUSDT",
          side: "BUY",
          type: "LIMIT",
          price: "100",
          quantity: "1",
          executedQuantity: "0",
          status: "NEW",
        }],
        blockReasons: [],
      }),
    ],
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.openOrderSnapshots[0].readiness, "RECONCILED")
  assert.equal(result.data.openOrderSnapshots[0].orders.length, 1)
})


test("restores a partially filled canceled order as a paused strategy market", () => {
  const records = [
    conservativeSubmissionRequested(),
    conservativeSubmitted({ status: "PARTIALLY_FILLED" }),
    fill(),
    record("order.cancel_requested", {
      clientOrderId: "h-BTCUSDT-1",
      brokerOrderId: "9001",
      symbol: "BTCUSDT",
      side: "BUY",
      type: "LIMIT",
      price: "100",
      quantity: "1",
      executedQuantity: "0.4",
      status: "PARTIALLY_FILLED",
      reason: "TRAILING_BUY_REPRICE",
    }),
    record("order.cancelled", {
      clientOrderId: "h-BTCUSDT-1",
      brokerOrderId: "9001",
      symbol: "BTCUSDT",
      side: "BUY",
      type: "LIMIT",
      price: "100",
      quantity: "1",
      executedQuantity: "0.4",
      status: "CANCELED",
    }),
  ]
  const projection = projectHarvesterJournalRecovery({ records })
  assert.equal(projection.ok, true)

  const market = new Market({
    venue: "binance",
    symbol: "BTCUSDT",
    baseAsset: new Asset({ id: "binance:BTC",
code: "BTC" }),
    quoteAsset: new Asset({ id: "binance:USDT",
code: "USDT" }),
  })
  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map([["BTCUSDT", market]]),
  })

  assert.equal(restored.ok, true)
  assert.deepEqual([...restored.data.pausedMarkets], ["BTCUSDT"])
  assert.deepEqual([...restored.data.durablePausedMarkets], ["BTCUSDT"])
  assert.deepEqual([...restored.data.recoveryManagedPausedMarkets], [])
  assert.deepEqual([...restored.data.trailingBuyRepriceIntents], [])
  assert.equal(restored.data.orderRegistry.orders[0].status, "CANCELED")
  assert.equal(restored.data.orderRegistry.orders[0].executedQuantity.amount, "0.4")
})


test("rejects a second cancellation intent while the first outcome is unresolved", () => {
  const cancellation = record("order.cancel_requested", {
    clientOrderId: "h-BTCUSDT-1",
    brokerOrderId: "9001",
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    price: "100",
    quantity: "1",
    executedQuantity: "0",
    status: "OPEN",
    reason: "TRAILING_BUY_REPRICE",
  })
  const result = projectHarvesterJournalRecovery({
    records: [submissionRequested(), submitted(), cancellation, {
      ...cancellation,
      id: "duplicate-cancel-request",
      payload: { ...cancellation.payload,
id: "duplicate-cancel-request" },
    }],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /cannot be retried or duplicated/)
})

test("requires a durable cancellation intent before accepting a cancellation failure", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(),
      submitted(),
      record("order.cancel_failed", {
        clientOrderId: "h-BTCUSDT-1",
        brokerOrderId: "9001",
        symbol: "BTCUSDT",
        side: "BUY",
        outcome: "NOT_CANCELED",
      }),
    ],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /no preceding durable cancellation intent/)
})


test("rejects trading activity journaled after the closing account snapshot", () => {
  const balances = [{ asset: "BTC",
free: "0.5",
locked: "0",
total: "0.5" }]
  const result = projectHarvesterJournalRecovery({
    records: [
      record("harvester.started", {
        broker: "binance",
        strategyMode: "conservative",
        enabledMarkets: ["BTCUSDT"],
        tradingEnabled: true,
      }),
      record("account.snapshot_captured", {
        phase: "CLOSING",
        sourceTime: 200,
        auditStatus: "COMPLETE",
        balances,
        auditReasons: [],
      }),
      submissionRequested(),
    ],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /after its closing account snapshot/)
})


test("rejects multiple fully filled SELL orders before one recovery-cycle completion", () => {
  const records = completedCycleRecords.slice()
  records.splice(6, 0,
    record("order.submission_requested", {
      clientOrderId: "h-BTCUSDT-sell-2",
      symbol: "BTCUSDT",
      side: "SELL",
      type: "LIMIT",
      price: "125.625",
      quantity: "0.1",
      status: "PENDING",
    }),
    record("order.submitted", {
      clientOrderId: "h-BTCUSDT-sell-2",
      brokerOrderId: "9003",
      symbol: "BTCUSDT",
      side: "SELL",
      type: "LIMIT",
      price: "125.625",
      quantity: "0.1",
      status: "FILLED",
    }),
    record("execution.fill_applied", {
      fillId: "binance:BTCUSDT:trade-3",
      tradeId: "trade-3",
      brokerOrderId: "9003",
      clientOrderId: "h-BTCUSDT-sell-2",
      symbol: "BTCUSDT",
      side: "SELL",
      price: "125.625",
      quantity: "0.1",
      quoteQuantity: "12.5625",
      liquidityRole: "MAKER",
      commissions: [],
      commissionStatus: "COMPLETE",
    }),
  )

  const result = projectHarvesterJournalRecovery({ records })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /Multiple fully filled Harvester SELL orders/)
})


test("rejects account snapshots whose exchange source time moves backwards", () => {
  const balances = [{ asset: "BTC",
free: "0.5",
locked: "0",
total: "0.5" }]
  const result = projectHarvesterJournalRecovery({
    records: [
      record("harvester.started", {
        broker: "binance",
        strategyMode: "conservative",
        enabledMarkets: ["BTCUSDT"],
        tradingEnabled: true,
      }),
      record("account.snapshot_captured", {
        phase: "OPENING",
        sourceTime: 200,
        auditStatus: "COMPLETE",
        balances,
        auditReasons: [],
      }),
      record("account.snapshot_captured", {
        phase: "CLOSING",
        sourceTime: 100,
        auditStatus: "COMPLETE",
        balances,
        auditReasons: [],
      }),
    ],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /sourceTime moved backwards/)
})

test("rejects open-order audit timestamps that move backwards", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      record("account.open_orders_captured", {
        phase: "PREFLIGHT",
        observedAt: 200,
        readiness: "READY",
        orderCount: 0,
        orders: [],
        blockReasons: [],
      }),
      record("account.open_orders_captured", {
        phase: "PREFLIGHT",
        observedAt: 100,
        readiness: "READY",
        orderCount: 0,
        orders: [],
        blockReasons: [],
      }),
    ],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /observedAt moved backwards/)
})


test("rejects a PREFLIGHT balance baseline written after trading activity", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(),
      record("account.snapshot_captured", {
        phase: "PREFLIGHT",
        sourceTime: 100,
        auditStatus: "COMPLETE",
        balances: [{ asset: "BTC",
free: "1",
locked: "0",
total: "1" }],
        auditReasons: [],
      }),
    ],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /PREFLIGHT account snapshot must precede trading activity/)
})

test("rejects a PREFLIGHT open-order baseline written after trading activity", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(),
      record("account.open_orders_captured", {
        phase: "PREFLIGHT",
        observedAt: 100,
        readiness: "READY",
        orderCount: 0,
        orders: [],
        blockReasons: [],
      }),
    ],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /PREFLIGHT open-order snapshot must precede trading activity/)
})


const harvesterRecord = (...parameters) => {
  const [name, data, id = name] = parameters
  return ({
    id,
    payload: { id,
name,
data },
    position: { fileName: "session.jsonl",
lineNumber: 1 },
  })
}

test("projects unowned-order evidence as a sticky safety blocker without a separate pause event", () => {
  const result = projectHarvesterJournalRecovery({
    records: [harvesterRecord("execution.unowned_order", {
      clientOrderId: "external-client",
      brokerOrderId: "external-broker",
      symbol: "BTCUSDT",
      side: "SELL",
      status: "FILLED",
      reason: "UNKNOWN_OR_EXTERNAL_ORDER_EVENT",
    })],
  })

  assert.equal(result.ok, true)
  assert.deepEqual(result.data.stickySafetyBlockers, [{
    eventName: "execution.unowned_order",
    symbol: "BTCUSDT",
    reason: "UNKNOWN_OR_EXTERNAL_ORDER_EVENT",
    clientOrderId: "external-client",
    brokerOrderId: "external-broker",
    sequence: 0,
  }])
  assert.deepEqual(result.data.pausedMarkets, [])
})

test("projects invalid-fill and accounting-failure evidence as sticky blockers without pause events", () => {
  for (const [eventName, data] of [
    ["execution.invalid_fill", {
      clientOrderId: "h-BTCUSDT-1",
      symbol: "BTCUSDT",
      side: "BUY",
      status: "NEW",
      reason: "IDENTITY_MISMATCH",
    }],
    ["execution.accounting_failed", {
      clientOrderId: "h-BTCUSDT-1",
      symbol: "BTCUSDT",
      side: "BUY",
      status: "FILLED",
      fillId: "binance:BTCUSDT:trade-1",
      reason: "FILL_ACCOUNTING",
    }],
  ]) {
    const result = projectHarvesterJournalRecovery({
      records: [harvesterRecord(eventName, data)],
    })

    assert.equal(result.ok, true, `${eventName  } must be retained as safety evidence`)
    assert.equal(result.data.stickySafetyBlockers.length, 1)
    assert.equal(result.data.stickySafetyBlockers[0].eventName, eventName)
    assert.equal(result.data.stickySafetyBlockers[0].symbol, "BTCUSDT")
    assert.equal(result.data.pausedMarkets.length, 0)
  }
})

test("rejects an unknown Harvester event instead of silently skipping potentially stateful evidence", () => {
  const result = projectHarvesterJournalRecovery({
    records: [harvesterRecord("execution.future_safety_event", { symbol: "BTCUSDT" })],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /unknown Harvester recovery event/)
})

test("ignores unknown events from other sources without treating them as Harvester recovery facts", () => {
  const result = projectHarvesterJournalRecovery({
    records: [{
      ...record("external.future_event", { symbol: "BTCUSDT" }),
      payload: { id: "external.future_event",
source: "external",
name: "external.future_event",
data: { symbol: "BTCUSDT" } },
    }],
  })

  assert.equal(result.ok, true)
  assert.deepEqual(result.data.stickySafetyBlockers, [])
})

function createPreflightRecoveryClosingSnapshotRecords() {
  const balances = [{
    asset: "BTC",
    free: "0.5",
    locked: "0",
    total: "0.5",
  }]
  return [
        record("account.snapshot_captured", {
          phase: "PREFLIGHT",
          sourceTime: 100,
          auditStatus: "COMPLETE",
          balances,
          auditReasons: [],
        }),
        record("account.open_orders_captured", {
          phase: "PREFLIGHT",
          observedAt: 100,
          readiness: "READY",
          orderCount: 0,
          orders: [],
          blockReasons: [],
        }),
        record("harvester.started", {
          broker: "binance",
          strategyMode: "conservative",
          enabledMarkets: ["BTCUSDT"],
          tradingEnabled: true,
        }),
        record("account.snapshot_captured", {
          phase: "RECOVERY",
          sourceTime: 200,
          auditStatus: "COMPLETE",
          balances,
          auditReasons: [],
        }),
        record("account.open_orders_captured", {
          phase: "RECOVERY",
          observedAt: 200,
          readiness: "READY",
          orderCount: 0,
          orders: [],
          blockReasons: [],
        }),
        record("account.snapshot_captured", {
          phase: "CLOSING",
          sourceTime: 300,
          auditStatus: "COMPLETE",
          balances,
          auditReasons: [],
        }),
  ]
}

test("accepts RECOVERY account and open-order snapshots between PREFLIGHT and CLOSING", () => {
  const result = projectHarvesterJournalRecovery({
    records: createPreflightRecoveryClosingSnapshotRecords(),
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.data.accountSnapshots.map(({ phase }) => phase), [
    "PREFLIGHT",
    "RECOVERY",
    "CLOSING",
  ])
  assert.deepEqual(result.data.openOrderSnapshots.map(({ phase }) => phase), [
    "PREFLIGHT",
    "RECOVERY",
  ])
})


test("restores sticky safety blockers into durable and effective market pauses", () => {
  const projection = projectHarvesterJournalRecovery({
    records: [harvesterRecord("execution.unowned_order", {
      clientOrderId: "external-client",
      brokerOrderId: "external-broker",
      symbol: "BTCUSDT",
      side: "SELL",
      status: "FILLED",
      reason: "UNKNOWN_OR_EXTERNAL_ORDER_EVENT",
    })],
  })
  assert.equal(projection.ok, true)

  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map(),
  })

  assert.equal(restored.ok, true)
  assert.equal(restored.data.pausedMarkets.has("BTCUSDT"), true)
  assert.equal(restored.data.durablePausedMarkets.has("BTCUSDT"), true)
  assert.equal(restored.data.stickySafetyBlockers.length, 1)
})

test("ignores explicitly classified Harvester diagnostics without treating them as recovery facts", () => {
  const result = projectHarvesterJournalRecovery({
    records: [
      harvesterRecord("harvester.process_started", { runtimeSessionId: "session-1" }),
      harvesterRecord("broker.connected", { broker: "binance" }),
      harvesterRecord("strategy.decision", { symbol: "BTCUSDT" }),
      harvesterRecord("execution.duplicate_fill", { symbol: "BTCUSDT" }),
    ],
  })

  assert.equal(result.ok, true)
  assert.deepEqual(result.data.stickySafetyBlockers, [])
  assert.deepEqual(result.data.orders, [])
})

test("rejects a RECOVERY snapshot that appears before the Journal session starts", () => {
  const result = projectHarvesterJournalRecovery({
    records: [record("account.snapshot_captured", {
      phase: "RECOVERY",
      sourceTime: 100,
      auditStatus: "COMPLETE",
      balances: [],
      auditReasons: [],
    })],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /RECOVERY account snapshot requires a started Journal session/)
})

test("rejects a RECOVERY open-order snapshot that appears before the Journal session starts", () => {
  const result = projectHarvesterJournalRecovery({
    records: [record("account.open_orders_captured", {
      phase: "RECOVERY",
      observedAt: 100,
      readiness: "READY",
      orderCount: 0,
      orders: [],
      blockReasons: [],
    })],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /RECOVERY open-order snapshot requires a started Journal session/)
})

test("fails closed when an unknown recovery event has no source classification", () => {
  const result = projectHarvesterJournalRecovery({
    records: [record("execution.future_safety_event", { symbol: "BTCUSDT" })],
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /unknown Harvester recovery event/)
})

function createExecutionSafetyMarket() {
  const baseAsset = new Asset({
    id: "asset:DOGE",
    code: "DOGE",
  })
  const quoteAsset = new Asset({
    id: "asset:USDT",
    code: "USDT",
  })
  const market = new Market({
    venue: "binance",
    symbol: "DOGEUSDT",
    baseAsset,
    quoteAsset,
  })
  return {
    baseAsset,
    quoteAsset,
    market,
  }
}

function createExecutionSafetyOrder({ market, quoteAsset, baseAsset }) {
  return new CanonicalOrder({
    clientOrderId: "harvester-client-1",
    brokerOrderId: "broker-order-1",
    market,
    side: "BUY",
    type: "LIMIT",
    limitPrice: new Money({
      amount: "99.95",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "1",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0.5",
      asset: baseAsset,
    }),
    status: "PARTIALLY_FILLED",
    createdAt: 1,
    acknowledgedAt: 1,
    updatedAt: 2,
  })
}

function createExecutionSafetyFill({ market, quoteAsset, baseAsset }) {
  return new Fill({
    tradeId: "trade-1",
    brokerOrderId: "broker-order-1",
    clientOrderId: "harvester-client-1",
    market,
    side: "BUY",
    price: new Money({
      amount: "99.95",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "0.5",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "49.975",
      asset: quoteAsset,
    }),
    liquidityRole: "MAKER",
    executedAt: 2,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

function createExecutionSafetyProjectionRecords() {
  const marketContext = createExecutionSafetyMarket()
  const order = createExecutionSafetyOrder(marketContext)
  const fillRecord = createExecutionSafetyFill(marketContext)
  const facts = [
    ["execution.unowned_order", mapExecutionUnownedOrderData({ order })],
    ["execution.invalid_fill", mapExecutionInvalidFillData({
      order,
      fill: fillRecord,
      reason: "IDENTITY_MISMATCH",
    })],
    ["execution.accounting_failed", mapExecutionAccountingFailedData({
      order,
      fill: fillRecord,
      error: new Error("accounting mismatch"),
    })],
  ]
  return facts.map(([name, result]) => {
    assert.equal(result.ok, true)
    return harvesterRecord(name, result.data)
  })
}

test("preserves execution safety DTOs through projection and restoration", () => {
  const projection = projectHarvesterJournalRecovery({
    records: createExecutionSafetyProjectionRecords(),
  })
  assert.equal(projection.ok, true)
  assert.deepEqual(projection.data.stickySafetyBlockers.map(({ eventName, symbol }) => [eventName, symbol]), [
    ["execution.unowned_order", "DOGEUSDT"],
    ["execution.invalid_fill", "DOGEUSDT"],
    ["execution.accounting_failed", "DOGEUSDT"],
  ])
  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map(),
  })
  assert.equal(restored.ok, true)
  assert.equal(restored.data.pausedMarkets.has("DOGEUSDT"), true)
  assert.equal(restored.data.durablePausedMarkets.has("DOGEUSDT"), true)
  assert.equal(restored.data.stickySafetyBlockers.length, 3)
})


test("fails closed when a fully filled SELL has no explicit recovery-cycle outcome", () => {
  const result = projectHarvesterJournalRecovery({
    records: completedCycleRecords.slice().slice(0, 6),
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /fully filled SELL has no explicit recovery-cycle outcome/)
})

test("preserves an explicitly evaluated residual sell-through without resetting the recovery basis", () => {
  const records = createFirstSellThroughRecords()
  appendSellThroughContinuation({ records })
  const result = projectHarvesterJournalRecovery({ records })
  assert.equal(result.ok, true)
  assert.equal(result.data.recoveryCycleEvaluations.length, 1)
  assert.equal(result.data.recoveryCycleEvaluations[0].outcome, "CONTINUE_SELL_THROUGH")
  assert.equal(result.data.recoveryCycleEvaluations[0].sellOrderClientId, "h-BTCUSDT-sell-1")
  assert.deepEqual(result.data.recoveryCycles, [])
  const restored = restoreHarvesterJournalState({
    projection: result,
    marketMetadata: new Map([["BTCUSDT", canonicalMarket]]),
  })
  assert.equal(restored.ok, true)
  assert.equal(restored.data.pausedMarkets.has("BTCUSDT"), false)
  assert.equal(restored.data.durablePausedMarkets.has("BTCUSDT"), false)
  assert.equal(restored.data.recoveryCycleEvaluations.length, 1)
  const position = restored.data.portfolio.getPosition({ symbol: "BTCUSDT" })
  assert.equal(position.baseQuantity.amount, "0.0996")
  assert.equal(position.freeBaseQuantity.amount, "0")
  assert.equal(position.spent.amount, "50")
  const ledger = restored.data.recoveryLedgers.get(canonicalMarket.id)
  assert.equal(ledger.netSellProceeds, "41.1")
})


function createFirstSellThroughRecords() {
  const records = completedCycleRecords.slice().slice(0, 6)
  records[3] = record("order.submission_requested", {
    clientOrderId: "h-BTCUSDT-sell-1",
    symbol: "BTCUSDT",
    side: "SELL",
    type: "LIMIT",
    price: "102.75",
    quantity: "0.4",
    status: "PENDING",
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:coin-grabber:BTCUSDT",
    purpose: "RECOVERY_SELL",
  })
  records[4] = record("order.submitted", {
    clientOrderId: "h-BTCUSDT-sell-1",
    brokerOrderId: "9002",
    symbol: "BTCUSDT",
    side: "SELL",
    type: "LIMIT",
    price: "102.75",
    quantity: "0.4",
    status: "FILLED",
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:coin-grabber:BTCUSDT",
    purpose: "RECOVERY_SELL",
  })
  records[5] = record("execution.fill_applied", {
    fillId: "binance:BTCUSDT:trade-2",
    tradeId: "trade-2",
    brokerOrderId: "9002",
    clientOrderId: "h-BTCUSDT-sell-1",
    symbol: "BTCUSDT",
    side: "SELL",
    price: "102.75",
    quantity: "0.4",
    quoteQuantity: "41.1",
    liquidityRole: "MAKER",
    commissions: [],
    commissionStatus: "COMPLETE",
  })
  return records
}

function appendSellThroughContinuation({ records }) {
  records.push(harvesterRecord("recovery.cycle_not_completed", {
    symbol: "BTCUSDT",
    marketId: "binance:BTCUSDT",
    sellOrderClientId: "h-BTCUSDT-sell-1",
    sellOrderBrokerOrderId: "9002",
    outcome: "CONTINUE_SELL_THROUGH",
    reason: "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY",
    realizedNetProfit: "-8.9",
    activeQuantity: "0.0996",
    keepQuantity: "0.01",
    minProfit: "0.01",
  }))
}

function appendSecondSellThroughOrder({ records }) {
  records.push(record("order.submission_requested", {
    clientOrderId: "h-BTCUSDT-sell-2",
    symbol: "BTCUSDT",
    side: "SELL",
    type: "LIMIT",
    price: "102.75",
    quantity: "0.0896",
    status: "PENDING",
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:coin-grabber:BTCUSDT",
    purpose: "RECOVERY_SELL",
  }))
  records.push(record("order.submitted", {
    clientOrderId: "h-BTCUSDT-sell-2",
    brokerOrderId: "9003",
    symbol: "BTCUSDT",
    side: "SELL",
    type: "LIMIT",
    price: "102.75",
    quantity: "0.0896",
    status: "FILLED",
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:coin-grabber:BTCUSDT",
    purpose: "RECOVERY_SELL",
  }))
  records.push(record("execution.fill_applied", {
    fillId: "binance:BTCUSDT:trade-3",
    tradeId: "trade-3",
    brokerOrderId: "9003",
    clientOrderId: "h-BTCUSDT-sell-2",
    symbol: "BTCUSDT",
    side: "SELL",
    price: "102.75",
    quantity: "0.0896",
    quoteQuantity: "9.2088",
    liquidityRole: "MAKER",
    commissions: [],
    commissionStatus: "COMPLETE",
  }))
  records.push(record("recovery.cycle_completed", {
    symbol: "BTCUSDT",
    marketId: "binance:BTCUSDT",
    freeQuantity: "0.01",
    keepQuantity: "0.01",
    minProfit: "0.01",
    realizedNetProfit: "0.3088",
  }))
}

function createSellThroughRecoveryRecords() {
  const records = createFirstSellThroughRecords()
  appendSellThroughContinuation({ records })
  appendSecondSellThroughOrder({ records })
  return records
}

test("allows another fully filled SELL only after the prior SELL has an explicit continue-sell-through outcome", () => {
  const records = createSellThroughRecoveryRecords()
  const result = projectHarvesterJournalRecovery({ records })
  assert.equal(result.ok, true)
  assert.equal(result.data.recoveryCycleEvaluations.length, 1)
  assert.equal(result.data.recoveryCycleEvaluations[0].outcome, "CONTINUE_SELL_THROUGH")
  assert.equal(result.data.recoveryCycles.length, 1)
  assert.equal(result.data.recoveryCycles[0].completedOrderClientId, "h-BTCUSDT-sell-2")
})
test("restores a BLOCKED cycle evaluation as a market pause", () => {
  const records = completedCycleRecords.slice().slice(0, 6)
  records.push(harvesterRecord("recovery.cycle_not_completed", {
    symbol: "BTCUSDT",
marketId: "binance:BTCUSDT",
    sellOrderClientId: "h-BTCUSDT-sell-1",
sellOrderBrokerOrderId: "9002",
    outcome: "BLOCKED",
reason: "RECOVERY_SELL_FAILED_MIN_PROFIT",
    realizedNetProfit: "-1",
activeQuantity: "0.01",
keepQuantity: "0.01",
minProfit: "0.01",
  }))
  const projection = projectHarvesterJournalRecovery({ records })
  assert.equal(projection.ok, true)
  const restored = restoreHarvesterJournalState({
    projection,
    marketMetadata: new Map([["BTCUSDT", canonicalMarket]]),
  })
  assert.equal(restored.ok, true)
  assert.equal(restored.data.pausedMarkets.has("BTCUSDT"), true)
  assert.equal(restored.data.durablePausedMarkets.has("BTCUSDT"), true)
  assert.equal(restored.data.recoveryCycleEvaluations.length, 1)
})


test("reads historical Recovery Seller submission facts as canonical LPR ownership", () => {
  const historicalOwnership = {
    strategyId: "RS_recoverySeller",
    positionId: "historical-position:BTCUSDT",
    purpose: "RECOVERY_BUY",
    cycleId: "historical-cycle-001",
  }
  const result = projectHarvesterJournalRecovery({
    records: [
      submissionRequested(historicalOwnership),
      submitted(historicalOwnership),
    ],
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.equal(result.data.orders[0].strategyId, StrategyId.LEGACY_POSITION_REDUCER,
    "Historical durable order facts must project with canonical LPR identity.")
  assert.equal(result.data.orders[0].positionId, historicalOwnership.positionId,
    "Historical Position attribution must remain unchanged.")
  assert.equal(result.data.orders[0].cycleId, historicalOwnership.cycleId,
    "Historical recovery-cycle attribution must remain unchanged.")
})


test("restores historical RS-owned journal orders with canonical LPR registry ownership", () => {
  const projected = projectHarvesterJournalRecovery({
    records: [
      submissionRequested({
        purpose: "RECOVERY_BUY",
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        positionId: "historical-position:BTCUSDT",
        cycleId: "historical-cycle-001",
      }),
      submitted({
        purpose: "RECOVERY_BUY",
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        positionId: "historical-position:BTCUSDT",
        cycleId: "historical-cycle-001",
        status: "FILLED",
        executedQuantity: "1",
      }),
      fill({
        purpose: "RECOVERY_BUY",
        strategyId: "RS_recoverySeller",
        positionId: "historical-position:BTCUSDT",
        cycleId: "historical-cycle-001",
        quantity: "1",
        quoteQuantity: "100",
      }),
    ],
  })
  assert.equal(projected.ok, true, projected.errors?.map(({ message }) => message).join("; "))

  const historicalProjection = {
    ok: true,
    data: {
      ...projected.data,
      orders: projected.data.orders.map((order) => ({
        ...order,
        strategyId: "RS_recoverySeller",
      })),
    },
  }
  const restored = restoreHarvesterJournalState({
    projection: historicalProjection,
    marketMetadata: new Map([[canonicalMarket.symbol, canonicalMarket]]),
  })

  assert.equal(restored.ok, true, restored.errors?.map(({ message }) => message).join("; "))
  assert.equal(
    restored.data.orderRegistry.getOwnership({ clientOrderId: "h-BTCUSDT-1" }).strategyId,
    StrategyId.LEGACY_POSITION_REDUCER,
    "Historical persisted order ownership must be registered under the canonical LPR identity.",
  )
})
