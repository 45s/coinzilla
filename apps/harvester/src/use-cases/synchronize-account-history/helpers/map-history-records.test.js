import assert from "node:assert/strict"
import test from "node:test"
import { Asset, CanonicalOrder, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import {
  createEnrichedFill,
  createOrderIdentityKey,
  mapCanonicalFill,
  mapCanonicalOrder,
  createSourceEvent,
  validateCanonicalOrderProviderIdentity,
} from "./map-history-records.js"

const providerIdentity = Object.freeze({
  providerInstanceId: "binance-primary",
  providerType: "binance",
  accountId: "binance-account",
})

test("creates stable exchange order identity keys from market and broker order IDs", () => {
  assert.equal(
    createOrderIdentityKey({
      order: {
        market: { id: "binance:BTCUSDT" },
        brokerOrderId: "123",
      },
    }),
    "binance:BTCUSDT:123",
    "Order identity must include both the canonical market and exchange order ID.",
  )
})

test("creates immutable exchange-history provenance events", () => {
  const event = createSourceEvent({
    id: "exchange-order:123",
    name: "exchange.history_order_observed",
    observedAt: "2026-11-20T00:00:00.000Z",
  })
  assert.deepEqual(
    event,
    {
      id: "exchange-order:123",
      name: "exchange.history_order_observed",
      source: "binance.exchange-history",
      timestamp: "2026-11-20T00:00:00.000Z",
    },
    "Exchange history provenance must retain its stable source, identity, name, and observation time.",
  )
})

test("rejects an order whose supplied provider identity belongs to another account", () => {
  assert.throws(
    () => validateCanonicalOrderProviderIdentity({
      order: {
        providerInstanceId: "binance-secondary",
        providerType: "binance",
        accountId: "binance-account",
        brokerOrderId: "123",
      },
      providerIdentity,
      symbol: "BTCUSDT",
    }),
    /provider identity conflicts/,
    "History from another provider instance must never be persisted under this account's identity.",
  )
})


const baseAsset = new Asset({
  id: "btc",
  code: "BTC",
})
const quoteAsset = new Asset({
  id: "usdt",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "BTCUSDT",
  baseAsset,
  quoteAsset,
})

function createCanonicalOrder(overrides = {}) {
  return new CanonicalOrder({
    ...providerIdentity,
    clientOrderId: "client-123",
    brokerOrderId: "123",
    market,
    side: "BUY",
    type: "LIMIT",
    limitPrice: new Money({
      amount: "100",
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
    createdAt: 100,
    updatedAt: 200,
    ...overrides,
  })
}

function createCanonicalFill(overrides = {}) {
  return new Fill({
    ...providerIdentity,
    tradeId: "456",
    brokerOrderId: "123",
    clientOrderId: "client-123",
    market,
    side: "BUY",
    price: new Money({
      amount: "100",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "0.5",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "50",
      asset: quoteAsset,
    }),
    liquidityRole: "MAKER",
    executedAt: 200,
    commissions: [],
    commissionStatus: "COMPLETE",
    ...overrides,
  })
}

test("maps canonical orders into account-scoped history records", () => {
  const record = mapCanonicalOrder({
    order: createCanonicalOrder(),
    providerIdentity,
    environment: "testnet",
    observedAt: "2026-11-20T00:00:00.000Z",
  })

  assert.equal(record.providerInstanceId, providerIdentity.providerInstanceId)
  assert.equal(record.providerType, providerIdentity.providerType)
  assert.equal(record.accountId, providerIdentity.accountId)
  assert.equal(record.environment, "testnet")
  assert.equal(record.brokerOrderId, "123")
  assert.equal(record.clientOrderId, "client-123")
  assert.equal(record.price, "100")
  assert.equal(record.originalQuantity, "1")
  assert.equal(record.executedQuantity, "0.5")
  assert.equal(record.remainingQuantity, "0.5")
  assert.equal(record.lastSourceEventSource, "binance.exchange-history")
  assert.equal(record.lastSourceEventTimestamp, "2026-11-20T00:00:00.000Z")
})

test("enriches a canonical fill with its stored order identity and account scope", () => {
  const enriched = createEnrichedFill({
    fill: createCanonicalFill({ clientOrderId: undefined }),
    clientOrderId: "client-123",
    providerIdentity,
  })

  assert.equal(enriched.clientOrderId, "client-123")
  assert.equal(enriched.providerInstanceId, providerIdentity.providerInstanceId)
  assert.equal(enriched.market.symbol, "BTCUSDT")
})

test("rejects a fill whose supplied account identity conflicts with the synchronization scope", () => {
  assert.throws(() => createEnrichedFill({
    fill: createCanonicalFill({ accountId: "other-account" }),
    clientOrderId: "client-123",
    providerIdentity,
  }), /provider identity conflicts/)
})

test("rejects a fill whose client order identity conflicts with its stored order", () => {
  assert.throws(() => createEnrichedFill({
    fill: {
      providerInstanceId: providerIdentity.providerInstanceId,
      providerType: providerIdentity.providerType,
      accountId: providerIdentity.accountId,
      market,
      tradeId: "456",
      clientOrderId: "client-123",
    },
    clientOrderId: "different-client",
    providerIdentity,
  }), (error) => error.context.field === "clientOrderId")
})

test("maps fill commissions with and without quote valuation", () => {
  const fill = createCanonicalFill()
  const record = mapCanonicalFill({
    fill: {
      id: "fill-456",
      tradeId: fill.tradeId,
      brokerOrderId: fill.brokerOrderId,
      clientOrderId: fill.clientOrderId,
      providerInstanceId: fill.providerInstanceId,
      providerType: fill.providerType,
      accountId: fill.accountId,
      market: fill.market,
      side: fill.side,
      price: fill.price,
      quantity: fill.quantity,
      quoteQuantity: fill.quoteQuantity,
      liquidityRole: fill.liquidityRole,
      commissionStatus: fill.commissionStatus,
      executedAt: fill.executedAt,
      commissions: [{
        amount: new Money({
          amount: "0.01",
          asset: baseAsset,
        }),
        quoteValue: new Money({
          amount: "1",
          asset: quoteAsset,
        }),
      }, {
        amount: new Money({
          amount: "0.02",
          asset: quoteAsset,
        }),
      }],
    },
  })

  assert.equal(record.fillId, "fill-456")
  assert.equal(record.commissions[0].amount, "0.01")
  assert.deepEqual(record.commissions[0].quoteValue, {
    amount: "1",
    assetId: "usdt",
    asset: "USDT",
  })
  assert.equal(record.commissions[1].quoteValue, null)
})
