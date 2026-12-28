import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { Asset, Market } from "@coinzilla/entities"
import { Portfolio } from "../../domain/portfolio/portfolio.js"
import { OrderRegistry } from "../../domain/orders/order-registry.js"
import { StrategyId } from "../../shared/domain/strategy-ids.js"
import { createLegacyPositionReducerAccountingError } from "../../strategies/legacy-position-reducer/index.js"
import { createHarvesterStrategySubmissionOwnershipValidator } from "../../bootstrap/create-harvester-strategy-submission-ownership-validator.js"
import { createHarvesterJournalReplayAdapters } from "../../bootstrap/create-harvester-journal-replay-adapters.js"
import { createHarvesterOperationalStateProjectors } from "../../bootstrap/create-harvester-operational-state-projectors.js"
import { projectHarvesterOperationalState } from "../infrastructure/project-harvester.js"
import { restoreHarvesterOperationalState } from "./restore-state.js"

const market = new Market({
  venue: "binance",
  symbol: "BTCUSDT",
  baseAsset: new Asset({ id: "asset:BTC",
code: "BTC" }),
  quoteAsset: new Asset({ id: "asset:USDT",
code: "USDT" }),
})
const sessionId = "process-session-restore"
const fingerprint = "f".repeat(64)
const blockerId = "b".repeat(64)

const conservativeBuyOwnership = Object.freeze({
  strategyId: StrategyId.COIN_GRABBER,
  positionId: "position:coin-grabber:BTCUSDT",
  purpose: "CONSERVATIVE_BUY",
})


const record = (...[sequence, factType, data, factId = `${factType  }:${  sequence}`, runtimeSessionId = sessionId]) => ({
  sequence: String(sequence),
  factId,
  factType,
  runtimeSessionId,
  data,
})

function createPreflightRecords({ externalOpenOrder }) {
  return [
    record(0, "LEDGER_INITIALIZED", { schemaVersion: 1 }, "durable-facts:genesis"),
    record(1, "CONFIGURATION_BASELINE", {
      schemaVersion: 1,
      strategyName: "conservative",
      markets: ["BTCUSDT"],
      fingerprint,
    }, `configuration-baseline:${fingerprint}`),
    record(2, "PROCESS_STARTED", {
      configurationFingerprint: fingerprint,
      strategyName: "conservative",
      markets: ["BTCUSDT"],
      tradingEnabled: true,
    }, `process-started:${sessionId}`),
    record(3, "ACCOUNT_SNAPSHOT_CAPTURED", {
      phase: "PREFLIGHT",
      auditStatus: "COMPLETE",
      sourceTime: 1_700_000_000_000,
      assetCount: 0,
      balances: [],
      auditReasons: [],
    }),
    record(4, "ACCOUNT_OPEN_ORDERS_CAPTURED", {
      phase: "PREFLIGHT",
      observedAt: 1_700_000_000_001,
      readiness: externalOpenOrder ? "BLOCKED" : "READY",
      orderCount: externalOpenOrder ? 1 : 0,
      orders: externalOpenOrder ? [{
        symbol: "BTCUSDT",
        clientOrderId: "manual-client-1",
        brokerOrderId: "broker-manual-1",
        side: "BUY",
        type: "LIMIT",
        price: "90",
        quantity: "0.1",
        executedQuantity: "0",
        status: "NEW",
      }] : [],
      blockReasons: externalOpenOrder ? ["UNOWNED_OPEN_ORDERS"] : [],
    }),
  ]
}

function createOwnedOrderRecords() {
  return [
    record(5, "ORDER_SUBMISSION_INTENT", {
      clientOrderId: "harvester-client-1",
      marketId: market.id,
      venue: market.venue,
      symbol: market.symbol,
      baseAssetId: market.baseAsset.id,
      quoteAssetId: market.quoteAsset.id,
      side: "BUY",
      type: "LIMIT_MAKER",
      price: "100",
      quantity: "0.1",
      purpose: "CONSERVATIVE_BUY",
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "cg-position-1",
    }, "order-submission-intent:harvester-client-1"),
    record(6, "ORDER_SUBMISSION_OUTCOME", {
      clientOrderId: "harvester-client-1",
      marketId: market.id,
      venue: market.venue,
      symbol: market.symbol,
      baseAssetId: market.baseAsset.id,
      quoteAssetId: market.quoteAsset.id,
      side: "BUY",
      type: "LIMIT_MAKER",
      price: "100",
      quantity: "0.1",
      executedQuantity: "0",
      purpose: "CONSERVATIVE_BUY",
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "cg-position-1",
      outcome: "ACKNOWLEDGED",
      brokerOrderId: "broker-order-1",
      status: "OPEN",
    }, "order-submission-outcome:harvester-client-1:ACKNOWLEDGED"),
    record(7, "EXECUTION_FILL_APPLIED", {
      fillId: "binance:BTCUSDT:trade-1",
      tradeId: "trade-1",
      brokerOrderId: "broker-order-1",
      clientOrderId: "harvester-client-1",
      marketId: market.id,
      venue: market.venue,
      symbol: market.symbol,
      baseAssetId: market.baseAsset.id,
      quoteAssetId: market.quoteAsset.id,
      side: "BUY",
      price: "100",
      quantity: "0.02",
      quoteQuantity: "2",
      purpose: "CONSERVATIVE_BUY",
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "cg-position-1",
      liquidityRole: "MAKER",
      executedAt: 1_700_000_000_002,
      commissionStatus: "COMPLETE",
      commissions: [],
    }, "execution-fill-applied:binance:BTCUSDT:trade-1"),
  ]
}

function createLegacyPositionReducerOrderFactData({ clientOrderId, side, purpose, quantity }) {
  return {
    clientOrderId,
    marketId: market.id,
    venue: market.venue,
    symbol: market.symbol,
    baseAssetId: market.baseAsset.id,
    quoteAssetId: market.quoteAsset.id,
    side,
    type: "LIMIT_MAKER",
    price: "100",
    quantity,
    purpose,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "rs-position-1",
    cycleId: "rs-cycle-1",
  }
}

function createLegacyPositionReducerOrderRecords({ side, purpose, quantity, quoteQuantity }) {
  const clientOrderId = "rs-client-1"
  const brokerOrderId = "rs-broker-1"
  const orderData = createLegacyPositionReducerOrderFactData({
    clientOrderId,
    side,
    purpose,
    quantity,
  })
  return [
    record(5, "ORDER_SUBMISSION_INTENT", orderData, `order-submission-intent:${clientOrderId}`),
    record(6, "ORDER_SUBMISSION_OUTCOME", {
      ...orderData,
      executedQuantity: "0",
      outcome: "ACKNOWLEDGED",
      brokerOrderId,
      status: "OPEN",
    }, `order-submission-outcome:${clientOrderId}:ACKNOWLEDGED`),
    record(7, "EXECUTION_FILL_APPLIED", {
      fillId: `binance:${market.symbol}:trade-rs-1`,
      tradeId: "trade-rs-1",
      brokerOrderId,
      clientOrderId,
      marketId: market.id,
      venue: market.venue,
      symbol: market.symbol,
      baseAssetId: market.baseAsset.id,
      quoteAssetId: market.quoteAsset.id,
      side,
      price: "100",
      quantity,
      quoteQuantity,
      liquidityRole: "MAKER",
      executedAt: 1_700_000_000_002,
      commissionStatus: "COMPLETE",
      commissions: [],
    }, `execution-fill-applied:binance:${market.symbol}:trade-rs-1`),
  ]
}

function createAccountBlockerRecord() {
  return record(8, "SAFETY_BLOCKER_RAISED", {
    blockerId,
    scope: "ACCOUNT",
    symbol: null,
    reason: "ACCOUNTING_INTEGRITY_FAILURE",
    evidenceDigest: "a".repeat(64),
  }, `safety-blocker-raised:${blockerId}`)
}

const records = ({ accountBlocker = false, externalOpenOrder = false } = {}) => [
  ...createPreflightRecords({ externalOpenOrder }),
  ...createOwnedOrderRecords(),
  ...(accountBlocker ? [createAccountBlockerRecord()] : []),
]

const validateStrategySubmissionOwnership = createHarvesterStrategySubmissionOwnershipValidator()
const strategyProjectors = createHarvesterOperationalStateProjectors()
const strategyReplayAdapters = createHarvesterJournalReplayAdapters()
const restoreCandidate = (options) => restoreHarvesterOperationalState({
  projectOperationalState: ({ records: factRecords }) => projectHarvesterOperationalState({
    records: factRecords,
    createLegacyPositionReducerAccountingError,
    validateStrategySubmissionOwnership,
    strategyProjectors,
    strategyReplayAdapters,
  }),
  strategyReplayAdapters,
  ...options,
})

const makeStore = (recordsValue) => ({
  readAll: async () => ({
    ok: true,
    data: {
      records: recordsValue,
      durableWriteSupported: true,
      lastCommittedSequence: String(recordsValue.length - 1),
      lastCommittedDigest: "c".repeat(64),
    },
  }),
})

test("restores an offline candidate Portfolio, RecoveryLedger map, and UNKNOWN owned order", async () => {
  const result = await restoreCandidate({
    operationalStateStore: makeStore(records()),
    marketMetadata: new Map([[market.symbol, { market }]]),
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.ok(result.data.portfolio instanceof Portfolio, "The candidate must use the canonical Portfolio aggregate.")
  assert.ok(result.data.orderRegistry instanceof OrderRegistry, "The candidate must use the canonical OrderRegistry aggregate.")
  assert.equal(result.data.orderRegistry.getOrder({ clientOrderId: "harvester-client-1" }).status, "UNKNOWN", "Every acknowledged order must remain UNKNOWN until exchange reconciliation.")
  assert.equal(result.data.orderRegistry.getOrder({ clientOrderId: "harvester-client-1" }).executedQuantity.amount, "0.02", "The candidate order must retain exact durable fill quantity.")
  assert.equal(result.data.portfolio.getPosition({ marketId: market.id }).baseQuantity.amount, "0.02", "Durable BUY fills must rebuild canonical Portfolio inventory.")
  assert.equal(result.data.portfolio.getPosition({ marketId: market.id }).spent.amount, "2", "Durable BUY fills must rebuild exact quote cost.")
  assert.equal(result.data.recoveryLedgers.get(market.id).buyCost, "2", "The candidate RecoveryLedger must remain aligned with Portfolio.spent.")
  assert.equal(result.data.orderSubmissionOutcomes.length, 1, "Exact broker acknowledgement facts must remain available beside the UNKNOWN candidate order.")
  assert.equal(result.data.orderSubmissionOutcomes[0].executedQuantity, "0", "Operational-state restoration regression: expected result.data.orderSubmissionOutcomes[0].executedQuantity to equal \"0\".")
  assert.deepEqual(result.data.orderCancellationOutcomes, [], "Operational-state restoration regression: expected result.data.orderCancellationOutcomes to deeply equal [].")
  assert.deepEqual(result.data.recoveryCycles, [], "Operational-state restoration regression: expected result.data.recoveryCycles to deeply equal [].")
  assert.deepEqual(result.data.recoveryCycleEvaluations, [], "Operational-state restoration regression: expected result.data.recoveryCycleEvaluations to deeply equal [].")
  assert.equal(result.data.requiresExchangeReconciliation, true, "Candidate restoration must not open the trading gate.")
  assert.equal(result.data.historyCoverageComplete, false, "The candidate must not infer global market-history completeness.")
  assert.equal(result.data.candidateOnly, true, "Operational-state restoration regression: expected result.data.candidateOnly to equal true.")
  assert.equal(result.data.restorationEnabled, false, "Operational-state restoration regression: expected result.data.restorationEnabled to equal false.")
})

test("expands an account-scoped blocker to every configured market in the candidate pause set", async () => {
  const result = await restoreCandidate({
    operationalStateStore: makeStore(records({ accountBlocker: true })),
    marketMetadata: new Map([[market.symbol, { market }]]),
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.deepEqual([...result.data.durablePausedMarkets], ["BTCUSDT"], "An account-level blocker must pause every configured market.")
  assert.equal(result.data.stickySafetyBlockers[0].scope, "ACCOUNT", "Operational-state restoration regression: expected result.data.stickySafetyBlockers[0].scope to equal \"ACCOUNT\".")
  assert.equal(result.data.stickySafetyBlockers[0].symbol, null, "Operational-state restoration regression: expected result.data.stickySafetyBlockers[0].symbol to equal null.")
})

test("fails closed when an account blocker cannot be expanded to canonical configured markets", async () => {
  const result = await restoreCandidate({
    operationalStateStore: makeStore(records({ accountBlocker: true })),
    marketMetadata: new Map(),
  })

  assert.equal(result.ok, false, "An account-level blocker must not disappear when configured markets are unavailable.")
})

test("refuses an unreadable or unverified Operational State Store record stream", async () => {
  const result = await restoreCandidate({
    operationalStateStore: { readAll: async () => ({ ok: true,
data: { records: [],
durableWriteSupported: false } }) },
    marketMetadata: new Map(),
  })

  assert.equal(result.ok, false, "A non-durable source must never be accepted as restart recovery authority.")
})


test("preserves external account-wide open orders as evidence without adopting them into OrderRegistry", async () => {
  const result = await restoreCandidate({
    operationalStateStore: makeStore(records({ externalOpenOrder: true })),
    marketMetadata: new Map([[market.symbol, { market }]]),
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.equal(result.data.orderRegistry.getOrder({ clientOrderId: "manual-client-1" }), undefined, "A matching clientOrderId in an account snapshot is not proof of Harvester ownership.")
  assert.equal(result.data.orderRegistry.getActiveOrders().length, 1, "Only the durable Harvester-owned order intent may enter the candidate registry.")
  assert.equal(result.data.openOrderSnapshots.length, 1, "The external order must remain available as reconciliation evidence.")
  assert.equal(result.data.requiresExchangeReconciliation, true, "Operational-state restoration regression: expected result.data.requiresExchangeReconciliation to equal true.")
})


function createFirstCycleBuyExecutionRecords({
      clientOrderId,
      fillId,
    }) {
  return [
    record(5, "ORDER_SUBMISSION_INTENT", {
      clientOrderId,
      marketId: market.id,
      venue: market.venue,
      symbol: market.symbol,
      baseAssetId: market.baseAsset.id,
      quoteAssetId: market.quoteAsset.id,
      side: "BUY",
      type: "LIMIT_MAKER",
      price: "100",
      quantity: "0.41",
      ...conservativeBuyOwnership,
    }, `order-submission-intent:${clientOrderId}`),
    record(6, "ORDER_SUBMISSION_OUTCOME", {
      clientOrderId,
      marketId: market.id,
      venue: market.venue,
      symbol: market.symbol,
      baseAssetId: market.baseAsset.id,
      quoteAssetId: market.quoteAsset.id,
      side: "BUY",
      type: "LIMIT_MAKER",
      price: "100",
      quantity: "0.41",
      executedQuantity: "0.41",
      ...conservativeBuyOwnership,
      outcome: "ACKNOWLEDGED",
      brokerOrderId: "broker-cycle-one-buy",
      status: "FILLED",
    }, `order-submission-outcome:${clientOrderId}:ACKNOWLEDGED`),
    record(7, "EXECUTION_FILL_APPLIED", {
      fillId,
      tradeId: "cycle-one-buy-trade",
      brokerOrderId: "broker-cycle-one-buy",
      clientOrderId,
      marketId: market.id,
      venue: market.venue,
      symbol: market.symbol,
      baseAssetId: market.baseAsset.id,
      quoteAssetId: market.quoteAsset.id,
      side: "BUY",
      price: "100",
      quantity: "0.41",
      quoteQuantity: "41",
      liquidityRole: "MAKER",
      executedAt: 1000,
      commissionStatus: "COMPLETE",
      commissions: [],
    }, `execution-fill-applied:${fillId}`),
  ]
}

function createFirstCycleBuyRecords({ clientOrderId, fillId }) {
  return [
    record(0, "LEDGER_INITIALIZED", { schemaVersion: 1 }, "durable-facts:genesis"),
    record(1, "CONFIGURATION_BASELINE", {
      schemaVersion: 1,
      strategyName: "conservative",
      markets: ["BTCUSDT"],
      fingerprint,
    }, `configuration-baseline:${fingerprint}`),
    record(2, "PROCESS_STARTED", {
      configurationFingerprint: fingerprint,
      strategyName: "conservative",
      markets: ["BTCUSDT"],
      tradingEnabled: true,
    }, `process-started:${sessionId}`),
    record(3, "ACCOUNT_SNAPSHOT_CAPTURED", {
      phase: "PREFLIGHT",
      auditStatus: "COMPLETE",
      sourceTime: 100,
      assetCount: 0,
      balances: [],
      auditReasons: [],
    }),
    record(4, "ACCOUNT_OPEN_ORDERS_CAPTURED", {
      phase: "PREFLIGHT",
      observedAt: 101,
      readiness: "READY",
      orderCount: 0,
      orders: [],
      blockReasons: [],
    }),
    ...createFirstCycleBuyExecutionRecords({
      clientOrderId,
      fillId,
    }),
  ]
}

function createFirstCycleSellRecords({ clientOrderId, fillId }) {
  return [
    record(8, "ORDER_SUBMISSION_INTENT", {
      clientOrderId,
      marketId: market.id,
      venue: market.venue,
      symbol: market.symbol,
      baseAssetId: market.baseAsset.id,
      quoteAssetId: market.quoteAsset.id,
      side: "SELL",
      type: "LIMIT",
      price: "105",
      quantity: "0.4",
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "position:coin-grabber:BTCUSDT",
      purpose: "RECOVERY_SELL",
    }, `order-submission-intent:${clientOrderId}`),
    record(9, "ORDER_SUBMISSION_OUTCOME", {
      clientOrderId,
      marketId: market.id,
      venue: market.venue,
      symbol: market.symbol,
      baseAssetId: market.baseAsset.id,
      quoteAssetId: market.quoteAsset.id,
      side: "SELL",
      type: "LIMIT",
      price: "105",
      quantity: "0.4",
      executedQuantity: "0.4",
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "position:coin-grabber:BTCUSDT",
      purpose: "RECOVERY_SELL",
      outcome: "ACKNOWLEDGED",
      brokerOrderId: "broker-cycle-one-sell",
      status: "FILLED",
    }, `order-submission-outcome:${clientOrderId}:ACKNOWLEDGED`),
    record(10, "EXECUTION_FILL_APPLIED", {
      fillId,
      tradeId: "cycle-one-sell-trade",
      brokerOrderId: "broker-cycle-one-sell",
      clientOrderId,
      marketId: market.id,
      venue: market.venue,
      symbol: market.symbol,
      baseAssetId: market.baseAsset.id,
      quoteAssetId: market.quoteAsset.id,
      side: "SELL",
      price: "105",
      quantity: "0.4",
      quoteQuantity: "42",
      liquidityRole: "MAKER",
      executedAt: 1001,
      commissionStatus: "COMPLETE",
      commissions: [],
    }, `execution-fill-applied:${fillId}`),
  ]
}

function createResolvedBlockerRecords({ count, firstSequence }) {
  return Array.from({ length: count }, (...[, index]) => {
    const reason = `TEST_EVIDENCE_${index}`
    const evidenceDigest = String(index + 1).padStart(64, "0")
    const resolutionDigest = String(index + 101).padStart(64, "0")
    const resolvedBlockerId = createHash("sha256")
      .update(["MARKET", market.symbol, reason, evidenceDigest].join("\\0"))
      .digest("hex")
    return [
      record(firstSequence + index * 2, "SAFETY_BLOCKER_RAISED", {
        blockerId: resolvedBlockerId,
        scope: "MARKET",
        symbol: market.symbol,
        reason,
        evidenceDigest,
      }, `safety-blocker-raised:${resolvedBlockerId}`),
      record(firstSequence + index * 2 + 1, "SAFETY_BLOCKER_RESOLVED", {
        blockerId: resolvedBlockerId,
        resolvedBy: "reconciliation:test-fixture",
        resolution: "AUTHORITATIVE_RECONCILIATION",
        evidenceDigest: resolutionDigest,
      }, `safety-blocker-resolved:${resolvedBlockerId}`),
    ]
  }).flat()
}

function createCompletedCycleBoundaryRecords({ cycleCompletedSequence, firstBuyFillId, firstSellFillId, sellClientOrderId }) {
  return [
    record(cycleCompletedSequence, "RECOVERY_CYCLE_COMPLETED", {
      cycleId: "c".repeat(64),
      marketId: market.id,
      venue: market.venue,
      symbol: market.symbol,
      baseAssetId: market.baseAsset.id,
      quoteAssetId: market.quoteAsset.id,
      appliedFillIds: [firstBuyFillId, firstSellFillId],
      sellOrderClientId: sellClientOrderId,
      sellOrderBrokerOrderId: "broker-cycle-one-sell",
      buyCost: "41",
      spent: "41",
      netSellProceeds: "42",
      realizedNetProfit: "1",
      minProfit: "0.01",
      activeQuantity: "0.01",
      keepQuantity: "0.01",
      freeQuantity: "0.01",
      inventoryDisposition: null,
    }, `recovery-cycle-completed:${market.id}:${"c".repeat(64)}`),
    record(cycleCompletedSequence + 1, "PROCESS_STOPPED", {
      reason: "CLEAN_TEST_SHUTDOWN",
      clean: true,
    }, `process-stopped:${sessionId}`),
  ]
}

function createSecondSessionOrderIds() {
  return {
    clientOrderId: "harvester-cycle-two-buy",
    brokerOrderId: "broker-cycle-two-buy",
  }
}

function createSecondSessionRecords({ secondSessionId, fillId, firstSequence }) {
  const { clientOrderId, brokerOrderId } = createSecondSessionOrderIds()
  return [
    record(firstSequence, "PROCESS_STARTED", {
      configurationFingerprint: fingerprint,
      strategyName: "conservative",
      markets: ["BTCUSDT"],
      tradingEnabled: true,
    }, `process-started:${secondSessionId}`, secondSessionId),
    record(firstSequence + 1, "ORDER_SUBMISSION_INTENT", {
      clientOrderId,
      marketId: market.id,
      venue: market.venue,
      symbol: market.symbol,
      baseAssetId: market.baseAsset.id,
      quoteAssetId: market.quoteAsset.id,
      side: "BUY",
      type: "LIMIT_MAKER",
      price: "100",
      quantity: "0.2",
      ...conservativeBuyOwnership,
    }, `order-submission-intent:${clientOrderId}`, secondSessionId),
    record(firstSequence + 2, "ORDER_SUBMISSION_OUTCOME", {
      clientOrderId,
      marketId: market.id,
      venue: market.venue,
      symbol: market.symbol,
      baseAssetId: market.baseAsset.id,
      quoteAssetId: market.quoteAsset.id,
      side: "BUY",
      type: "LIMIT_MAKER",
      price: "100",
      quantity: "0.2",
      executedQuantity: "0.2",
      ...conservativeBuyOwnership,
      outcome: "ACKNOWLEDGED",
      brokerOrderId,
      status: "FILLED",
    }, `order-submission-outcome:${clientOrderId}:ACKNOWLEDGED`, secondSessionId),
    record(firstSequence + 3, "EXECUTION_FILL_APPLIED", {
      fillId,
      tradeId: "cycle-two-buy-trade",
      brokerOrderId,
      clientOrderId,
      marketId: market.id,
      venue: market.venue,
      symbol: market.symbol,
      baseAssetId: market.baseAsset.id,
      quoteAssetId: market.quoteAsset.id,
      side: "BUY",
      price: "100",
      quantity: "0.2",
      quoteQuantity: "20",
      liquidityRole: "MAKER",
      executedAt: 2000,
      commissionStatus: "COMPLETE",
      commissions: [],
    }, `execution-fill-applied:${fillId}`, secondSessionId),
  ]
}

function createCompletedCycleEvidence() {
  const firstBuyClientOrderId = "harvester-cycle-one-buy"
  const firstSellClientOrderId = "harvester-cycle-one-sell"
  const secondSessionId = "process-session-after-completed-cycle"
  const firstBuyFillId = "binance:BTCUSDT:cycle-one-buy-trade"
  const firstSellFillId = "binance:BTCUSDT:cycle-one-sell-trade"
  const secondBuyFillId = "binance:BTCUSDT:cycle-two-buy-trade"
  const cycleCompletedSequence = 51
  return [
    ...createFirstCycleBuyRecords({
      clientOrderId: firstBuyClientOrderId,
      fillId: firstBuyFillId,
    }),
    ...createFirstCycleSellRecords({
      clientOrderId: firstSellClientOrderId,
      fillId: firstSellFillId,
    }),
    ...createResolvedBlockerRecords({ count: 20, 
      firstSequence: 11 }),
    ...createCompletedCycleBoundaryRecords({
      cycleCompletedSequence,
      firstBuyFillId,
      firstSellFillId,
      sellClientOrderId: firstSellClientOrderId,
    }),
    ...createSecondSessionRecords({
      secondSessionId,
      fillId: secondBuyFillId,
      firstSequence: cycleCompletedSequence + 2,
    }),
  ]
}

test("replays a completed recovery cycle before later-session fills when non-projected evidence advances the durable sequence", async () => {
  const result = await restoreCandidate({
    operationalStateStore: makeStore(createCompletedCycleEvidence()),
    marketMetadata: new Map([[market.symbol, { market }]]),
  })

  assert.equal(result.ok, true, "A later-session BUY must not be replayed before the earlier committed cycle reset.")
  const position = result.data.portfolio.getPosition({ marketId: market.id })
  const recoveryLedger = result.data.recoveryLedgers.get(market.id)
  assert.equal(
    position.spent.amount,
    "20",
    "The second cycle must start with a fresh quote-cost basis after the first cycle's durable completion.",
  )
  assert.equal(
    recoveryLedger.buyCost,
    "20",
    "The RecoveryLedger must contain only the second cycle's BUY cost after the earlier completion boundary.",
  )
  assert.equal(
    position.baseQuantity.amount,
    "0.2",
    "Only the second cycle's BUY remains active strategy inventory after the earlier cycle completes.",
  )
  assert.equal(
    position.freeBaseQuantity.amount,
    "0.01",
    "The first cycle's retained inventory remains permanently free and unavailable to strategy orders.",
  )
  assert.equal(
    position.totalBaseQuantity.amount,
    "0.21",
    "The candidate Portfolio must retain both active and free inventory across process sessions.",
  )
})


test("uses the injected Operational State projector and returns its failure unchanged", async () => {
  const projectionError = new Error("Injected Operational State projection failure")
  const result = await restoreCandidate({
    operationalStateStore: makeStore(records()),
    marketMetadata: new Map([[market.symbol, { market }]]),
    projectOperationalState: () => ({
      ok: false,
      errors: [projectionError],
    }),
  })

  assert.equal(result.ok, false, "A failed injected projection must stop candidate restoration.")
  assert.strictEqual(result.errors[0], projectionError, "The use case must preserve the projector's original error.")
})

test("fails closed on Legacy Position Reducer BUY Journal activity while replay is deferred", async () => {
  const result = await restoreCandidate({
    operationalStateStore: makeStore([
      ...createPreflightRecords({ externalOpenOrder: false }),
      ...createLegacyPositionReducerOrderRecords({
        side: "BUY",
        purpose: "RECOVERY_BUY",
        quantity: "0.02",
        quoteQuantity: "2",
      }),
    ]),
    marketMetadata: new Map([[market.symbol, { market }]]),
  })

  assert.equal(result.ok, false, "Operational-state restoration regression: expected result.ok to equal false.")
  assert.match(
    result.errors?.map(({ message }) => message).join("; "),
    /Legacy Position Reducer Journal replay is deferred/, "Operational-state restoration regression: expected result.errors?.map(({ message }) => message).join(\"; \") to match /Legacy Position Reducer Journal replay is deferred/."
  )
})

test("fails closed on Legacy Position Reducer SELL Journal activity while replay is deferred", async () => {
  const result = await restoreCandidate({
    operationalStateStore: makeStore([
      ...createPreflightRecords({ externalOpenOrder: false }),
      ...createLegacyPositionReducerOrderRecords({
        side: "SELL",
        purpose: "RECOVERY_SELL",
        quantity: "0.01",
        quoteQuantity: "1",
      }),
    ]),
    marketMetadata: new Map([[market.symbol, { market }]]),
  })

  assert.equal(result.ok, false, "Operational-state restoration regression: expected result.ok to equal false.")
  assert.match(
    result.errors?.map(({ message }) => message).join("; "),
    /Legacy Position Reducer Journal replay is deferred/, "Operational-state restoration regression: expected result.errors?.map(({ message }) => message).join(\"; \") to match /Legacy Position Reducer Journal replay is deferred/."
  )
})


test("requires an initialized Operational State Store and projector port", async () => {
  const missingStore = await restoreCandidate({
    operationalStateStore: undefined,
  })
  const missingProjector = await restoreCandidate({
    operationalStateStore: makeStore(records()),
    projectOperationalState: undefined,
  })

  assert.equal(missingStore.ok, false, "Candidate restoration must reject a missing durable-fact read port.")
  assert.match(missingStore.errors[0].message, /initialized durable-fact read port/, "Operational-state restoration regression: expected missingStore.errors[0].message to match /initialized durable-fact read port/.")
  assert.equal(missingProjector.ok, false, "Candidate restoration must reject a missing Operational State projector.")
  assert.match(missingProjector.errors[0].message, /injected Operational State projector/, "Operational-state restoration regression: expected missingProjector.errors[0].message to match /injected Operational State projector/.")
})

test("preserves a failed Operational State Store read result", async () => {
  const readError = new Error("Injected durable-fact read failure")
  const result = await restoreCandidate({
    operationalStateStore: {
      readAll: async () => ({
        ok: false,
        errors: [readError],
      }),
    },
  })

  assert.equal(result.ok, false, "A failed durable-fact read must stop candidate restoration.")
  assert.strictEqual(result.errors[0], readError, "The original store read error must be preserved.")
})

test("converts a thrown Operational State Store read into a failure result", async () => {
  const readError = new Error("Injected thrown durable-fact read")
  const result = await restoreCandidate({
    operationalStateStore: {
      readAll: async () => {
        throw readError
      },
    },
  })

  assert.equal(result.ok, false, "A thrown store read must not escape or create a partial candidate.")
  assert.match(result.errors[0].message, /Injected thrown durable-fact read/, "Operational-state restoration regression: expected result.errors[0].message to match /Injected thrown durable-fact read/.")
})

test("converts a thrown Operational State projection into a failure result", async () => {
  const projectionError = new Error("Injected thrown Operational State projection")
  const result = await restoreCandidate({
    operationalStateStore: makeStore(records()),
    projectOperationalState: () => {
      throw projectionError
    },
  })

  assert.equal(result.ok, false, "A thrown projection must not produce a candidate or reopen trading readiness.")
  assert.match(result.errors[0].message, /Injected thrown Operational State projection/, "Operational-state restoration regression: expected result.errors[0].message to match /Injected thrown Operational State projection/.")
})
