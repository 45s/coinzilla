import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { Asset, Fill, Market, Money, Quantity } from "@coinzilla/entities"

const baseAsset = new Asset({ id: "asset:DOGE",
code: "DOGE" })
const quoteAsset = new Asset({ id: "asset:USDT",
code: "USDT" })
const market = new Market({
  venue: "binance",
  symbol: "DOGEUSDT",
  baseAsset,
  quoteAsset,
})

/**
 * Run the provider-independent Ledger execution repository contract against a
 * connected database adapter. The caller owns connection lifecycle.
 *
 * @param {{executionRepository: object, database?: object, environment: string, cleanup?: boolean}} input
 * @returns {Promise<{record: object, scope: object}>}
 */
export async function verifyLedgerExecutionRepositoryContract({
  executionRepository,
  database,
  environment,
  cleanup = true,
} = {}) {
  const accountId = `ledger-contract-${randomUUID()}`
  const tradeId = String(Number.parseInt(randomUUID().replaceAll("-", "").slice(0, 12), 16))
  const scope = {
    environment,
    providerIdentity: {
      providerType: "binance",
      providerInstanceId: "binance-primary",
      accountId,
    },
  }
  const fill = new Fill({
    tradeId,
    brokerOrderId: `order-${randomUUID()}`,
    providerInstanceId: scope.providerIdentity.providerInstanceId,
    providerType: scope.providerIdentity.providerType,
    accountId,
    market,
    side: "BUY",
    price: new Money({
      amount: "0.00000123",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "123.45",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "0.0001518435",
      asset: quoteAsset,
    }),
    executedAt: 1_700_000_000_000,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
  let record
  try {
    const inserted = await executionRepository.upsertExecution({
      fill,
      environment,
    })
    const { record: persistedRecord } = inserted
    record = persistedRecord
    assert.equal(inserted.inserted, true)
    assert.equal(record.price.amount, "0.00000123")
    assert.equal(record.quantity.amount, "123.45")
    assert.equal(record.quoteQuantity.amount, "0.0001518435")

    const duplicate = await executionRepository.upsertExecution({
      fill,
      environment,
    })
    assert.equal(duplicate.inserted, false)
    assert.equal(duplicate.record.id, record.id)

    const executions = await executionRepository.listExecutions({
      scope,
      direction: "asc",
    })
    assert.equal(executions.filter((item) => item.id === record.id).length, 1)
    return Object.freeze({ record,
scope: Object.freeze(scope) })
  } finally {
    if (cleanup && record && database) {
      assert.equal(await database.delete({
        collection: "ledger_executions",
        id: record.id,
      }), true)
    }
  }
}
