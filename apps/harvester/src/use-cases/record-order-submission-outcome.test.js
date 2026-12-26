import assert from "node:assert/strict"
import test from "node:test"
import { Asset, CanonicalOrder, Market, Money, Quantity } from "@coinzilla/entities"
import { createFileOperationalStateStore } from "../infrastructure/operational-state/create-file-store.js"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { StrategyId } from "../shared/domain/strategy-ids.js"
import { recordOrderSubmissionOutcome } from "./record-order-submission-outcome.js"
import { createHarvesterStrategySubmissionOwnershipValidator } from "../shared/bootstrap/create-harvester-strategy-submission-ownership-validator.js"
import { createHarvesterStrategyFactValidators } from "../shared/bootstrap/create-harvester-strategy-fact-validators.js"

const baseAsset = new Asset({ id: "binance:DOGE",
code: "DOGE" })
const quoteAsset = new Asset({ id: "binance:USDT",
code: "USDT" })
const market = new Market({ venue: "binance",
symbol: "DOGEUSDT",
baseAsset,
quoteAsset })
const makeOrder = ({ brokerOrderId, status = "PENDING", executedQuantity = "0", side = "BUY", clientOrderId = "h-0123456789abcdef012345-1" } = {}) => new CanonicalOrder({
  clientOrderId,
  providerInstanceId: "binanceTestnet",
  providerType: "binance",
  accountId: "binance-primary",
  brokerOrderId,
  market,
  side,
  type: "LIMIT_MAKER",
  limitPrice: new Money({ amount: "0.099",
asset: quoteAsset }),
  originalQuantity: new Quantity({ amount: "100",
asset: baseAsset }),
  executedQuantity: new Quantity({ amount: executedQuantity,
asset: baseAsset }),
  status,
  createdAt: brokerOrderId ? 1 : undefined,
  acknowledgedAt: brokerOrderId ? 1 : undefined,
  updatedAt: brokerOrderId ? 1 : undefined,
})

const validateStrategySubmissionOwnership = createHarvesterStrategySubmissionOwnershipValidator()
const recordOutcome = (options = {}) => recordOrderSubmissionOutcome({
  ...options,
  ownership: options.ownership ?? (options.purpose === null || options.purpose === undefined ? undefined : {
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:order-outcome-test",
    purpose: options.purpose,
  }),
  validateStrategySubmissionOwnership,
})

const createStore = async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-order-outcome-"))
  t.after(() => rm(directory, { recursive: true,
force: true }))
  const store = createFileOperationalStateStore({
    directory,
    runtimeSessionId: "order-outcome-test",
    now: () => new Date("2026-11-12T00:00:00.000Z"),
    validateStrategySubmissionOwnership,
    strategyFactValidators: createHarvesterStrategyFactValidators(),
  })
  await store.initialize()
  return store
}

test("records the broker acknowledgement and canonical execution state as a durable outcome", async (t) => {
  const operationalStateStore = await createStore(t)
  const order = makeOrder({ brokerOrderId: "broker-1",
status: "PARTIALLY_FILLED",
executedQuantity: "12.5" })
  const result = await recordOutcome({
    operationalStateStore,
    order,
    outcome: "ACKNOWLEDGED",
    purpose: "RECOVERY_BUY",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "rs-position-1",
      purpose: "RECOVERY_BUY",
      cycleId: "rs-cycle-1",
    },
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.equal(result.data.durable, true, "The acknowledged order must be durable before local acknowledgement is committed.")
  assert.equal(result.data.record.factId, `order-submission-outcome:${  order.clientOrderId  }:ACKNOWLEDGED`)
  assert.equal(result.data.record.factType, "ORDER_SUBMISSION_OUTCOME")
  assert.deepEqual(result.data.record.data, {
    clientOrderId: order.clientOrderId,
    providerInstanceId: "binanceTestnet",
    providerType: "binance",
    accountId: "binance-primary",
    marketId: market.id,
    venue: "binance",
    symbol: "DOGEUSDT",
    baseAssetId: "binance:DOGE",
    quoteAssetId: "binance:USDT",
    side: "BUY",
    type: "LIMIT_MAKER",
    price: "0.099",
    quantity: "100",
    executedQuantity: "12.5",
    purpose: "RECOVERY_BUY",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "rs-position-1",
    cycleId: "rs-cycle-1",
    outcome: "ACKNOWLEDGED",
    brokerOrderId: "broker-1",
    status: "PARTIALLY_FILLED",
  }, "The durable acknowledgement must preserve canonical broker identity and any execution already visible in the response.")
})

test("records unknown submission outcomes without inventing a broker order identity", async (t) => {
  const operationalStateStore = await createStore(t)
  const order = makeOrder()
  const result = await recordOutcome({
    operationalStateStore,
    order,
    outcome: "UNKNOWN",
    purpose: null,
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.equal(result.data.durable, true)
  assert.equal(result.data.record.data.brokerOrderId, null)
  assert.equal(result.data.record.data.status, "PENDING")
  assert.equal(result.data.record.data.outcome, "UNKNOWN")
})

test("rejects outcome classifications that contradict canonical broker acknowledgement state", async () => {
  let appendCalls = 0
  const operationalStateStore = { append: async () => { appendCalls += 1; return { ok: true,
data: { durable: true } } } }
  const pendingOrder = makeOrder()
  const acknowledgedOrder = makeOrder({ brokerOrderId: "broker-1",
status: "OPEN" })

  const falseAcknowledgement = await recordOutcome({
    operationalStateStore,
    order: pendingOrder,
    outcome: "ACKNOWLEDGED",
    purpose: null,
  })
  const falseUnknown = await recordOutcome({
    operationalStateStore,
    order: acknowledgedOrder,
    outcome: "UNKNOWN",
    purpose: null,
  })

  assert.equal(falseAcknowledgement.ok, false, "ACKNOWLEDGED requires a canonical broker order identity and non-PENDING status.")
  assert.equal(falseUnknown.ok, false, "Unknown/rejected outcomes must not discard a known broker acknowledgement.")
  assert.equal(appendCalls, 0, "Contradictory outcomes must be rejected before durable storage is touched.")
})

test("requires a durable store acknowledgement for every submission outcome", async () => {
  const result = await recordOutcome({
    operationalStateStore: { append: async () => ({ ok: true,
data: { durable: false } }) },
    order: makeOrder(),
    outcome: "REJECTED_OR_UNKNOWN",
    purpose: null,
  })

  assert.equal(result.ok, false, "A non-durable outcome append must not permit local progression.")
  assert.match(result.errors[0].message, /durable|commit/i)
})


test("rejects a legacy acknowledged order without provider provenance", async () => {
  let appendCalls = 0
  const legacyOrder = new CanonicalOrder({
    clientOrderId: "legacy-client-order",
    brokerOrderId: "legacy-broker-order",
    market,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "0.099",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "100",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "OPEN",
  })
  const result = await recordOutcome({
    operationalStateStore: {
      append: async () => {
        appendCalls += 1
        return {
          ok: true,
          data: { durable: true },
        }
      },
    },
    order: legacyOrder,
    outcome: "ACKNOWLEDGED",
    purpose: null,
  })
  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /providerInstanceId.*provenance/i)
  assert.equal(appendCalls, 0)
})


test("rejects Recovery Seller BUY outcomes without exact cycle ownership", async (t) => {
  const operationalStateStore = await createStore(t)
  const order = makeOrder({
    brokerOrderId: "broker-1",
    status: "OPEN",
  })
  const result = await recordOutcome({
    operationalStateStore,
    order,
    outcome: "ACKNOWLEDGED",
    purpose: "RECOVERY_BUY",
  })

  assert.equal(result.ok, false, "A Recovery Seller BUY outcome must preserve its strategy, position, and cycle ownership.")
})


test("persists a Conservative recovery SELL outcome with CG ownership and no RS cycle", async (t) => {
  const operationalStateStore = await createStore(t)
  const order = makeOrder({
    clientOrderId: "h-0123456789abcdef012345-cg-sell",
    brokerOrderId: "broker-cg-sell",
    status: "OPEN",
    side: "SELL",
  })
  const result = await recordOutcome({
    operationalStateStore,
    order,
    outcome: "ACKNOWLEDGED",
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "position:cg:dogeusdt",
      purpose: "RECOVERY_SELL",
    },
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.equal(result.data.durable, true)
  assert.equal(result.data.record.data.strategyId, StrategyId.COIN_GRABBER)
  assert.equal(result.data.record.data.positionId, "position:cg:dogeusdt")
  assert.equal(Object.hasOwn(result.data.record.data, "cycleId"), false)
})

test("persists a Recovery Seller recovery SELL outcome with its independent cycle identity", async (t) => {
  const operationalStateStore = await createStore(t)
  const order = makeOrder({
    clientOrderId: "h-0123456789abcdef012345-rs-sell",
    brokerOrderId: "broker-rs-sell",
    status: "OPEN",
    side: "SELL",
  })
  const result = await recordOutcome({
    operationalStateStore,
    order,
    outcome: "ACKNOWLEDGED",
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "rs-position-1",
      purpose: "RECOVERY_SELL",
      cycleId: "rs-cycle-1",
    },
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.equal(result.data.durable, true)
  assert.equal(result.data.record.data.strategyId, StrategyId.LEGACY_POSITION_REDUCER)
  assert.equal(result.data.record.data.positionId, "rs-position-1")
  assert.equal(result.data.record.data.cycleId, "rs-cycle-1")
})

test("rejects strategy-owned outcome when the public ownership validator is not injected", async (t) => {
  const operationalStateStore = await createStore(t)
  const acknowledgedOrder = makeOrder({
    brokerOrderId: "broker-order-outcome",
    status: "OPEN",
  })
  const result = await recordOrderSubmissionOutcome({
    operationalStateStore,
    order: acknowledgedOrder,
    outcome: "ACKNOWLEDGED",
    purpose: "RECOVERY_BUY",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "position:lpr:dogeusdt",
      purpose: "RECOVERY_BUY",
      cycleId: "cycle:lpr:1",
    },
  })

  assert.equal(result.ok, false, "A shared submission use-case must fail closed without an injected strategy ownership contract.")
  assert.match(result.errors[0].message, /injected public ownership validator/)
})
