import assert from "node:assert/strict"
import test from "node:test"
import { Asset, CanonicalOrder, Market, Money, Quantity } from "@coinzilla/entities"
import { createFileOperationalStateStore } from "../infrastructure/operational-state/create-file-store.js"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { StrategyId } from "../shared/domain/strategy-ids.js"
import { recordOrderSubmissionIntent } from "./record-order-submission-intent.js"
import { createHarvesterStrategySubmissionOwnershipValidator } from "../shared/bootstrap/create-harvester-strategy-submission-ownership-validator.js"
import { createHarvesterStrategyFactValidators } from "../shared/bootstrap/create-harvester-strategy-fact-validators.js"

const validateStrategySubmissionOwnership = createHarvesterStrategySubmissionOwnershipValidator()

function recordIntent(options = {}) {
  return recordOrderSubmissionIntent({
    ...options,
    ownership: options.ownership ?? (options.purpose === null || options.purpose === undefined ? undefined : {
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "position:order-intent-test",
      purpose: options.purpose,
    }),
    validateStrategySubmissionOwnership,
  })
}

const baseAsset = new Asset({ id: "binance:DOGE",
code: "DOGE" })
const quoteAsset = new Asset({ id: "binance:USDT",
code: "USDT" })
const market = new Market({ venue: "binance",
symbol: "DOGEUSDT",
baseAsset,
quoteAsset })
const order = new CanonicalOrder({
  clientOrderId: "h-0123456789abcdef012345-1",
  providerInstanceId: "binanceTestnet",
  providerType: "binance",
  accountId: "binance-primary",
  market,
  side: "BUY",
  type: "LIMIT_MAKER",
  limitPrice: new Money({ amount: "0.099000",
asset: quoteAsset }),
  originalQuantity: new Quantity({ amount: "100.000",
asset: baseAsset }),
  executedQuantity: new Quantity({ amount: "0",
asset: baseAsset }),
  status: "PENDING",
})

const createStore = async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-order-intent-"))
  t.after(() => rm(directory, { recursive: true,
force: true }))
  const store = createFileOperationalStateStore({
    directory,
    runtimeSessionId: "order-intent-test",
    now: () => new Date("2026-11-12T00:00:00.000Z"),
    validateStrategySubmissionOwnership,
    strategyFactValidators: createHarvesterStrategyFactValidators(),
  })
  await store.initialize()
  return store
}

test("records the canonical immutable order intent and requires a durable append acknowledgement", async (t) => {
  const operationalStateStore = await createStore(t)
  const result = await recordIntent({
    operationalStateStore,
    order,
    purpose: "RECOVERY_BUY",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "lpr-position-1",
      purpose: "RECOVERY_BUY",
      cycleId: "lpr-cycle-1",
    },
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.equal(result.data.durable, true, "Order submission must proceed only after the durable store confirms its committed fact.")
  assert.equal(result.data.record.factId, `order-submission-intent:${  order.clientOrderId}`)
  assert.equal(result.data.record.factType, "ORDER_SUBMISSION_INTENT")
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
    purpose: "RECOVERY_BUY",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "lpr-position-1",
    cycleId: "lpr-cycle-1",
  }, "The fact must preserve canonical market/order identities, exact decimal strings, and strategy purpose.")
})

test("persists Aggressive originating inventory-lot ownership in the durable intent", async (t) => {
  const operationalStateStore = await createStore(t)
  const aggressiveSellOrder = new CanonicalOrder({
    clientOrderId: "h-0123456789abcdef012345-2",
    providerInstanceId: "binanceTestnet",
    providerType: "binance",
    accountId: "binance-primary",
    market,
    side: "SELL",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "0.101",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "10",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "PENDING",
  })
  const result = await recordOrderSubmissionIntent({
    operationalStateStore,
    order: aggressiveSellOrder,
    purpose: "GRID_SELL",
    ownership: {
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      positionId: "aggressive-position-1",
      purpose: "GRID_SELL",
      inventoryLotId: "aggressive-lot-1",
    },
    validateStrategySubmissionOwnership,
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.equal(result.data.record.data.strategyId, StrategyId.COIN_GRABBER_AGGRESSIVE)
  assert.equal(result.data.record.data.positionId, "aggressive-position-1")
  assert.equal(result.data.record.data.inventoryLotId, "aggressive-lot-1")
})

test("fails closed for strategy-owned intents when the composed ownership validator is absent", async (t) => {
  const operationalStateStore = await createStore(t)
  const result = await recordOrderSubmissionIntent({
    operationalStateStore,
    order,
    purpose: "RECOVERY_BUY",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "lpr-position-no-validator",
      purpose: "RECOVERY_BUY",
      cycleId: "lpr-cycle-no-validator",
    },
  })

  assert.equal(result.ok, false)
  const records = await operationalStateStore.readAll()
  assert.equal(records.data.records.some((record) => record.factType === "ORDER_SUBMISSION_INTENT"), false)
})

test("rejects a successful-shaped append that does not confirm durable commitment", async () => {
  const result = await recordIntent({
    operationalStateStore: { append: async () => ({ ok: true,
data: { durable: false } }) },
    order,
    purpose: null,
  })

  assert.equal(result.ok, false, "A non-durable append response must never authorize broker submission.")
  assert.equal(result.errors[0].code, "DURABLE_SUBMISSION_INTENT_PERSISTENCE_FAILED")
  assert.equal(result.errors[0].failureClass, "PERSISTENCE")
  assert.match(result.errors[0].message, /durable|commit/i)
})

test("rejects non-canonical orders and unsupported strategy purposes before appending", async () => {
  let appendCalls = 0
  const operationalStateStore = { append: async () => { appendCalls += 1; return { ok: true,
data: { durable: true } } } }

  const invalidOrder = await recordIntent({
    operationalStateStore,
    order: { ...order },
    purpose: null,
  })
  const invalidPurpose = await recordIntent({
    operationalStateStore,
    order,
    purpose: "UNRECOGNIZED_PURPOSE",
  })

  assert.equal(invalidOrder.ok, false, "Only a canonical pending order may become a durable submission intent.")
  assert.equal(invalidPurpose.ok, false, "Only a declared strategy purpose or null may be persisted.")
  assert.equal(invalidOrder.errors[0].code, "SUBMISSION_INTENT_VALIDATION_FAILED")
  assert.equal(invalidOrder.errors[0].failureClass, "VALIDATION")
  assert.equal(invalidPurpose.errors[0].code, "SUBMISSION_INTENT_VALIDATION_FAILED")
  assert.equal(invalidPurpose.errors[0].failureClass, "VALIDATION")
  assert.equal(appendCalls, 0, "Invalid order intent data must be rejected before durable storage is touched.")
})

test("durable store rejects malformed order submission fact payloads", async (t) => {
  const store = await createStore(t)
  const malformedFacts = [
    {
      factId: "bad-order:1",
      factType: "ORDER_SUBMISSION_INTENT",
      data: {},
    },
    {
      factId: "bad-order:2",
      factType: "ORDER_SUBMISSION_INTENT",
      data: {
        clientOrderId: "client-2",
        marketId: "market-1",
        venue: "binance",
        symbol: "DOGEUSDT",
        baseAssetId: "binance:DOGE",
        quoteAssetId: "binance:USDT",
        side: "BUY",
        type: "LIMIT_MAKER",
        price: 0.099,
        quantity: "100",
        purpose: null,
      },
    },
    {
      factId: "bad-order:3",
      factType: "ORDER_SUBMISSION_INTENT",
      data: {
        clientOrderId: "client-3",
        marketId: "market-1",
        venue: "binance",
        symbol: "DOGEUSDT",
        baseAssetId: "binance:DOGE",
        quoteAssetId: "binance:USDT",
        side: "BUY",
        type: "LIMIT_MAKER",
        price: "0.099",
        quantity: "100",
        purpose: null,
        apiKey: "must-not-persist",
      },
    },
  ]

  for (const fact of malformedFacts) {
    const result = await store.append(fact)
    assert.equal(result.ok, false, "Malformed or secret-bearing order facts must be rejected by the durable store.")
  }
})


const makeLegacyOrder = () => new CanonicalOrder({
  clientOrderId: "legacy-client-order",
  market,
  side: "BUY",
  type: "LIMIT_MAKER",
  limitPrice: order.limitPrice,
  originalQuantity: order.originalQuantity,
  executedQuantity: order.executedQuantity,
  status: "PENDING",
})

test("fails closed for legacy pending orders without recorded provider provenance", async () => {
  let appendCalls = 0
  const legacyOrder = makeLegacyOrder()
  const result = await recordIntent({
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
    purpose: null,
  })
  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /providerInstanceId.*provenance/i)
  assert.equal(appendCalls, 0, "Missing historical identity must not be inferred or durably re-recorded.")
})


test("rejects partial provider identity in durable order facts", async (t) => {
  const store = await createStore(t)
  const result = await store.append({
    factId: "order-submission-intent:partial-provider",
    factType: "ORDER_SUBMISSION_INTENT",
    data: {
      clientOrderId: "partial-provider",
      providerInstanceId: "binanceTestnet",
    },
  })
  assert.equal(result.ok, false)
})


test("rejects LPR BUY intents without exact cycle ownership", async (t) => {
  const operationalStateStore = await createStore(t)
  const result = await recordIntent({
    operationalStateStore,
    order,
    purpose: "RECOVERY_BUY",
  })

  assert.equal(result.ok, false, "An LPR BUY must persist its canonical strategy, Position, and cycle ownership.")
})


test("persists Conservative recovery SELL ownership through the strict operational-state fact schema", async (t) => {
  const operationalStateStore = await createStore(t)
  const conservativeSellOrder = new CanonicalOrder({
    clientOrderId: "h-0123456789abcdef012345-cg-sell",
    providerInstanceId: "binanceTestnet",
    providerType: "binance",
    accountId: "binance-primary",
    market,
    side: "SELL",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "0.101",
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
    status: "PENDING",
  })
  const ownership = {
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:cg:dogeusdt",
    purpose: "RECOVERY_SELL",
  }

  const sellResult = await recordIntent({
    operationalStateStore,
    order: conservativeSellOrder,
    purpose: "RECOVERY_SELL",
    ownership,
  })

  assert.equal(sellResult.ok, true, "The strict durable-fact schema must accept a correctly attributed CG recovery SELL.")
  assert.equal(sellResult.data.durable, true, "The CG recovery SELL must have a confirmed durable intent before broker placement.")
  assert.equal(sellResult.data.record.data.strategyId, StrategyId.COIN_GRABBER)
  assert.equal(sellResult.data.record.data.positionId, ownership.positionId)
  assert.equal(Object.hasOwn(sellResult.data.record.data, "cycleId"), false, "A CG recovery SELL must not acquire an RS cycle identity.")
})


test("persists a Conservative BUY with CG Position ownership and its explicit durable purpose", async (t) => {
  const operationalStateStore = await createStore(t)
  const ownership = {
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:cg:dogeusdt",
    purpose: "CONSERVATIVE_BUY",
  }

  const result = await recordIntent({
    operationalStateStore,
    order,
    purpose: "CONSERVATIVE_BUY",
    ownership,
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.equal(result.data.durable, true)
  assert.equal(result.data.record.data.purpose, "CONSERVATIVE_BUY")
  assert.equal(result.data.record.data.strategyId, StrategyId.COIN_GRABBER)
  assert.equal(result.data.record.data.positionId, ownership.positionId)
  assert.equal(Object.hasOwn(result.data.record.data, "cycleId"), false)
})


test("persists an LPR-owned recovery SELL intent with its Position and cycle identity and cycle ownership", async (t) => {
  const operationalStateStore = await createStore(t)
  const recoverySellOrder = new CanonicalOrder({
    clientOrderId: "h-0123456789abcdef012345-rs-sell-intent",
    providerInstanceId: "binanceTestnet",
    providerType: "binance",
    accountId: "binance-primary",
    market,
    side: "SELL",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "0.101",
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
    status: "PENDING",
  })
  const ownership = {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "lpr-position-1",
    purpose: "RECOVERY_SELL",
    cycleId: "lpr-cycle-1",
  }

  const result = await recordIntent({
    operationalStateStore,
    order: recoverySellOrder,
    purpose: "RECOVERY_SELL",
    ownership,
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.equal(result.data.durable, true)
  assert.equal(result.data.record.data.strategyId, StrategyId.LEGACY_POSITION_REDUCER)
  assert.equal(result.data.record.data.positionId, ownership.positionId)
  assert.equal(result.data.record.data.cycleId, ownership.cycleId)
})


test("classifies a thrown append error as a durable persistence failure", async () => {
  const result = await recordIntent({
    operationalStateStore: {
      append: async () => {
        throw new Error("journal write failed")
      },
    },
    order,
    purpose: null,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "DURABLE_SUBMISSION_INTENT_PERSISTENCE_FAILED")
  assert.equal(result.errors[0].failureClass, "PERSISTENCE")
  assert.match(result.errors[0].message, /journal write failed/)
})


test("classifies a TypeError returned by the durable store as persistence failure, never validation", async () => {
  const storageError = new TypeError("storage adapter contract failed")
  const result = await recordIntent({
    operationalStateStore: {
      append: async () => ({
        ok: false,
        errors: [storageError],
      }),
    },
    order,
    purpose: null,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "DURABLE_SUBMISSION_INTENT_PERSISTENCE_FAILED")
  assert.equal(result.errors[0].failureClass, "PERSISTENCE")
  assert.equal(result.errors[0].name, "OrderSubmissionIntentFailureError")
  assert.equal(result.errors[0].retrySafe, false)
  assert.equal(result.errors[0].cause, storageError,
    "The persistence failure must preserve the original adapter error as its cause.")
  assert.equal(result.errors[0].context.failureClass, "PERSISTENCE")
  assert.equal(result.errors[0].outcomeUnknown, false)
})
