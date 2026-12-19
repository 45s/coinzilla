import assert from "node:assert/strict"
import { it } from "node:test"
import {
  Asset,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { createEnrichedFill } from "./create-enriched-fill.js"

const baseAsset = new Asset({ id: "doge",
code: "DOGE" })
const quoteAsset = new Asset({ id: "usdt",
code: "USDT" })
const market = new Market({
  venue: "binance",
  symbol: "DOGEUSDT",
  baseAsset,
  quoteAsset,
})
const scope = Object.freeze({
  providerType: "binance",
  providerInstanceId: "binance-primary",
  accountId: "account-testnet",
})
const fill = new Fill({
  tradeId: "42",
  brokerOrderId: "7",
  market,
  side: "BUY",
  price: new Money({ amount: "0.1",
asset: quoteAsset }),
  quantity: new Quantity({ amount: "10",
asset: baseAsset }),
  quoteQuantity: new Money({ amount: "1",
asset: quoteAsset }),
  liquidityRole: "MAKER",
  executedAt: 1_800_000_000_000,
  commissions: [],
  commissionStatus: "COMPLETE",
})

it("enriches canonical broker fills with stable account scope and resolved client identity", () => {
  const enriched = createEnrichedFill({
    fill,
    providerIdentity: scope,
    environment: "testnet",
    clientOrderId: "harvester-order-7",
  })

  assert.equal(enriched.id, "binance:DOGEUSDT:42")
  assert.equal(enriched.providerType, scope.providerType)
  assert.equal(enriched.providerInstanceId, scope.providerInstanceId)
  assert.equal(enriched.accountId, scope.accountId)
  assert.equal(enriched.environment, "testnet")
  assert.equal(enriched.clientOrderId, "harvester-order-7")
  assert.equal(enriched.quantity.amount, "10")
  assert.equal(enriched.quoteQuantity.amount, "1")
  assert.equal(fill.providerInstanceId, undefined, "Enrichment must not mutate the broker-owned canonical fill.")
  const fallbackClientOrderId = createEnrichedFill({
    fill,
    providerIdentity: scope,
    environment: "live",
  })
  assert.equal(fallbackClientOrderId.clientOrderId, fill.clientOrderId)
  assert.throws(() => createEnrichedFill({
    fill,
    providerIdentity: null,
    environment: "testnet",
  }), /provider identity/)
})

it("rejects unsupported environments and non-canonical fills", () => {
  assert.throws(() => createEnrichedFill({
    fill: {},
    providerIdentity: scope,
    environment: "testnet",
  }), /canonical Fill/)
  assert.throws(() => createEnrichedFill({
    fill,
    providerIdentity: scope,
    environment: "production",
  }), /supported trading environment/)
})
