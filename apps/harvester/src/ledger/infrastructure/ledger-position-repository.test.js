import assert from "node:assert/strict"
import { it } from "node:test"
import { createLedgerPositionRepository } from "./ledger-position-repository.js"

const scope = {
  environment: "testnet",
  providerIdentity: {
    providerType: "binance",
    providerInstanceId: "binance-primary",
    accountId: "account-one",
  },
}

const market = {
  id: "binance:DOGEUSDT",
  venue: "binance",
  symbol: "DOGEUSDT",
  baseAsset: { id: "asset:DOGE",
code: "DOGE" },
  quoteAsset: { id: "asset:USDT",
code: "USDT" },
}

function createFill({ tradeId, brokerOrderId, quantity, quoteQuantity, executedAt }) {
  return {
    id: `binance:DOGEUSDT:${tradeId}`,
    tradeId: String(tradeId),
    brokerOrderId: String(brokerOrderId),
    environment: scope.environment,
    providerType: scope.providerIdentity.providerType,
    providerInstanceId: scope.providerIdentity.providerInstanceId,
    accountId: scope.providerIdentity.accountId,
    market,
    side: "BUY",
    executedAt,
    quantity: {
      amount: quantity,
      asset: market.baseAsset,
    },
    quoteQuantity: {
      amount: quoteQuantity,
      asset: market.quoteAsset,
    },
    commissionStatus: "COMPLETE",
    commissions: [],
  }
}

function createDatabase() {
  const collections = new Map()
  function recordsFor(collection) {
    if (!collections.has(collection)) {collections.set(collection, new Map())}
    return collections.get(collection)
  }
  return {
    collections,
    async create({ collection, record }) {
      const records = recordsFor(collection)
      if (records.has(record.id)) {
        const error = new Error("record conflict")
        error.code = "DB_RECORD_CONFLICT"
        throw error
      }
      records.set(record.id, structuredClone(record))
      return structuredClone(record)
    },
    async readOne({ collection, id }) {
      return structuredClone(recordsFor(collection).get(id) ?? null)
    },
    async readMany({ collection, query }) {
      let records = [...recordsFor(collection).values()]
      if (query?.filter) {
        records = records.filter((record) => Object.entries(query.filter)
          .every(([key, value]) => record[key] === value))
      }
      return records.map((record) => structuredClone(record))
    },
    async update({ collection, id, changes }) {
      const records = recordsFor(collection)
      const current = records.get(id)
      if (!current) {return null}
      const updated = { ...current,
...structuredClone(changes),
id }
      records.set(id, updated)
      return structuredClone(updated)
    },
    async delete({ collection, id }) {
      return recordsFor(collection).delete(id)
    },
  }
}

it("stores one aggregated market position and idempotently applies symbol-wide multi-order fill pages", async () => {
  const database = createDatabase()
  const repository = createLedgerPositionRepository({ database })
  const page = {
    scope,
    market,
    lastTradeId: "101",
    lastExecutedAt: 102,
    updatedAt: "2026-12-19T03:00:00.000Z",
    fills: [
      createFill({ tradeId: 100,
brokerOrderId: 10,
quantity: "1",
quoteQuantity: "10",
executedAt: 101 }),
      createFill({ tradeId: 101,
brokerOrderId: 11,
quantity: "1",
quoteQuantity: "12",
executedAt: 102 }),
    ],
  }

  const first = await repository.applyFillPage(page)
  const replay = await repository.applyFillPage(page)
  const positions = await repository.listPositions({ scope })

  assert.equal(first.applied, true)
  assert.equal(replay.applied, false)
  assert.equal(positions.length, 1)
  assert.equal(positions[0].summary.totalBoughtQuantity, "2")
  assert.equal(positions[0].summary.totalBoughtValue, "22")
  assert.equal(positions[0].lastOrderId, "11")
  assert.equal(positions[0].lastTradeId, "101")
  assert.equal(database.collections.get("ledger_positions").size, 1)
  assert.equal(database.collections.get("ledger_executions"), undefined)
})

it("resets interrupted rebuild staging and never claims complete coverage without broker proof", async () => {
  const database = createDatabase()
  const repository = createLedgerPositionRepository({ database })
  const updatedAt = "2026-12-19T03:00:00.000Z"
  await repository.applyFillPage({
    scope,
    market,
    lastTradeId: "90",
    lastExecutedAt: 90,
    updatedAt,
    fills: [createFill({
      tradeId: 90,
      brokerOrderId: 9,
      quantity: "1",
      quoteQuantity: "10",
      executedAt: 90,
    })],
  })
  await repository.beginRebuild({ scope,
symbol: "DOGEUSDT",
updatedAt })
  await repository.applyFillPage({
    scope,
    market,
    lastTradeId: "100",
    lastExecutedAt: 101,
    updatedAt,
    fills: [createFill({
      tradeId: 100,
      brokerOrderId: 10,
      quantity: "1",
      quoteQuantity: "10",
      executedAt: 101,
    })],
  })
  await repository.beginRebuild({ scope,
symbol: "DOGEUSDT",
updatedAt: "2026-12-19T03:01:00.000Z" })
  const rebuilds = await database.readMany({ collection: "ledger_position_rebuilds" })
  assert.equal(rebuilds.length, 1)
  assert.equal(rebuilds[0].summary.totalBoughtQuantity, "1",
    "Restarting an interrupted rebuild must seed from the last known active projection.")
  assert.equal(rebuilds[0].lastTradeId, "90",
    "An interrupted staging checkpoint must never replace the active broker checkpoint.")

  await repository.completeRebuild({
    scope,
    symbol: "DOGEUSDT",
    updatedAt: "2026-12-19T03:02:00.000Z",
    coverage: {
      complete: true,
      retentionVerified: false,
      reason: "Broker retention boundary is unknown.",
    },
  })
  const positions = await repository.listPositions({ scope })
  assert.equal(positions.length, 1, "An empty rebuild must preserve the last known summary.")
  assert.equal(positions[0].summary.totalBoughtQuantity, "1")
  assert.equal(positions[0].coverage.complete, false, "An unknown broker retention boundary must downgrade coverage.")
})

it("promotes a completed full rebuild into one active compact position", async () => {
  const database = createDatabase()
  const repository = createLedgerPositionRepository({ database })
  const updatedAt = "2026-12-19T03:00:00.000Z"
  await repository.beginRebuild({ scope,
symbol: "DOGEUSDT",
updatedAt })
  await repository.applyFillPage({
    scope,
    market,
    lastTradeId: "101",
    lastExecutedAt: 102,
    updatedAt,
    fills: [
      createFill({ tradeId: 100,
brokerOrderId: 10,
quantity: "1",
quoteQuantity: "10",
executedAt: 101 }),
      createFill({ tradeId: 101,
brokerOrderId: 11,
quantity: "1",
quoteQuantity: "12",
executedAt: 102 }),
    ],
  })
  await repository.completeRebuild({
    scope,
    symbol: "DOGEUSDT",
    updatedAt: "2026-12-19T03:01:00.000Z",
    coverage: {
      complete: true,
      retentionVerified: false,
      reason: "The broker does not expose a verifiable retention horizon.",
    },
  })
  const positions = await repository.listPositions({ scope })
  assert.equal(positions.length, 1)
  assert.equal(positions[0].summary.totalBoughtQuantity, "2")
  assert.equal(positions[0].summary.totalBoughtValue, "22")
  assert.equal(positions[0].coverage.complete, false)
  assert.equal(database.collections.get("ledger_position_rebuilds").size, 0)
})


it("rejects a preserved position from a different account scope", async () => {
  const database = createDatabase()
  const repository = createLedgerPositionRepository({ database })
  const preservedPosition = {
    ...scope,
    symbol: market.symbol,
    market,
    marketId: market.id,
    summary: {
      totalBoughtQuantity: "1",
      totalBoughtValue: "10",
      remainingQuantity: "1",
      remainingCostBasis: "10",
    },
    lastOrderId: "10",
    lastTradeId: "100",
    lastExecutedAt: 100,
    coverage: {
      status: "available_history_only",
      complete: false,
      retentionVerified: false,
      reason: "Broker history retention boundary is not verifiable.",
    },
    projectionVersion: 1,
    updatedAt: "2026-12-19T03:00:00.000Z",
  }
  await assert.rejects(
    repository.beginRebuild({
      scope,
      symbol: market.symbol,
      updatedAt: "2026-12-19T03:01:00.000Z",
      preservedPosition: {
        ...preservedPosition,
        accountId: "different-account",
      },
    }),
    /does not match its account and market scope/,
    "A position from another account must never seed a rebuild for the current account.",
  )
  assert.equal(database.collections.get("ledger_position_rebuilds"), undefined,
    "A rejected cross-account seed must not create rebuild staging.")
})

it("seeds rebuild staging from the active summary and appends only newer broker fills", async () => {
  const database = createDatabase()
  const repository = createLedgerPositionRepository({ database })
  const updatedAt = "2026-12-19T03:00:00.000Z"
  await repository.applyFillPage({
    scope,
    market,
    lastTradeId: "200",
    lastExecutedAt: 200,
    updatedAt,
    fills: [createFill({ tradeId: 200,
brokerOrderId: 20,
quantity: "5",
quoteQuantity: "50",
executedAt: 200 })],
  })
  await repository.beginRebuild({ scope,
symbol: "DOGEUSDT",
updatedAt: "2026-12-19T03:01:00.000Z" })
  await repository.applyFillPage({
    scope,
    market,
    lastTradeId: "201",
    lastExecutedAt: 201,
    updatedAt: "2026-12-19T03:01:00.000Z",
    fills: [
      createFill({ tradeId: 10,
brokerOrderId: 1,
quantity: "1",
quoteQuantity: "8",
executedAt: 10 }),
      createFill({ tradeId: 201,
brokerOrderId: 21,
quantity: "1",
quoteQuantity: "12",
executedAt: 201 }),
    ],
  })
  const completed = await repository.completeRebuild({
    scope,
    symbol: "DOGEUSDT",
    updatedAt: "2026-12-19T03:02:00.000Z",
    coverage: {
      complete: false,
      retentionVerified: false,
      reason: "The broker does not expose a verifiable history-retention boundary.",
    },
  })
  const positions = await repository.listPositions({ scope })
  assert.equal(completed.promoted, true)
  assert.equal(positions.length, 1)
  assert.equal(positions[0].summary.totalBoughtQuantity, "6")
  assert.equal(positions[0].summary.totalBoughtValue, "62")
  assert.equal(positions[0].lastTradeId, "201")
  assert.equal(positions[0].coverage.complete, false)
  assert.equal(database.collections.get("ledger_position_rebuilds").size, 0)
})

it("rejects malformed fill pages and account scopes before changing the position", async () => {
  const repository = createLedgerPositionRepository({
    database: createDatabase(),
  })
  const updatedAt = "2026-12-19T03:00:00.000Z"
  const fill = createFill({
    tradeId: 101,
    brokerOrderId: 10,
    quantity: "1",
    quoteQuantity: "10",
    executedAt: 101,
  })
  const page = {
    scope,
    market,
    lastTradeId: "101",
    lastExecutedAt: 101,
    updatedAt,
    fills: [fill],
  }

  await assert.rejects(
    repository.applyFillPage({
      ...page,
      fills: [],
    }),
    /must contain canonical fills/,
  )
  await assert.rejects(
    repository.applyFillPage({
      ...page,
      lastTradeId: "102",
    }),
    /cursor must match its last canonical fill/,
  )
  await assert.rejects(
    repository.applyFillPage({
      ...page,
      scope: {
        ...scope,
        environment: "production",
      },
    }),
    /environment must be testnet or live/,
  )
  await assert.rejects(
    repository.applyFillPage({
      ...page,
      fills: [{
        ...fill,
        accountId: "another-account",
      }],
    }),
    /mismatched market, account or execution timestamp/,
  )
})

it("returns explicit no-rebuild states and promotes only retention-verified coverage", async () => {
  const database = createDatabase()
  const repository = createLedgerPositionRepository({ database })
  const updatedAt = "2026-12-19T03:00:00.000Z"

  const absent = await repository.completeRebuild({
    scope,
    symbol: "DOGEUSDT",
    updatedAt,
  })
  assert.equal(absent.promoted, false)
  assert.equal(absent.reason, "no_rebuild")

  await repository.beginRebuild({
    scope,
    symbol: "DOGEUSDT",
    updatedAt,
  })
  const empty = await repository.completeRebuild({
    scope,
    symbol: "DOGEUSDT",
    updatedAt,
  })
  assert.equal(empty.promoted, false)
  assert.equal(empty.reason, "no_reconciled_fills")

  await repository.beginRebuild({
    scope,
    symbol: "DOGEUSDT",
    updatedAt,
  })
  await repository.applyFillPage({
    scope,
    market,
    lastTradeId: "102",
    lastExecutedAt: 102,
    updatedAt,
    fills: [createFill({
      tradeId: 102,
      brokerOrderId: 10,
      quantity: "1",
      quoteQuantity: "10",
      executedAt: 102,
    })],
  })
  await repository.completeRebuild({
    scope,
    symbol: "DOGEUSDT",
    updatedAt,
    coverage: {
      complete: true,
      retentionVerified: true,
      reason: "Broker retention boundary was verified.",
    },
  })

  const [position] = await repository.listPositions({ scope })
  assert.equal(position.coverage.complete, true)
  assert.equal(position.coverage.retentionVerified, true)
})
