import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import {
  createDatabase,
  createSqliteDatabase,
  createSqliteProvider,
  restoreSqliteDatabase,
} from "@coinzilla/db"
import { EventBus } from "@coinzilla/event-bus"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { createOrderHistoryRecord } from "../../domain/order-history/order-history-record.js"
import {
  mapOrderHistoryRecordToRow,
  ORDER_COLUMNS,
} from "./order-row-mapping.js"
import { closeHarvesterPersistence } from "./close-harvester-persistence.js"
import { createFillHistoryObserver } from "./create-fill-history-observer.js"
import { configureHarvesterLogging } from "../../infrastructure/logging/configure-harvester-logging.js"
import { prepareOrderHistoryPersistence } from "./prepare-order-history-persistence.js"
import { resolveHarvesterDatabaseFilename } from "./resolve-harvester-database-filename.js"
import { HARVESTER_RELATIONAL_MIGRATIONS } from "./relational-migrations.js"
import { ORDER_HISTORY_MARKET, createOrderHistoryEventData } from "../../../test-support/order-history-fixtures.js"

function createPersistenceTestLogger() {
  const transports = new Map()
  return {
    transports,
    addTransport(transport) {
      transports.set(transport.name, transport)
    },
    async removeTransport(name) {
      const transport = transports.get(name)
      if (!transport) {
        return false
      }
      transports.delete(name)
      await transport.close?.()
      return true
    },
    setLevel() {
      return { transports: [...transports.values()] }
    },
    warn() {},
    error() {},
  }
}

async function createTestContext({ t } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-relational-history-"))
  const eventBus = new EventBus()
  const filename = resolveHarvesterDatabaseFilename({
    tradingMode: "testnet",
    env: {
      HARVESTER_DATABASE_DIRECTORY: directory,
    },
  })
  let persistence
  t.after(async () => {
    await closeHarvesterPersistence(persistence ?? {})
    await eventBus.close()
    await rm(directory, {
      recursive: true,
      force: true,
    })
  })
  return {
    directory,
    eventBus,
    filename,
    setPersistence: (value) => {
      persistence = value
    },
  }
}

async function preparePersistence({ context, logger = { error() {} } } = {}) {
  const persistence = await prepareOrderHistoryPersistence({
    tradingMode: "testnet",
    env: {
      HARVESTER_DATABASE_DIRECTORY: context.directory,
      HARVESTER_LOCAL_TRADING_HISTORY_ENABLED: "true",
    },
    eventBus: context.eventBus,
    logger,
  })
  context.setPersistence(persistence)
  return persistence
}

async function inspectSqlite({ filename, work } = {}) {
  const database = createSqliteDatabase({ filename })
  await database.connect()
  try {
    return work(database)
  } finally {
    await database.close()
  }
}

function assertColumnsPresent({ database, table, columns } = {}) {
  const actual = database.prepare(`PRAGMA table_info(${table})`).all().map(({ name }) => name)
  for (const column of columns) {
    assert.ok(actual.includes(column), `The ${table} table must expose the readable ${column} column.`)
  }
}

function assertMigrationHistory(database) {
  const migrations = database.prepare(
    "SELECT version, name, checksum FROM schema_migrations ORDER BY version",
  ).all()
  assert.equal(migrations.length, 6, "A fresh database must record schema, provenance, cursor, runtime-error, exchange-identity, and cursor-reconciliation migrations.")
  assert.deepEqual(migrations.map(({ version }) => version), [1, 2, 3, 4, 5, 6], "A fresh database must apply all ordered relational migrations.")
  assert.ok(migrations[0].checksum, "The migration history must record the implementation checksum.")
}

function assertOrderIdentityIndexes(database) {
  const exchangeLookupIndex = database.prepare("PRAGMA index_list(orders)").all().find(
    ({ name }) => name === "orders_exchange_lookup_idx",
  )
  assert.ok(exchangeLookupIndex, "Orders must have a provider-scoped exchange-order lookup index.")
  assert.equal(exchangeLookupIndex.unique, 0, "The lookup index must retain its non-unique query plan.")
  const exchangeIdentityIndex = database.prepare("PRAGMA index_list(orders)").all().find(
    ({ name }) => name === "orders_exchange_identity_unique_idx",
  )
  assert.ok(exchangeIdentityIndex, "Exchange order identity must be protected by a market-scoped unique index.")
  assert.equal(exchangeIdentityIndex.unique, 1, "One exchange order ID may identify only one row within its provider/account/market scope.")
  const pendingClientIdentityIndex = database.prepare("PRAGMA index_list(orders)").all().find(
    ({ name }) => name === "orders_pending_client_identity_unique_idx",
  )
  assert.ok(pendingClientIdentityIndex, "Pending client IDs must remain unique within their provider account.")
  assert.equal(pendingClientIdentityIndex.unique, 1, "A provisional client identity must not be duplicated before an exchange order ID is known.")
  const pendingIdentityColumns = database.prepare("PRAGMA index_info(orders_pending_client_identity_unique_idx)").all().map(
    ({ name }) => name,
  )
  assert.deepEqual(
    pendingIdentityColumns,
    ["environment", "provider_instance_id", "provider_type", "account_id", "market_id", "client_order_id"],
    "Pending client identity must include market because exchange client IDs are correlated within a market.",
  )
}

function assertFreshRelationalSchema(database) {
  const tables = database.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
  ).all().map(({ name }) => name)
  for (const table of ["orders", "fills", "fill_commissions", "history_sync_cursors", "runtime_errors", "schema_migrations"]) {
    assert.ok(tables.includes(table), `A fresh Harvester database must contain the physical ${table} table.`)
  }
  assert.ok(!tables.includes("sessions"), "Runtime error correlation must not require a sessions table.")
  assert.ok(!tables.includes("errors"), "Operational diagnostics must use the explicit runtime_errors table, not a generic errors table.")
  assertColumnsPresent({
    database,
    table: "history_sync_cursors",
    columns: ["reconciliation_version"],
  })
  assertColumnsPresent({
    database,
    table: "orders",
    columns: [
      "provider_type", "provider_instance_id", "account_id", "environment",
      "market_id", "symbol", "exchange_order_id", "client_order_id",
      "strategy_id", "side", "order_type", "limit_price", "average_execution_price",
      "original_quantity", "executed_quantity", "cumulative_quote_quantity",
      "remaining_quantity", "status", "exchange_created_at", "exchange_updated_at",
      "local_first_observed_at", "local_last_observed_at", "source_kind", "source_record_id",
      "ingestion_source", "last_ingestion_source",
    ],
  })
  assertColumnsPresent({
    database,
    table: "fills",
    columns: [
      "provider_type", "provider_instance_id", "account_id", "environment",
      "market_id", "symbol", "exchange_trade_id", "exchange_order_id", "order_id",
      "client_order_id", "strategy_id", "cycle_id", "side", "execution_price",
      "executed_base_quantity", "executed_quote_quantity", "commission_status",
      "exchange_executed_at", "local_observed_at", "source_kind",
      "ingestion_source", "last_ingestion_source",
    ],
  })
    assertOrderIdentityIndexes(database)
  assertColumnsPresent({
    database,
    table: "runtime_errors",
    columns: [
      "id", "runtime_session_id", "occurred_at", "severity", "error_name",
      "error_code", "message", "component", "operation", "provider_type",
      "provider_instance_id", "account_id", "environment", "symbol",
      "strategy_id", "broker_order_id", "client_order_id", "execution_id",
      "failure_category", "failure_stage", "details_json",
    ],
  })
  assertMigrationHistory(database)
}

function createLegacyRecord({ clientOrderId = "harvester-BTCUSDT-001" } = {}) {
  const record = createOrderHistoryRecord({
    order: createOrderHistoryEventData({
      clientOrderId,
    }),
    sourceEvent: {
      id: `legacy-source-event:${clientOrderId}`,
      name: HARVESTER_EVENT_NAMES.ORDER_UPDATED,
      source: "harvester",
      timestamp: "2026-11-19T12:00:00.000Z",
    },
    environment: "testnet",
  })
  return Object.freeze({
    ...record,
    id: JSON.stringify([
      record.environment,
      record.providerInstanceId,
      record.providerType,
      record.accountId,
      record.clientOrderId,
    ]),
  })
}

async function seedLegacyRecord({ filename, record } = {}) {
  const database = createDatabase({
    provider: createSqliteProvider({
      filename,
      timeout: 5_000,
    }),
  })
  await database.connect()
  try {
    await database.create({
      collection: "harvester_orders",
      record,
    })
  } finally {
    await database.close()
  }
}

function assertUniqueIdentity({ database, table, row } = {}) {
  const columns = Object.keys(row)
  const duplicate = {
    ...row,
    id: `duplicate:${row.id}`,
  }
  const statement = database.prepare(
    `INSERT INTO ${table} (${columns.join(", ")})
     VALUES (${columns.map(() => "?").join(", ")})`,
  )
  assert.throws(
    () => statement.run(...columns.map((column) => duplicate[column])),
    /UNIQUE constraint failed/,
    `The ${table} scoped identity must reject a second physical row.`,
  )
}

function assertMigratedLegacyIdentity({ migrated, legacyRecord }) {
  assert.equal(migrated.id, legacyRecord.id)
  assert.equal(migrated.provider_type, legacyRecord.providerType)
  assert.equal(migrated.provider_instance_id, legacyRecord.providerInstanceId)
  assert.equal(migrated.account_id, legacyRecord.accountId)
  assert.equal(migrated.environment, legacyRecord.environment)
  assert.equal(migrated.market_id, legacyRecord.market.id)
  assert.equal(migrated.symbol, legacyRecord.symbol)
  assert.equal(migrated.exchange_order_id, legacyRecord.brokerOrderId)
  assert.equal(migrated.client_order_id, legacyRecord.clientOrderId)
}

function assertMigratedLegacyFacts({ migrated, legacyRecord }) {
  assert.equal(migrated.side, legacyRecord.side)
  assert.equal(migrated.order_type, legacyRecord.type)
  assert.equal(migrated.status, legacyRecord.status)
  assert.equal(migrated.original_quantity, legacyRecord.originalQuantity)
  assert.equal(migrated.executed_quantity, legacyRecord.executedQuantity)
  assert.equal(migrated.remaining_quantity, legacyRecord.remainingQuantity)
  assert.equal(migrated.average_execution_price, null)
  assert.equal(migrated.local_first_observed_at, legacyRecord.firstSeenAt)
  assert.equal(migrated.local_last_observed_at, legacyRecord.lastSeenAt)
}

function assertMigratedLegacyProvenance({ migrated, legacyRecord }) {
  assert.ok(migrated.migrated_at)
  assert.equal(migrated.last_observed_source_kind, "legacy_harvester_orders")
  assert.equal(migrated.source_kind, "legacy_harvester_orders")
  assert.equal(migrated.ingestion_source, "legacy_migration")
  assert.equal(migrated.last_ingestion_source, "legacy_migration")
  assert.equal(migrated.source_record_id, legacyRecord.id)
}

function assertLegacySourcePreserved({ database, legacyRecord }) {
  const source = database.prepare(
    "SELECT record FROM db_records WHERE collection = ? AND id = ?",
  ).get("harvester_orders", legacyRecord.id)
  assert.ok(source)
  assert.deepEqual(JSON.parse(source.record), legacyRecord)
}

function assertNoSyntheticFills({ database }) {
  const fills = database.prepare("SELECT COUNT(*) AS count FROM fills").get()
  assert.equal(fills.count, 0)
}

function assertMigratedLegacyHistory({ database, legacyRecord } = {}) {
  const migrated = database.prepare("SELECT * FROM orders").get()
  assert.ok(migrated, "Every valid legacy harvester_orders record must have a relational orders row.")
  assertMigratedLegacyIdentity({
    migrated,
    legacyRecord,
  })
  assertMigratedLegacyFacts({
    migrated,
    legacyRecord,
  })
  assertMigratedLegacyProvenance({
    migrated,
    legacyRecord,
  })
  assertLegacySourcePreserved({
    database,
    legacyRecord,
  })
  assertNoSyntheticFills({
    database,
  })
  assertUniqueIdentity({
    database,
    table: "orders",
    row: migrated,
  })
}

function createAppliedFillEvent({ overrides = {} } = {}) {
  return {
    fillId: "binance:BTCUSDT:trade-0001",
    tradeId: "trade-0001",
    brokerOrderId: "order-0001",
    clientOrderId: "client-order-0001",
    providerInstanceId: "binanceTestnet",
    providerType: "binance",
    accountId: "binance-primary",
    symbol: "BTCUSDT",
    side: "BUY",
    price: "100000.00000001",
    quantity: "0.123456789123",
    quoteQuantity: "12345.67890123",
    liquidityRole: "TAKER",
    executedAt: 1_763_500_000_123,
    commissions: [{
      amount: "0.000012340000000001",
      assetId: "bnb",
      asset: "BNB",
      quoteValue: {
        amount: "0.001234567890123456",
        assetId: "usdt",
        asset: "USDT",
      },
    }],
    commissionStatus: "COMPLETE",
    ...overrides,
  }
}

async function publishAppliedFill({ eventBus, fill } = {}) {
  eventBus.publish({
    name: HARVESTER_EVENT_NAMES.FILL_APPLIED,
    source: "harvester",
    data: fill,
  })
  await eventBus.flush()
}

function assertLinkedFill({ database } = {}) {
  const order = database.prepare(
    "SELECT id, strategy_id, position_id, ownership_purpose, cycle_id FROM orders",
  ).get()
  const fill = database.prepare("SELECT * FROM fills").get()
  assert.ok(order, "A later canonical order event must create the relational parent order.")
  assert.equal(order.strategy_id, "CG_coinGrabber", "The relational order must persist its verified strategy ownership.")
  assert.equal(order.position_id, "position-001", "The relational order must persist its verified Position identity.")
  assert.equal(order.ownership_purpose, "INITIAL_BUY", "The relational order must persist its verified ownership purpose.")
  assert.equal(order.cycle_id, "cycle-001", "The relational order must persist its verified cycle identity.")
  assert.equal(fill.order_id, order.id, "A previously unlinked fill must link to the matching scoped order.")
  assert.equal(fill.strategy_id, order.strategy_id, "Strategy attribution must come only from the verified order relationship.")
  assert.equal(fill.position_id, order.position_id, "Position attribution must come only from the verified order relationship.")
  assert.equal(fill.cycle_id, order.cycle_id, "Cycle attribution must come only from the verified order relationship.")
}

function assertFillForeignKey({ database, fill } = {}) {
  const foreignKeys = database.prepare("PRAGMA foreign_key_list(fills)").all()
  assert.ok(
    foreignKeys.some(({ table, from, to }) => table === "orders" && from === "order_id" && to === "id"),
    "fills.order_id must reference orders.id as a real SQLite foreign key.",
  )
  assert.throws(
    () => database.prepare("UPDATE fills SET order_id = ? WHERE id = ?").run("missing-order-id", fill.id),
    /FOREIGN KEY constraint failed/,
    "SQLite must reject a fill reference to a non-existent order.",
  )
}

function assertCommissionQuoteValueConstraint({ database, fill } = {}) {
  const statement = database.prepare(`
    INSERT INTO fill_commissions (
      fill_id, ordinal, amount, asset_id, asset_code,
      quote_value_amount, quote_value_asset_id, quote_value_asset_code
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)
  assert.throws(
    () => statement.run(fill.id, 1, "0.1", "bnb", "BNB", "0.1", null, null),
    /CHECK constraint failed/,
    "A commission quote valuation must be wholly present or wholly absent.",
  )
}

function assertFillIdentityAndProvenance({ fill } = {}) {
  assert.equal(fill.canonical_fill_id, "binance:BTCUSDT:trade-0001", "The canonical fill identity must be retained separately from the scoped row key.")
  assert.equal(fill.provider_type, "binance", "Fill provider type must be preserved.")
  assert.equal(fill.provider_instance_id, "binanceTestnet", "Fill provider instance must be preserved.")
  assert.equal(fill.account_id, "binance-primary", "Fill account identity must be preserved.")
  assert.equal(fill.environment, "testnet", "Fill trading environment must be preserved.")
  assert.equal(fill.market_id, "binance:BTCUSDT", "Fill market identity must be preserved.")
  assert.equal(fill.symbol, "BTCUSDT", "Fill symbol must be preserved.")
  assert.equal(fill.side, "BUY", "Fill side must be preserved.")
  assert.equal(fill.exchange_order_id, "order-0001", "Exchange order ID must be preserved.")
  assert.equal(fill.client_order_id, "client-order-0001", "Client order ID must be preserved.")
  assert.equal(fill.liquidity_role, "TAKER", "Execution liquidity role must be preserved.")
  assert.equal(fill.commission_status, "COMPLETE", "Canonical commission status must be preserved.")
  assert.equal(fill.source_kind, "live_fill_applied", "Fill provenance must identify the applied-fill observer.")
  assert.equal(fill.ingestion_source, "live_event", "Live fill rows must identify their event ingestion path.")
  assert.equal(fill.source_event_name, HARVESTER_EVENT_NAMES.FILL_APPLIED, "Fill source event name must be retained.")
  assert.equal(fill.source_event_source, "harvester", "Fill source event producer must be retained.")
  assert.equal(fill.last_source_event_id, fill.source_event_id, "The first fill observation must also be its latest source event.")
  assert.equal(fill.source_event_timestamp, fill.local_observed_at, "Source event and local observation timestamps must remain aligned.")
  assert.equal(new Date(fill.local_observed_at).toISOString(), fill.local_observed_at, "Local ingestion timestamps must use canonical UTC ISO-8601.")
  assert.ok(fill.last_observed_at, "The latest local fill observation timestamp must be stored.")
}

function assertFillFinancialFacts({ fill } = {}) {
  assert.equal(fill.exchange_trade_id, "trade-0001", "The exchange execution identifier must be preserved exactly.")
  assert.equal(fill.execution_price, "100000.00000001", "Execution price must remain an exact decimal string.")
  assert.equal(fill.executed_base_quantity, "0.123456789123", "Base quantity must remain an exact decimal string.")
  assert.equal(fill.executed_quote_quantity, "12345.67890123", "Quote quantity must remain an exact decimal string.")
  assert.equal(fill.exchange_executed_at, "2025-11-18T21:06:40.123Z", "Exchange execution time must be preserved separately in canonical UTC ISO-8601.")
}

function assertFillCommissionFacts({ database, fill } = {}) {
  const commission = database.prepare("SELECT * FROM fill_commissions").get()
  assert.ok(commission, "The actual commission must be stored in a readable commission row.")
  assert.equal(commission.amount, "0.000012340000000001", "Commission amount must retain all supplied decimal precision.")
  assert.equal(commission.asset_id, "bnb", "Commission asset identity must be preserved.")
  assert.equal(commission.asset_code, "BNB", "Commission asset code must be preserved.")
  assert.equal(commission.quote_value_amount, "0.001234567890123456", "Actual third-asset commission valuation must preserve its exact quote amount.")
  assert.equal(commission.quote_value_asset_id, "usdt", "Commission quote valuation asset identity must be preserved.")
  assert.equal(commission.quote_value_asset_code, "USDT", "Commission quote valuation asset code must be preserved.")
  assertCommissionQuoteValueConstraint({
    database,
    fill,
  })
}

function assertPersistedFill({ database } = {}) {
  const fill = database.prepare("SELECT * FROM fills").get()
  assert.ok(fill, "One canonical applied execution must create one physical fills row.")
  assertFillIdentityAndProvenance({ fill })
  assertFillFinancialFacts({ fill })
  assertFillCommissionFacts({
    database,
    fill,
  })
  assert.equal(fill.strategy_id, null, "Missing order ownership must remain nullable rather than inventing strategy attribution.")
  assert.equal(fill.order_id, null, "A fill without a verified relational parent must retain a nullable order reference.")
  return fill
}

async function assertBackupAndRollback({ filename, backupFilename, legacyRecord } = {}) {
  assert.ok(backupFilename, "Existing legacy history must have a verified pre-migration backup.")
  const stagingFilename = `${filename}.rollback-staging`
  await restoreSqliteDatabase({
    backupFilename,
    filename: stagingFilename,
    timeout: 5_000,
  })
  await inspectSqlite({
    filename: stagingFilename,
    work: (database) => {
      const integrity = database.prepare("PRAGMA integrity_check").get()
      assert.equal(integrity.integrity_check, "ok", "A restored pre-migration backup must pass SQLite integrity checking.")
      const source = database.prepare(
        "SELECT record FROM db_records WHERE collection = ? AND id = ?",
      ).get("harvester_orders", legacyRecord.id)
      assert.ok(source, "Rollback must preserve the original legacy order-history record.")
      assert.deepEqual(JSON.parse(source.record), legacyRecord, "Rollback must restore the exact original source payload.")
      const ordersTable = database.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'orders'",
      ).get()
      assert.equal(ordersTable, undefined, "The verified backup must represent the pre-relational schema.")
    },
  })
}

function createInterruptedMigration() {
  return {
    version: 7,
    name: "harvester-relational-interrupted-test",
    up(transaction) {
      transaction.exec("CREATE TABLE interrupted_probe (id TEXT PRIMARY KEY)")
      throw new Error("intentional migration interruption")
    },
  }
}

function createRetryMigration() {
  return {
    version: 7,
    name: "harvester-relational-interrupted-test",
    up(transaction) {
      transaction.exec("CREATE TABLE retry_probe (id TEXT PRIMARY KEY)")
    },
  }
}

async function assertMigrationRetry({ database } = {}) {
  await assert.rejects(
    database.migrate([
      ...HARVESTER_RELATIONAL_MIGRATIONS,
      createInterruptedMigration(),
    ]),
    /intentional migration interruption/,
    "An interrupted migration must reject instead of recording a successful version.",
  )
  const partialTable = database.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'interrupted_probe'",
  ).get()
  assert.equal(partialTable, undefined, "A failed migration must roll back its partial DDL.")
  const retry = createRetryMigration()
  await database.migrate([
    ...HARVESTER_RELATIONAL_MIGRATIONS,
    retry,
  ])
  await database.migrate([
    ...HARVESTER_RELATIONAL_MIGRATIONS,
    retry,
  ])
  const applied = database.prepare(
    "SELECT COUNT(*) AS count FROM schema_migrations WHERE version = ?",
  ).get(7)
  assert.equal(applied.count, 1, "A repaired migration must apply once and remain idempotent on repetition.")
}

function createDeferred() {
  let resolve
  const promise = new Promise((done) => {
    resolve = done
  })
  return {
    promise,
    resolve,
  }
}

test("creates versioned physical orders, fills, and commission tables on a fresh database", async (t) => {
  const context = await createTestContext({ t })
  const persistence = await preparePersistence({ context })
  assert.ok(persistence, "A valid fresh TESTNET database must prepare the existing order-history observer.")
  await inspectSqlite({
    filename: context.filename,
    work: (database) => assertFreshRelationalSchema(database),
  })
  await persistence.relationalDatabase.migrate(HARVESTER_RELATIONAL_MIGRATIONS)
  await assertMigrationRetry({
    database: persistence.relationalDatabase,
  })
})

test("adds runtime error records to an existing version 3 database without changing saved cursors", async (t) => {
  const context = await createTestContext({ t })
  const originalDatabase = createSqliteDatabase({ filename: context.filename })
  await originalDatabase.connect()
  try {
    await originalDatabase.migrate(HARVESTER_RELATIONAL_MIGRATIONS.slice(0, 3))
    originalDatabase.prepare(
      "INSERT INTO history_sync_cursors (id, provider_type, provider_instance_id, account_id, environment, symbol, last_order_id, last_trade_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      "existing-zro-cursor",
      "binance",
      "binanceTestnet",
      "binance-primary",
      "testnet",
      "ZROFDUSD",
      "981545",
      "15507",
      "2026-11-21T08:44:20.000Z",
    )
  } finally {
    await originalDatabase.close()
  }

  const upgradedDatabase = createSqliteDatabase({ filename: context.filename })
  await upgradedDatabase.connect()
  try {
    await upgradedDatabase.migrate(HARVESTER_RELATIONAL_MIGRATIONS)
    const cursor = upgradedDatabase.prepare(
      "SELECT last_order_id, last_trade_id, updated_at FROM history_sync_cursors WHERE id = ?",
    ).get("existing-zro-cursor")
    assert.equal(cursor.last_order_id, "981545", "The v4 migration must preserve the existing order cursor.")
    assert.equal(cursor.last_trade_id, "15507", "The v4 migration must preserve the existing trade cursor.")
    assert.equal(cursor.updated_at, "2026-11-21T08:44:20.000Z", "The v4 migration must preserve the cursor timestamp.")
    assert.equal(
      upgradedDatabase.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get("runtime_errors") !== undefined,
      true,
      "The v4 migration must add runtime_errors to an existing v3 database.",
    )
    assert.equal(
      upgradedDatabase.prepare("SELECT COUNT(*) AS count FROM runtime_errors").get().count,
      0,
      "Upgrading a v3 database must create an empty runtime-error projection without inventing past errors.",
    )
  } finally {
    await upgradedDatabase.close()
  }
})

function createHistorySyncErrorEntry() {
  return {
    timestamp: "2026-11-21T08:44:20.000Z",
    level: "error",
    method: "error",
    data: {
      message: "Exchange history synchronization failed; token=top-secret",
      errorName: "HistorySyncError",
      errorCode: "HISTORY_SYNC_CURSOR_WRITE_FAILED",
      errorMessage: "Cursor write failed token=top-secret",
      component: "synchronize-account-history",
      operation: "saveOrderCursor",
      providerType: "binance",
      providerInstanceId: "binanceTestnet",
      accountId: "binance-primary",
      environment: "testnet",
      symbol: "ZROFDUSD",
      failureCategory: "PERSISTENCE",
      failureStage: "ORDER_CURSOR_SAVE",
      historyDiagnostics: {
        historyScope: "CONFIGURED_MARKETS",
        marketsAttempted: ["ZROFDUSD"],
        marketsQueried: [],
        currentMarket: "ZROFDUSD",
        orderPagesChecked: 1,
        fillPagesChecked: 0,
        ordersObserved: 999,
        ordersPersisted: 999,
        fillsObserved: 0,
        fillsPersisted: 0,
        requestCount: 1,
        failureCount: 1,
        failures: [{
          market: "ZROFDUSD",
          message: "Cursor write failed token=top-secret",
        }],
        historyPagesComplete: false,
        marketHistoryPagesComplete: false,
        marketUniverseComplete: false,
        retentionCoverageConfirmed: false,
        complete: false,
        errorMessage: "Cursor write failed token=top-secret",
      },
      apiKey: "secret-value",
      errorDetails: {
        name: "Error",
        message: "token=top-secret",
        stack: "Error: token=top-secret",
      },
    },
  }
}

function createUnknownExternalOrderPauseErrorEntry() {
  return {
    timestamp: "2026-11-21T08:44:20.100Z",
    level: "error",
    method: "error",
    data: {
      message: "Paused trading pair after an unknown or external order event",
      errorName: "ExternalOrderEventError",
      errorCode: "UNKNOWN_OR_EXTERNAL_ORDER_EVENT",
      symbol: "LINKFDUSD",
      side: "SELL",
      reason: "UNKNOWN_OR_EXTERNAL_ORDER_EVENT",
      brokerOrderId: "617765818",
      clientOrderId: "h-34afc4ca9c1a473ea7c060-30",
      failureCategory: "ORDER_OWNERSHIP",
      failureStage: "ORDER_REGISTRY_MATCH",
    },
  }
}

function createUnownedOrderRejectionErrorEntry() {
  return {
    timestamp: "2026-11-21T08:44:20.200Z",
    level: "error",
    method: "error",
    data: {
      message: "Rejected an unowned or invalid order event",
      errorName: "UnownedOrderEventError",
      errorCode: "UNOWNED_ORDER_EVENT_REJECTED",
      symbol: "LINKFDUSD",
      side: "SELL",
      brokerOrderId: "617765818",
      clientOrderId: "h-34afc4ca9c1a473ea7c060-30",
      executionId: "15507",
      failureCategory: "ORDER_OWNERSHIP",
      failureStage: "ORDER_EVENT_VALIDATION",
    },
  }
}

function assertPersistedRuntimeErrorRows({ database } = {}) {
  const rows = database.prepare(
    "SELECT * FROM runtime_errors ORDER BY occurred_at",
  ).all()
  assert.equal(rows.length, 3, "Every buffered and live ERROR record must be persisted exactly once.")
  assert.equal(rows[0].runtime_session_id, "runtime-session-1650")
  assert.equal(rows[0].occurred_at, "2026-11-21T08:44:20.000Z")
  assert.equal(rows[0].severity, "error")
  assert.equal(rows[0].error_name, "HistorySyncError")
  assert.equal(rows[0].error_code, "HISTORY_SYNC_CURSOR_WRITE_FAILED")
  assert.equal(rows[0].symbol, "ZROFDUSD")
  assert.equal(rows[0].environment, "testnet")
  assert.equal(rows[0].strategy_id, null, "Missing strategy ownership must remain SQL NULL.")
  assert.equal(rows[0].failure_stage, "ORDER_CURSOR_SAVE")
  assert.doesNotMatch(rows[0].message, /top-secret/, "Free-form messages must redact obvious credential assignments.")
  assert.doesNotMatch(rows[0].details_json, /top-secret|apiKey|stack/, "The relational projection must omit sensitive keys and unrestricted stack text.")
  const historyDetails = JSON.parse(rows[0].details_json).historyDiagnostics
  assert.equal(historyDetails.currentMarket, "ZROFDUSD")
  assert.equal(historyDetails.ordersPersisted, 999)
  assert.equal(historyDetails.fillPagesChecked, 0)
  assert.equal(rows[1].error_code, "UNKNOWN_OR_EXTERNAL_ORDER_EVENT")
  assert.equal(rows[1].symbol, "LINKFDUSD")
  assert.equal(Object.hasOwn(rows[1], "side"), false, "Unlisted diagnostic fields must not become arbitrary SQL columns.")
  assert.equal(rows[1].strategy_id, null, "An external SELL event must not receive inferred strategy ownership.")
  assert.equal(rows[2].error_code, "UNOWNED_ORDER_EVENT_REJECTED")
  assert.equal(rows[2].broker_order_id, "617765818")
  assert.equal(rows[2].client_order_id, "h-34afc4ca9c1a473ea7c060-30")
  assert.equal(rows[2].execution_id, "15507")
  assert.equal(rows[2].strategy_id, null)
}

async function createRuntimeErrorPersistenceFixture({ context, logger } = {}) {
  const logging = await configureHarvesterLogging({
    logger,
    directory: path.join(context.directory, "logs"),
    processIdentity: {
      startedAt: "2026-11-21T08:00:00.000Z",
      runtimeSessionId: "runtime-session-1650",
    },
  })
  logging.errorBuffer.transport.write(createHistorySyncErrorEntry())
  const persistence = await prepareOrderHistoryPersistence({
    tradingMode: "testnet",
    env: {
      HARVESTER_DATABASE_DIRECTORY: context.directory,
      HARVESTER_LOCAL_TRADING_HISTORY_ENABLED: "true",
    },
    eventBus: context.eventBus,
    logger,
    runtimeSessionId: "runtime-session-1650",
    errorBuffer: logging.errorBuffer,
  })
  context.setPersistence(persistence)
  return {
    logging,
    persistence,
  }
}

function publishRuntimeErrorExamples({ logging } = {}) {
  logging.errorBuffer.transport.write(createUnknownExternalOrderPauseErrorEntry())
  logging.errorBuffer.transport.write(createUnownedOrderRejectionErrorEntry())
}

async function verifyRuntimeErrorProjection({ filename } = {}) {
  await inspectSqlite({
    filename,
    work: (database) => assertPersistedRuntimeErrorRows({ database }),
  })
}

test("persists pre-startup and live session errors as safe relational diagnostics", async (t) => {
  const context = await createTestContext({ t })
  const logger = createPersistenceTestLogger()
  const fixture = await createRuntimeErrorPersistenceFixture({
    context,
    logger,
  })
  try {
    assert.equal(
      typeof fixture.logging.errorBuffer.transport.write,
      "function",
      "Harvester logging must expose a session error buffer before relational persistence is ready.",
    )
    assert.equal(
      typeof fixture.persistence.runtimeErrorObserver?.close,
      "function",
      "Relational startup must activate the session error observer after the schema is ready.",
    )
    publishRuntimeErrorExamples({
      logging: fixture.logging,
    })
    await closeHarvesterPersistence(fixture.persistence)
    await verifyRuntimeErrorProjection({
      filename: context.filename,
    })
  } finally {
    await fixture.logging.close()
  }
})

test("migrates legacy harvester_orders without deleting source records or fabricating fills", async (t) => {
  const context = await createTestContext({ t })
  const legacyRecord = createLegacyRecord()
  await seedLegacyRecord({
    filename: context.filename,
    record: legacyRecord,
  })
  const persistence = await preparePersistence({ context })
  assert.ok(persistence, "An existing database with valid legacy order history must remain available after migration.")
  await inspectSqlite({
    filename: context.filename,
    work: (database) => assertMigratedLegacyHistory({
      database,
      legacyRecord,
    }),
  })
  await assertBackupAndRollback({
    filename: context.filename,
    backupFilename: persistence.migrationBackupFilename,
    legacyRecord,
  })
  await persistence.relationalDatabase.migrate(HARVESTER_RELATIONAL_MIGRATIONS)
  await inspectSqlite({
    filename: context.filename,
    work: (database) => {
      const count = database.prepare("SELECT COUNT(*) AS count FROM orders").get()
      assert.equal(count.count, 1, "Repeated startup migration must not duplicate migrated order history.")
    },
  })
})

test("persists actual applied fills asynchronously with exact execution and commission facts", async (t) => {
  const context = await createTestContext({ t })
  const persistence = await preparePersistence({ context })
  assert.ok(persistence, "The existing order-history persistence must remain available when relational fill history is enabled.")
  assert.ok(persistence.fillObserver, "Phase 2 must expose a separate bounded observer for canonical execution.fill_applied events.")
  await publishAppliedFill({
    eventBus: context.eventBus,
    fill: createAppliedFillEvent(),
  })
  const observerResult = await persistence.fillObserver.flush()
  assert.equal(observerResult.ok, true, "A valid applied execution must drain successfully into relational history.")
  await inspectSqlite({
    filename: context.filename,
    work: (database) => {
      const fill = assertPersistedFill({ database })
      assertUniqueIdentity({
        database,
        table: "fills",
        row: fill,
      })
      assertFillForeignKey({
        database,
        fill,
      })
    },
  })
})

test("links an earlier fill to its later matching order projection without inventing attribution", async (t) => {
  const context = await createTestContext({ t })
  const persistence = await preparePersistence({ context })
  const fill = createAppliedFillEvent({
    overrides: {
      clientOrderId: "harvester-BTCUSDT-001",
      brokerOrderId: "broker-order-001",
    },
  })
  await publishAppliedFill({
    eventBus: context.eventBus,
    fill,
  })
  assert.equal((await persistence.fillObserver.flush()).ok, true, "A fill may be persisted before its order projection exists.")
  context.eventBus.publish({
    name: HARVESTER_EVENT_NAMES.ORDER_UPDATED,
    source: "harvester",
    data: createOrderHistoryEventData(),
  })
  await context.eventBus.flush()
  assert.equal((await persistence.observer.flush()).ok, true, "The legacy order-history observer must remain active.")
  assert.equal((await persistence.relationalOrderObserver.flush()).ok, true, "The relational order observer must persist the later order event.")
  await inspectSqlite({
    filename: context.filename,
    work: (database) => assertLinkedFill({ database }),
  })
})

test("links a fill by exchange order ID even when its client identity is absent", async (t) => {
  const context = await createTestContext({ t })
  const legacyRecord = createLegacyRecord()
  await seedLegacyRecord({
    filename: context.filename,
    record: legacyRecord,
  })
  const persistence = await preparePersistence({ context })
  await publishAppliedFill({
    eventBus: context.eventBus,
    fill: createAppliedFillEvent({
      overrides: {
        clientOrderId: undefined,
        brokerOrderId: legacyRecord.brokerOrderId,
      },
    }),
  })
  assert.equal((await persistence.fillObserver.flush()).ok, true, "An execution without a client order ID must still be stored.")
  context.eventBus.publish({
    name: HARVESTER_EVENT_NAMES.ORDER_UPDATED,
    source: "harvester",
    data: createOrderHistoryEventData(),
  })
  await context.eventBus.flush()
  await persistence.relationalOrderObserver.flush()
  await inspectSqlite({
    filename: context.filename,
    work: (database) => {
      const fill = database.prepare("SELECT * FROM fills").get()
      const order = database.prepare("SELECT * FROM orders WHERE exchange_order_id = ?").get(legacyRecord.brokerOrderId)
      assert.equal(fill.order_id, order.id, "A market-scoped exchange order ID is sufficient to establish the exact order relationship.")
      assert.equal(fill.strategy_id, order.strategy_id, "Only the matched order's verified strategy attribution may be copied.")
    },
  })
})

test("does not cross-link a reused client ID to a different exchange order", async (t) => {
  const context = await createTestContext({ t })
  const legacyRecord = createLegacyRecord()
  await seedLegacyRecord({
    filename: context.filename,
    record: legacyRecord,
  })
  const persistence = await preparePersistence({ context })
  await publishAppliedFill({
    eventBus: context.eventBus,
    fill: createAppliedFillEvent({
      overrides: {
        brokerOrderId: "different-broker-order",
        clientOrderId: legacyRecord.clientOrderId,
      },
    }),
  })
  const result = await persistence.fillObserver.flush()
  assert.equal(result.ok, true, "A fill for a different exchange order may share a historical clientOrderId.")
  context.eventBus.publish({
    name: HARVESTER_EVENT_NAMES.ORDER_UPDATED,
    source: "harvester",
    data: createOrderHistoryEventData({
      brokerOrderId: "different-broker-order",
    }),
  })
  await context.eventBus.flush()
  await persistence.relationalOrderObserver.flush()
  await inspectSqlite({
    filename: context.filename,
    work: (database) => {
      const orders = database.prepare("SELECT id, exchange_order_id FROM orders").all()
      const fill = database.prepare("SELECT * FROM fills").get()
      const earlierOrder = orders.find((order) => order.exchange_order_id === legacyRecord.brokerOrderId)
      const matchingOrder = orders.find((order) => order.exchange_order_id === "different-broker-order")
      assert.equal(orders.length, 2, "Both exchange orders must be retained despite their shared clientOrderId.")
      assert.ok(earlierOrder)
      assert.ok(matchingOrder)
      assert.equal(fill.order_id, matchingOrder.id, "The fill must link to the exact exchange order ID, not the older order with the same clientOrderId.")
      assert.notEqual(fill.order_id, earlierOrder.id)
    },
  })
})

test("preserves very large financial decimals without floating-point conversion", async (t) => {
  const context = await createTestContext({ t })
  const persistence = await preparePersistence({ context })
  const price = "999999999999999999999999999999.123456789012345678901234567890"
  const quantity = "123456789012345678901234567890.12345678901234567890"
  const quoteQuantity = "123456789012345678901234567890123456789.12345678901234567890"
  const fill = createAppliedFillEvent({
    overrides: {
      fillId: "binance:BTCUSDT:trade-large",
      tradeId: "trade-large",
      price,
      quantity,
      quoteQuantity,
    },
  })
  await publishAppliedFill({
    eventBus: context.eventBus,
    fill,
  })
  const result = await persistence.fillObserver.flush()
  assert.equal(result.ok, true, "Large exact decimal facts must be accepted by relational fill persistence.")
  await inspectSqlite({
    filename: context.filename,
    work: (database) => {
      const stored = database.prepare("SELECT * FROM fills").get()
      assert.equal(stored.execution_price, price, "Large execution price must round-trip byte-for-byte.")
      assert.equal(stored.executed_base_quantity, quantity, "Large base quantity must round-trip byte-for-byte.")
      assert.equal(stored.executed_quote_quantity, quoteQuantity, "Large quote quantity must round-trip byte-for-byte.")
    },
  })
})

test("deduplicates identical applied executions without creating duplicate commission rows", async (t) => {
  const context = await createTestContext({ t })
  const persistence = await preparePersistence({ context })
  const fill = createAppliedFillEvent()
  await publishAppliedFill({
    eventBus: context.eventBus,
    fill,
  })
  await publishAppliedFill({
    eventBus: context.eventBus,
    fill,
  })
  const result = await persistence.fillObserver.flush()
  assert.equal(result.ok, true, "An identical execution replay must be idempotent.")
  await inspectSqlite({
    filename: context.filename,
    work: (database) => {
      const fills = database.prepare("SELECT COUNT(*) AS count FROM fills").get()
      const commissions = database.prepare("SELECT COUNT(*) AS count FROM fill_commissions").get()
      assert.equal(fills.count, 1, "An identical exchange execution must create exactly one fill row.")
      assert.equal(commissions.count, 1, "An identical replay must not duplicate actual commission facts.")
    },
  })
})

test("deduplicates numerically equivalent execution and commission decimals without rewriting stored facts", async (t) => {
  const context = await createTestContext({ t })
  const persistence = await preparePersistence({ context })
  const original = createAppliedFillEvent()
  await publishAppliedFill({
    eventBus: context.eventBus,
    fill: original,
  })
  await publishAppliedFill({
    eventBus: context.eventBus,
    fill: createAppliedFillEvent({
      overrides: {
        price: "100000.0000000100",
        quantity: "0.1234567891230",
        quoteQuantity: "12345.6789012300",
        commissions: [{
          amount: "0.0000123400000000010",
          assetId: "bnb",
          asset: "BNB",
          quoteValue: {
            amount: "0.0012345678901234560",
            assetId: "usdt",
            asset: "USDT",
          },
        }],
      },
    }),
  })
  const result = await persistence.fillObserver.flush()
  assert.equal(result.ok, true, "Numerically equivalent execution and commission facts must make repeated fill ingestion idempotent.")
  await inspectSqlite({
    filename: context.filename,
    work: (database) => {
      const fill = database.prepare("SELECT * FROM fills").get()
      const commission = database.prepare("SELECT * FROM fill_commissions").get()
      assert.equal(database.prepare("SELECT COUNT(*) AS count FROM fills").get().count, 1, "Equivalent decimal replay must not create a second fill row.")
      assert.equal(database.prepare("SELECT COUNT(*) AS count FROM fill_commissions").get().count, 1, "Equivalent commission replay must not create a second commission row.")
      assert.equal(fill.execution_price, original.price, "The first execution-price representation must remain unchanged.")
      assert.equal(fill.executed_base_quantity, original.quantity, "The first base-quantity representation must remain unchanged.")
      assert.equal(fill.executed_quote_quantity, original.quoteQuantity, "The first quote-quantity representation must remain unchanged.")
      assert.equal(commission.amount, original.commissions[0].amount, "The first commission-amount representation must remain unchanged.")
      assert.equal(commission.quote_value_amount, original.commissions[0].quoteValue.amount, "The first commission quote-value representation must remain unchanged.")
    },
  })
})

test("scopes identical trade IDs by provider, provider instance, account, and market", async (t) => {
  const context = await createTestContext({ t })
  const persistence = await preparePersistence({ context })
  const fills = [
    createAppliedFillEvent(),
    createAppliedFillEvent({
      overrides: {
        accountId: "binance-secondary",
        brokerOrderId: "order-secondary",
        clientOrderId: "client-order-secondary",
      },
    }),
    createAppliedFillEvent({
      overrides: {
        providerInstanceId: "binanceSecondary",
        brokerOrderId: "order-instance-secondary",
        clientOrderId: "client-order-instance-secondary",
      },
    }),
    createAppliedFillEvent({
      overrides: {
        fillId: "other-provider:BTCUSDT:trade-0001",
        providerType: "other-provider",
        providerInstanceId: "other-provider-main",
        brokerOrderId: "other-provider-order",
        clientOrderId: "other-provider-client",
      },
    }),
  ]
  for (const fill of fills) {
    await publishAppliedFill({
      eventBus: context.eventBus,
      fill,
    })
  }
  const result = await persistence.fillObserver.flush()
  assert.equal(result.ok, true, "The same provider trade ID in different scopes must not be treated as a conflicting duplicate.")
  await inspectSqlite({
    filename: context.filename,
    work: (database) => {
      const rows = database.prepare("SELECT COUNT(*) AS count FROM fills").get()
      assert.equal(rows.count, 4, "Distinct provider/account/instance/market scopes must retain separate execution rows.")
    },
  })
})

test("rejects conflicting facts for an already-seen provider-scoped execution identity", async (t) => {
  const context = await createTestContext({ t })
  const persistence = await preparePersistence({ context })
  await publishAppliedFill({
    eventBus: context.eventBus,
    fill: createAppliedFillEvent(),
  })
  await publishAppliedFill({
    eventBus: context.eventBus,
    fill: createAppliedFillEvent({
      overrides: {
        price: "100001.00000001",
      },
    }),
  })
  const result = await persistence.fillObserver.flush()
  assert.equal(result.ok, false, "Conflicting facts for one scoped execution identity must be reported as an integrity failure.")
  assert.equal(result.errors[0].code, "HARVESTER_ORDER_HISTORY_IDENTITY_CONFLICT", "A conflicting duplicate must retain its stable integrity error code.")
  await inspectSqlite({
    filename: context.filename,
    work: (database) => {
      const fill = database.prepare("SELECT * FROM fills").get()
      assert.equal(fill.execution_price, "100000.00000001", "Conflicting replay must not overwrite the original execution fact.")
    },
  })
})

test("rolls back incompatible legacy migration and retries without losing the source record", async (t) => {
  const context = await createTestContext({ t })
  const legacyRecord = createLegacyRecord()
  await seedLegacyRecord({
    filename: context.filename,
    record: legacyRecord,
  })
  const incompatibleRecord = {
    ...legacyRecord,
    id: "incompatible-order-identity",
  }
  await inspectSqlite({
    filename: context.filename,
    work: (database) => database.prepare(
      "UPDATE db_records SET record = ? WHERE collection = ? AND id = ?",
    ).run(
      JSON.stringify(incompatibleRecord),
      "harvester_orders",
      legacyRecord.id,
    ),
  })
  const failed = await preparePersistence({ context })
  assert.ok(failed.relationalError, "An incompatible legacy identity must fail relational migration visibly.")
  assert.equal(failed.relationalDatabase, null, "A failed relational migration must not activate relational observers.")
  assert.equal(failed.relationalError.code, "HARVESTER_ORDER_HISTORY_IDENTITY_CONFLICT", "The migration failure must expose a stable identity-conflict code.")
  await inspectSqlite({
    filename: context.filename,
    work: (database) => {
      const source = database.prepare(
        "SELECT record FROM db_records WHERE collection = ? AND id = ?",
      ).get("harvester_orders", legacyRecord.id)
      assert.deepEqual(JSON.parse(source.record), incompatibleRecord, "A failed migration must leave the original source collection untouched.")
      const orders = database.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'orders'",
      ).get()
      assert.equal(orders, undefined, "Failed migration DDL must roll back atomically.")
    },
  })
  await closeHarvesterPersistence(failed)
  await inspectSqlite({
    filename: context.filename,
    work: (database) => database.prepare(
      "UPDATE db_records SET record = ? WHERE collection = ? AND id = ?",
    ).run(
      JSON.stringify(legacyRecord),
      "harvester_orders",
      legacyRecord.id,
    ),
  })
  const recovered = await preparePersistence({ context })
  assert.ok(recovered.relationalDatabase, "A repaired legacy record must allow the unapplied migration to retry successfully.")
  await inspectSqlite({
    filename: context.filename,
    work: (database) => assertMigratedLegacyHistory({
      database,
      legacyRecord,
    }),
  })
})

async function createEnvironmentPersistence({
  directory,
  tradingMode,
  eventBus,
} = {}) {
  const env = {
    HARVESTER_DATABASE_DIRECTORY: directory,
    HARVESTER_LOCAL_TRADING_HISTORY_ENABLED: "true",
  }
  const filename = resolveHarvesterDatabaseFilename({
    tradingMode,
    env,
  })
  const persistence = await prepareOrderHistoryPersistence({
    tradingMode,
    env,
    eventBus,
    logger: { error() {} },
  })
  return {
    filename,
    persistence,
  }
}

async function assertEnvironmentFill({ filename, expectedEnvironment } = {}) {
  await inspectSqlite({
    filename,
    work: (database) => {
      const row = database.prepare("SELECT environment FROM fills").get()
      assert.equal(
        row.environment,
        expectedEnvironment,
        `${expectedEnvironment.toUpperCase()} database rows must retain their own environment.`,
      )
    },
  })
}

test("keeps TESTNET and LIVE relational histories in separate database files", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-environment-isolation-"))
  const testnetEventBus = new EventBus()
  const liveEventBus = new EventBus()
  const resources = {
    testnetPersistence: null,
    livePersistence: null,
  }
  t.after(async () => {
    await closeHarvesterPersistence(resources.testnetPersistence ?? {})
    await closeHarvesterPersistence(resources.livePersistence ?? {})
    await testnetEventBus.close()
    await liveEventBus.close()
    await rm(directory, {
      recursive: true,
      force: true,
    })
  })
  const testnet = await createEnvironmentPersistence({
    directory,
    tradingMode: "testnet",
    eventBus: testnetEventBus,
  })
  const live = await createEnvironmentPersistence({
    directory,
    tradingMode: "live",
    eventBus: liveEventBus,
  })
  resources.testnetPersistence = testnet.persistence
  resources.livePersistence = live.persistence
  assert.notEqual(testnet.filename, live.filename, "TESTNET and LIVE must resolve to different SQLite files.")
  await publishAppliedFill({
    eventBus: testnetEventBus,
    fill: createAppliedFillEvent(),
  })
  await publishAppliedFill({
    eventBus: liveEventBus,
    fill: createAppliedFillEvent(),
  })
  assert.equal((await testnet.persistence.fillObserver.flush()).ok, true, "TESTNET fill history must persist independently.")
  assert.equal((await live.persistence.fillObserver.flush()).ok, true, "LIVE fill history must persist independently.")
  await assertEnvironmentFill({
    filename: testnet.filename,
    expectedEnvironment: "testnet",
  })
  await assertEnvironmentFill({
    filename: live.filename,
    expectedEnvironment: "live",
  })
})

test("keeps EventBus delivery non-blocking when the bounded fill queue is full", async (t) => {
  const eventBus = new EventBus()
  const deferred = createDeferred()
  const observer = createFillHistoryObserver({
    eventBus,
    repository: {
      upsert: () => deferred.promise,
    },
    environment: "testnet",
    logger: { error() {} },
    maxPending: 1,
  })
  t.after(async () => {
    deferred.resolve("cleanup")
    await observer.close()
    await eventBus.close()
  })
  eventBus.publish({
    name: HARVESTER_EVENT_NAMES.FILL_APPLIED,
    source: "harvester",
    data: createAppliedFillEvent(),
  })
  eventBus.publish({
    name: HARVESTER_EVENT_NAMES.FILL_APPLIED,
    source: "harvester",
    data: createAppliedFillEvent({
      overrides: {
        fillId: "binance:BTCUSDT:trade-0002",
        tradeId: "trade-0002",
      },
    }),
  })
  await eventBus.flush()
  await Promise.resolve()
  const diagnostics = observer.getDiagnostics()
  assert.equal(diagnostics.pendingCount, 1, "The fill observer must enforce its configured pending-write bound.")
  assert.equal(diagnostics.droppedCount, 1, "Overflow must be recorded as an observable history gap.")
  deferred.resolve("persisted")
  const result = await observer.flush()
  assert.equal(result.ok, false, "A queue overflow must be reported without blocking EventBus delivery.")
  assert.equal(result.diagnostics.failureCount, 1, "The observer must retain the queue-overflow failure count.")
})


test("stores exchange-history provenance and links only the verified scoped order", async (t) => {
  const context = await createTestContext({
    t,
  })
  const persistence = await preparePersistence({
    context,
  })
  const historicalOrder = {
    ...createLegacyRecord(),
  }
  delete historicalOrder.ownership
  await persistence.orderRepository.upsertHistorical(historicalOrder)
  const historicalFill = createAppliedFillEvent()
  historicalFill.clientOrderId = historicalOrder.clientOrderId
  historicalFill.brokerOrderId = historicalOrder.brokerOrderId
  await persistence.fillRepository.upsert({
    fill: historicalFill,
    sourceEvent: {
      id: "exchange-history-fill:binance-primary:binance:BTCUSDT:trade-0001",
      name: "execution.fill_history_reconciled",
      source: "binance.exchange-history",
      timestamp: "2026-11-20T04:00:00.000Z",
    },
    environment: "testnet",
    ingestionSource: "exchange_history",
  })
  await inspectSqlite({
    filename: context.filename,
    work: (database) => {
      const order = database.prepare("SELECT * FROM orders").get()
      const fill = database.prepare("SELECT * FROM fills").get()
      assert.equal(order.ingestion_source, "exchange_history")
      assert.equal(order.strategy_id, null)
      assert.equal(fill.ingestion_source, "exchange_history")
      assert.equal(fill.last_ingestion_source, "exchange_history")
      assert.equal(fill.order_id, order.id)
      assert.equal(fill.strategy_id, null)
    },
  })
})


test("upgrades an existing relational v1 database with exchange-history provenance", async (t) => {
  const context = await createTestContext({
    t,
  })
  const database = createSqliteDatabase({
    filename: context.filename,
  })
  await database.connect()
  await database.migrate([
    HARVESTER_RELATIONAL_MIGRATIONS[0],
  ])
  await database.close()
  const persistence = await preparePersistence({
    context,
  })
  assert.ok(persistence.relationalDatabase)
  await inspectSqlite({
    filename: context.filename,
    work: (connection) => {
      assertMigrationHistory(connection)
      assertColumnsPresent({
        database: connection,
        table: "orders",
        columns: ["ingestion_source", "last_ingestion_source"],
      })
      assertColumnsPresent({
        database: connection,
        table: "fills",
        columns: ["ingestion_source", "last_ingestion_source"],
      })
    },
  })
})


async function assertEmptyHistoryCursor({ repository, providerIdentity, environment, symbol }) {
  const cursor = await repository.get({
    providerIdentity,
    environment,
    symbol,
  })
  assert.deepEqual(cursor, {
    lastOrderId: null,
    lastTradeId: null,
    reconciliationVersion: 0,
  })
}

async function assertHistoryCursorScopes({ repository, providerIdentity }) {
  await Promise.all([
    assertEmptyHistoryCursor({
      repository,
      providerIdentity: {
        ...providerIdentity,
        accountId: "binance-secondary",
      },
      environment: "testnet",
      symbol: "BTCUSDT",
    }),
    assertEmptyHistoryCursor({
      repository,
      providerIdentity,
      environment: "live",
      symbol: "BTCUSDT",
    }),
    assertEmptyHistoryCursor({
      repository,
      providerIdentity,
      environment: "testnet",
      symbol: "ETHUSDT",
    }),
  ])
}

test("keeps durable history cursors isolated by provider, account, environment, and market", async (t) => {
  const context = await createTestContext({
    t,
  })
  const persistence = await preparePersistence({
    context,
  })
  const providerIdentity = {
    providerInstanceId: "binanceTestnet",
    providerType: "binance",
    accountId: "binance-primary",
  }
  const repository = persistence.historySyncCursorRepository
  await assertEmptyHistoryCursor({
    repository,
    providerIdentity,
    environment: "testnet",
    symbol: "BTCUSDT",
  })
  await repository.saveOrderCursor({
    providerIdentity,
    environment: "testnet",
    symbol: "BTCUSDT",
    lastOrderId: "100",
    updatedAt: "2026-11-20T04:00:00.000Z",
  })
  await repository.saveTradeCursor({
    providerIdentity,
    environment: "testnet",
    symbol: "BTCUSDT",
    lastTradeId: "200",
    updatedAt: "2026-11-20T04:00:01.000Z",
  })
  assert.deepEqual(await repository.get({
    providerIdentity,
    environment: "testnet",
    symbol: "BTCUSDT",
  }), {
    lastOrderId: "100",
    lastTradeId: "200",
    reconciliationVersion: 0,
  })
  await assertHistoryCursorScopes({
    repository,
    providerIdentity,
  })
})

test("compares large exchange cursors exactly without SQLite integer precision loss", async (t) => {
  const context = await createTestContext({ t })
  const persistence = await preparePersistence({ context })
  const providerIdentity = {
    providerInstanceId: "binanceTestnet",
    providerType: "binance",
    accountId: "binance-primary",
  }
  const repository = persistence.historySyncCursorRepository
  const identity = {
    providerIdentity,
    environment: "testnet",
    symbol: "BTCUSDT",
  }
  await repository.saveOrderCursor({
    ...identity,
    lastOrderId: "90071992547409931235",
    updatedAt: "2026-11-20T04:00:00.000Z",
  })
  await repository.saveOrderCursor({
    ...identity,
    lastOrderId: "90071992547409931234",
    updatedAt: "2026-11-20T04:00:01.000Z",
  })
  await repository.saveOrderCursor({
    ...identity,
    lastOrderId: "00090071992547409931236",
    updatedAt: "2026-11-20T04:00:02.000Z",
  })
  await repository.saveTradeCursor({
    ...identity,
    lastTradeId: "99999999999999999999",
    updatedAt: "2026-11-20T04:00:03.000Z",
  })
  await repository.saveTradeCursor({
    ...identity,
    lastTradeId: "100000000000000000000",
    updatedAt: "2026-11-20T04:00:04.000Z",
  })

  await assert.rejects(
    repository.saveOrderCursor({
      ...identity,
      lastOrderId: Number.MAX_SAFE_INTEGER + 1,
      updatedAt: "2026-11-20T04:00:05.000Z",
    }),
    /safe non-negative integers/,
    "Unsafe JavaScript numbers must not silently round exchange identifiers.",
  )
  assert.deepEqual(await repository.get(identity), {
    lastOrderId: "90071992547409931236",
    lastTradeId: "100000000000000000000",
    reconciliationVersion: 0,
  })
})

test("persists history cursor reconciliation state without losing existing cursors", async (t) => {
  const context = await createTestContext({ t })
  const persistence = await preparePersistence({ context })
  const providerIdentity = {
    providerInstanceId: "binanceTestnet",
    providerType: "binance",
    accountId: "binance-primary",
  }
  const repository = persistence.historySyncCursorRepository
  const identity = {
    providerIdentity,
    environment: "testnet",
    symbol: "BTCUSDT",
  }
  await repository.saveOrderCursor({
    ...identity,
    lastOrderId: "100",
    updatedAt: "2026-11-20T04:00:00.000Z",
  })
  await repository.saveTradeCursor({
    ...identity,
    lastTradeId: "200",
    updatedAt: "2026-11-20T04:00:01.000Z",
  })
  await repository.beginHistoryReconciliation({
    ...identity,
    updatedAt: "2026-11-20T04:00:02.000Z",
  })
  assert.deepEqual(await repository.get(identity), {
    lastOrderId: "100",
    lastTradeId: "200",
    reconciliationVersion: 0,
  }, "Beginning a full reconciliation must preserve persisted order and trade cursors.")
  await repository.markHistoryReconciled({
    ...identity,
    version: 1,
    updatedAt: "2026-11-20T04:00:03.000Z",
  })
  assert.deepEqual(await repository.get(identity), {
    lastOrderId: "100",
    lastTradeId: "200",
    reconciliationVersion: 1,
  }, "Only explicit successful completion may advance the reconciliation version.")
})

function createHistoryMarket({ symbol, baseAssetCode }) {
  return {
    id: `binance:${symbol}`,
    venue: "binance",
    symbol,
    baseAsset: {
      id: `asset:${baseAssetCode}`,
      code: baseAssetCode,
    },
    quoteAsset: {
      id: "asset:USDT",
      code: "USDT",
    },
  }
}

function createExchangeHistoryOrder({
  status,
  executedQuantity,
  remainingQuantity,
  eventId,
  timestamp = "2026-11-20T04:00:00.000Z",
  clientOrderId = "harvester-BTCUSDT-unfilled",
  brokerOrderId = "broker-order-unfilled",
  price = "65000.0000",
  market = ORDER_HISTORY_MARKET,
  createdAt = 100,
}) {
  const order = createOrderHistoryEventData({
    clientOrderId,
    brokerOrderId: brokerOrderId === null ? undefined : brokerOrderId,
    market,
    symbol: market.symbol,
    price,
    originalQuantity: "1.0000",
    executedQuantity,
    remainingQuantity,
    status,
    createdAt: createdAt === null ? undefined : createdAt,
    ownership: undefined,
  })
  return createOrderHistoryRecord({
    order,
    sourceEvent: {
      id: eventId,
      name: "exchange.history_order_observed",
      source: "binance.exchange-history",
      timestamp,
    },
    environment: "testnet",
    includeUnfilled: true,
  })
}

function createOrderProviderIdentity({ order }) {
  return {
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
  }
}

async function assertPendingOrderId({ repository, order, expected }) {
  assert.equal(
    await repository.getOldestPendingOrderId({
      providerIdentity: createOrderProviderIdentity({
        order,
      }),
      environment: "testnet",
      symbol: order.symbol,
    }),
    expected,
  )
}

async function assertPersistedUnfilledOrder({ context, order }) {
  await inspectSqlite({
    filename: context.filename,
    work: (database) => {
      const saved = database.prepare(
        "SELECT * FROM orders WHERE client_order_id = ?",
      ).get(order.clientOrderId)
      assert.ok(saved)
      assert.equal(saved.executed_quantity, "0")
      assert.equal(saved.remaining_quantity, "1.0000")
      assert.equal(saved.strategy_id, null)
      assert.equal(saved.ingestion_source, "exchange_history")
    },
  })
}

test("persists exchange-observed unfilled orders for later fill reconciliation", async (t) => {
  const context = await createTestContext({ t })
  const persistence = await preparePersistence({ context })
  const record = createExchangeHistoryOrder({
    status: "OPEN",
    executedQuantity: "0",
    remainingQuantity: "1.0000",
    eventId: "exchange-history-order:unfilled",
    timestamp: "2026-11-20T04:00:00.000Z",
  })
  await persistence.orderRepository.upsertHistorical(record)
  await assertPendingOrderId({
    repository: persistence.orderRepository,
    order: record,
    expected: record.brokerOrderId,
  })
  await assertPersistedUnfilledOrder({
    context,
    order: record,
  })
})

test("removes a refreshed filled order from pending-order lookup", async (t) => {
  const context = await createTestContext({ t })
  const persistence = await preparePersistence({ context })
  const unfilledRecord = createExchangeHistoryOrder({
    status: "OPEN",
    executedQuantity: "0",
    remainingQuantity: "1.0000",
    eventId: "exchange-history-order:pending",
    timestamp: "2026-11-20T04:00:00.000Z",
  })
  await persistence.orderRepository.upsertHistorical(unfilledRecord)
  const filledRecord = createExchangeHistoryOrder({
    status: "FILLED",
    executedQuantity: "1.0000",
    remainingQuantity: "0",
    eventId: "exchange-history-order:now-filled",
    timestamp: "2026-11-20T04:00:01.000Z",
  })
  await persistence.orderRepository.upsertHistorical(filledRecord)
  await assertPendingOrderId({
    repository: persistence.orderRepository,
    order: filledRecord,
    expected: null,
  })
})

function createExchangeOrderLookup({ order }) {
  return {
    providerIdentity: createOrderProviderIdentity({
      order,
    }),
    environment: order.environment,
    marketId: order.market.id,
    brokerOrderId: order.brokerOrderId,
  }
}

function createAmbiguousHistoryOrder({ clientOrderId, brokerOrderId, environment }) {
  return createOrderHistoryRecord({
    order: createOrderHistoryEventData({
      clientOrderId,
      brokerOrderId,
      ownership: undefined,
    }),
    sourceEvent: {
      id: `exchange-history-order:${clientOrderId}`,
      name: "exchange.history_order_observed",
      source: "binance.exchange-history",
      timestamp: "2026-11-20T04:00:01.000Z",
    },
    environment,
    includeUnfilled: true,
  })
}

async function assertNoExchangeOrderLookup({ repository, lookup }) {
  assert.equal(await repository.findByExchangeOrderIdentity(lookup), null)
}

test("resolves exchange order identity only within its full provider scope and rejects a conflicting client ID", async (t) => {
  const context = await createTestContext({ t })
  const persistence = await preparePersistence({ context })
  const firstOrder = { ...createLegacyRecord() }
  delete firstOrder.ownership
  await persistence.orderRepository.upsertHistorical(firstOrder)
  const lookup = createExchangeOrderLookup({
    order: firstOrder,
  })
  assert.equal(
    await persistence.orderRepository.findByExchangeOrderIdentity(lookup),
    firstOrder.clientOrderId,
  )
  await assertNoExchangeOrderLookup({
    repository: persistence.orderRepository,
    lookup: {
      ...lookup,
      environment: "live",
    },
  })
  await assertNoExchangeOrderLookup({
    repository: persistence.orderRepository,
    lookup: {
      ...lookup,
      marketId: "binance:ETHUSDT",
    },
  })
  const secondOrder = createAmbiguousHistoryOrder({
    clientOrderId: "harvester-BTCUSDT-other",
    brokerOrderId: firstOrder.brokerOrderId,
    environment: firstOrder.environment,
  })
  await assert.rejects(
    persistence.orderRepository.upsertHistorical(secondOrder),
    /clientOrderId/,
    "The same exchange order ID cannot be reassigned to a different client order ID.",
  )
  assert.equal(
    await persistence.orderRepository.findByExchangeOrderIdentity(lookup),
    firstOrder.clientOrderId,
    "The existing exchange-order identity must remain unambiguous after rejecting the conflicting record.",
  )
})

test("preserves an existing verified client-order identity when a history replay omits it", async (t) => {
  const context = await createTestContext({
    t,
  })
  const persistence = await preparePersistence({
    context,
  })
  const liveFill = createAppliedFillEvent()
  await persistence.fillRepository.upsert({
    fill: liveFill,
    sourceEvent: {
      id: "live-fill-applied:duplicate",
      name: "execution.fill_applied",
      source: "binance.user-data",
      timestamp: "2026-11-20T04:00:00.000Z",
    },
    environment: "testnet",
  })
  const historicalFill = createAppliedFillEvent()
  delete historicalFill.clientOrderId
  await persistence.fillRepository.upsert({
    fill: historicalFill,
    sourceEvent: {
      id: "exchange-history-fill:duplicate",
      name: "execution.fill_history_reconciled",
      source: "binance.exchange-history",
      timestamp: "2026-11-20T04:00:01.000Z",
    },
    environment: "testnet",
    ingestionSource: "exchange_history",
  })
  await inspectSqlite({
    filename: context.filename,
    work: (database) => {
      const saved = database.prepare("SELECT * FROM fills").get()
      assert.equal(saved.client_order_id, liveFill.clientOrderId)
      assert.equal(saved.ingestion_source, "live_event")
      assert.equal(saved.last_ingestion_source, "exchange_history")
    },
  })
})



async function persistReusedClientOrderScenario({ persistence, scenario } = {}) {
  const market = createHistoryMarket({
    symbol: scenario.symbol,
    baseAssetCode: scenario.symbol.replace("USDT", ""),
  })
  const earlier = createExchangeHistoryOrder({
    status: "FILLED",
    executedQuantity: "1.0000",
    remainingQuantity: "0",
    eventId: `exchange-history-order:${scenario.symbol}:earlier`,
    timestamp: "2026-11-20T04:00:00.000Z",
    clientOrderId: scenario.clientOrderId,
    brokerOrderId: scenario.earlierBrokerOrderId,
    price: "1.0000",
    market,
  })
  const incoming = createExchangeHistoryOrder({
    status: "PARTIALLY_FILLED",
    executedQuantity: "0.5000",
    remainingQuantity: "0.5000",
    eventId: `exchange-history-order:${scenario.symbol}:incoming`,
    timestamp: "2026-11-20T04:00:01.000Z",
    clientOrderId: scenario.clientOrderId,
    brokerOrderId: scenario.incomingBrokerOrderId,
    price: "1.1000",
    market,
  })
  await persistence.orderRepository.upsertHistorical(earlier)
  await persistence.orderRepository.upsertHistorical(incoming)
  await persistence.orderRepository.upsertHistorical(incoming)
  const updatedPartialFill = createExchangeHistoryOrder({
    status: "PARTIALLY_FILLED",
    executedQuantity: "0.7500",
    remainingQuantity: "0.2500",
    eventId: `exchange-history-order:${scenario.symbol}:partial-update`,
    timestamp: "2026-11-20T04:00:02.000Z",
    clientOrderId: scenario.clientOrderId,
    brokerOrderId: scenario.incomingBrokerOrderId,
    price: "1.1000",
    market,
  })
  await persistence.orderRepository.upsertHistorical(updatedPartialFill)
  const conflictingSameOrder = createExchangeHistoryOrder({
    status: "PARTIALLY_FILLED",
    executedQuantity: "0.7500",
    remainingQuantity: "0.2500",
    eventId: `exchange-history-order:${scenario.symbol}:same-order-conflict`,
    timestamp: "2026-11-20T04:00:03.000Z",
    clientOrderId: scenario.clientOrderId,
    brokerOrderId: scenario.incomingBrokerOrderId,
    price: "1.2000",
    market,
  })
  await assert.rejects(
    persistence.orderRepository.upsertHistorical(conflictingSameOrder),
    /price/,
    "A different price for the same exchange order ID must remain an integrity failure.",
  )
}

function assertReusedClientOrderRows({ database, scenarios } = {}) {
  const rows = database.prepare("SELECT * FROM orders").all()
  assert.equal(rows.length, 4, "Both exchange orders for each symbol must persist independently.")
  for (const scenario of scenarios) {
    const earlier = rows.find((row) => row.exchange_order_id === scenario.earlierBrokerOrderId)
    const incoming = rows.find((row) => row.exchange_order_id === scenario.incomingBrokerOrderId)
    assert.ok(earlier, `The earlier ${scenario.symbol} exchange order must persist independently.`)
    assert.ok(incoming, `The incoming ${scenario.symbol} exchange order must persist independently.`)
    assert.equal(earlier.client_order_id, scenario.clientOrderId, `The earlier ${scenario.symbol} order must retain the shared client ID as correlation data.`)
    assert.equal(incoming.client_order_id, scenario.clientOrderId, `The incoming ${scenario.symbol} order must retain the shared client ID as correlation data.`)
    assert.equal(earlier.limit_price, "1.0000", `The earlier ${scenario.symbol} order must preserve its own immutable price.`)
    assert.equal(incoming.limit_price, "1.1000", `The incoming ${scenario.symbol} order must preserve its own immutable price.`)
    assert.equal(incoming.executed_quantity, "0.7500", `The incoming ${scenario.symbol} order must retain the latest cumulative executed quantity.`)
    assert.equal(incoming.remaining_quantity, "0.2500", `The incoming ${scenario.symbol} order must retain the latest remaining quantity.`)
  }
}

async function persistReusedClientIdFills({ persistence } = {}) {
  const clientOrderId = "h-BTCUSDT-reused"
  const earlierFill = createAppliedFillEvent({
    overrides: {
      fillId: "binance:BTCUSDT:trade-earlier",
      tradeId: "trade-earlier",
      brokerOrderId: "earlier-broker-order",
      clientOrderId,
    },
  })
  const incomingFill = createAppliedFillEvent({
    overrides: {
      fillId: "binance:BTCUSDT:trade-incoming",
      tradeId: "trade-incoming",
      brokerOrderId: "incoming-broker-order",
      clientOrderId,
    },
  })
  for (const [fill, timestamp] of [
    [earlierFill, "2026-11-20T04:00:00.000Z"],
    [incomingFill, "2026-11-20T04:00:01.000Z"],
  ]) {
    await persistence.fillRepository.upsert({
      fill,
      sourceEvent: {
        id: `exchange-history-fill:${fill.tradeId}`,
        name: "execution.fill_history_reconciled",
        source: "binance.exchange-history",
        timestamp,
      },
      environment: "testnet",
      ingestionSource: "exchange_history",
    })
  }
  await persistence.orderRepository.upsertHistorical(createExchangeHistoryOrder({
    status: "FILLED",
    executedQuantity: "1.0000",
    remainingQuantity: "0",
    eventId: "exchange-history-order:earlier",
    timestamp: "2026-11-20T04:00:00.000Z",
    clientOrderId,
    brokerOrderId: "earlier-broker-order",
  }))
  await persistence.orderRepository.upsertHistorical(createExchangeHistoryOrder({
    status: "PARTIALLY_FILLED",
    executedQuantity: "0.5000",
    remainingQuantity: "0.5000",
    eventId: "exchange-history-order:incoming",
    timestamp: "2026-11-20T04:00:01.000Z",
    clientOrderId,
    brokerOrderId: "incoming-broker-order",
  }))
}

function assertReusedClientIdFillLinks(database) {
  const fills = database.prepare("SELECT * FROM fills ORDER BY exchange_order_id").all()
  assert.equal(fills.length, 2, "Both executions with the reused client ID must remain separately persisted.")
  const earlierOrder = database.prepare(
    "SELECT id FROM orders WHERE exchange_order_id = ?",
  ).get("earlier-broker-order")
  const incomingOrder = database.prepare(
    "SELECT id FROM orders WHERE exchange_order_id = ?",
  ).get("incoming-broker-order")
  assert.equal(fills[0].order_id, earlierOrder.id, "The earlier fill must link to the earlier exchange order.")
  assert.equal(fills[1].order_id, incomingOrder.id, "The incoming fill must link to the incoming exchange order.")
  assert.notEqual(fills[0].order_id, fills[1].order_id, "Reusing a client ID must never cause fills from distinct exchange orders to share one parent.")
}

function createV5MigrationFillRow({ legacyRecord } = {}) {
  return {
    id: "legacy-fill-v5-migration",
    canonical_fill_id: "binance:BTCUSDT:trade-v5-migration",
    provider_type: legacyRecord.providerType,
    provider_instance_id: legacyRecord.providerInstanceId,
    account_id: legacyRecord.accountId,
    environment: legacyRecord.environment,
    market_id: legacyRecord.market.id,
    symbol: legacyRecord.symbol,
    exchange_trade_id: "trade-v5-migration",
    exchange_order_id: legacyRecord.brokerOrderId,
    client_order_id: legacyRecord.clientOrderId,
    order_id: legacyRecord.id,
    strategy_id: null,
    position_id: null,
    cycle_id: null,
    side: "BUY",
    execution_price: "65000.0000",
    executed_base_quantity: "0.0100",
    executed_quote_quantity: "650.0000",
    liquidity_role: "TAKER",
    commission_status: "known",
    exchange_executed_at: "2026-11-19T12:00:00.000Z",
    local_observed_at: "2026-11-19T12:00:00.000Z",
    last_observed_at: "2026-11-19T12:00:00.000Z",
    source_kind: "live_fill_applied",
    source_event_id: "legacy-fill-event-v5-migration",
    last_source_event_id: "legacy-fill-event-v5-migration",
    source_event_name: "execution.fill_applied",
    source_event_source: "binance.user-data",
    source_event_timestamp: "2026-11-19T12:00:00.000Z",
    ingestion_source: "live_event",
    last_ingestion_source: "live_event",
  }
}

async function seedV4RelationalHistory({
  filename,
  legacyRecord,
  fillRow,
  additionalOrderRecords = [],
} = {}) {
  const database = createSqliteDatabase({
    filename,
    timeout: 5000,
  })
  await database.connect()
  try {
    await database.migrate(HARVESTER_RELATIONAL_MIGRATIONS.slice(0, 4))
    const orderValues = [legacyRecord, ...additionalOrderRecords].map((record) => {
      const row = mapOrderHistoryRecordToRow({
        record,
        sourceKind: "live_order_event",
        sourceRecordId: record.lastSourceEventId,
        ingestionSource: "live_event",
      })
      return ORDER_COLUMNS.map((column) => row[column])
    })
    const fillColumns = Object.keys(fillRow)
    await database.transaction((transaction) => {
      const insertOrder = transaction.prepare(
        `INSERT INTO orders (${ORDER_COLUMNS.join(", ")})
         VALUES (${ORDER_COLUMNS.map(() => "?").join(", ")})`,
      )
      for (const values of orderValues) {
        insertOrder.run(...values)
      }
      transaction.prepare(
        `INSERT INTO fills (${fillColumns.join(", ")})
         VALUES (${fillColumns.map(() => "?").join(", ")})`,
      ).run(...fillColumns.map((column) => fillRow[column]))
      transaction.prepare(
        `INSERT INTO fill_commissions (
          fill_id, ordinal, amount, asset_id, asset_code,
          quote_value_amount, quote_value_asset_id, quote_value_asset_code
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(fillRow.id, 0, "0.001", "asset:BNB", "BNB", null, null, null)
    })
  } finally {
    await database.close()
  }
}

function assertMigratedV5History({ database, legacyRecord, fillRow } = {}) {
  const order = database.prepare("SELECT id FROM orders WHERE id = ?").get(legacyRecord.id)
  const fill = database.prepare("SELECT order_id FROM fills WHERE id = ?").get(fillRow.id)
  const commissionCount = database.prepare(
    "SELECT COUNT(*) AS count FROM fill_commissions WHERE fill_id = ?",
  ).get(fillRow.id).count
  assert.equal(order?.id, legacyRecord.id)
  assert.equal(fill?.order_id, legacyRecord.id)
  assert.equal(commissionCount, 1)
  assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), [])
}

function assertV4HistoryBackup({ database, legacyRecord, fillRow } = {}) {
  assert.equal(database.prepare("PRAGMA integrity_check").get().integrity_check, "ok")
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM orders").get().count, 1)
  assert.equal(
    database.prepare("SELECT order_id FROM fills WHERE id = ?").get(fillRow.id).order_id,
    legacyRecord.id,
  )
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM fill_commissions").get().count, 1)
}

async function persistPendingOrderAndFill({ persistence, clientOrderId } = {}) {
  const pendingFill = createAppliedFillEvent({
    overrides: {
      fillId: "binance:BTCUSDT:trade-pending",
      tradeId: "trade-pending",
      brokerOrderId: "exchange-order-pending-1",
      clientOrderId,
    },
  })
  await persistence.fillRepository.upsert({
    fill: pendingFill,
    sourceEvent: {
      id: "exchange-history-fill:pending",
      name: "execution.fill_history_reconciled",
      source: "binance.exchange-history",
      timestamp: "2026-11-20T04:00:00.000Z",
    },
    environment: "testnet",
    ingestionSource: "exchange_history",
  })
  await persistence.orderRepository.upsertHistorical(createExchangeHistoryOrder({
    status: "OPEN",
    executedQuantity: "0",
    remainingQuantity: "1.0000",
    eventId: "exchange-history-order:pending",
    timestamp: "2026-11-20T04:00:01.000Z",
    clientOrderId,
    brokerOrderId: null,
  }))
  await persistence.orderRepository.upsertHistorical(createExchangeHistoryOrder({
    status: "OPEN",
    executedQuantity: "0",
    remainingQuantity: "1.0000",
    eventId: "exchange-history-order:acknowledged",
    timestamp: "2026-11-20T04:00:02.000Z",
    clientOrderId,
    brokerOrderId: "exchange-order-pending-1",
  }))
  return pendingFill.tradeId
}

function assertPendingOrderPromotion({ database, clientOrderId, tradeId } = {}) {
  const orders = database.prepare(
    "SELECT id, exchange_order_id FROM orders WHERE client_order_id = ?",
  ).all(clientOrderId)
  const fill = database.prepare(
    "SELECT order_id, exchange_order_id FROM fills WHERE exchange_trade_id = ?",
  ).get(tradeId)
  assert.equal(orders.length, 1, "Pending-order promotion must retain exactly one physical order row.")
  assert.equal(orders[0].exchange_order_id, "exchange-order-pending-1", "The pending row must be promoted with the exchange-assigned order ID.")
  assert.equal(fill.order_id, orders[0].id, "A fill observed before acknowledgement must link to the promoted order row.")
  assert.equal(fill.exchange_order_id, "exchange-order-pending-1", "The fill must retain the exact exchange order identity used for promotion.")
}

test("persists reused Binance client IDs as separate ZRO/DOGE exchange orders without weakening same-order price checks", async (t) => {
  const context = await createTestContext({ t })
  const persistence = await preparePersistence({ context })
  const scenarios = [
    {
      symbol: "ZROUSDT",
      clientOrderId: "h-ZROUSDT-1",
      earlierBrokerOrderId: "zro-prior-order",
      incomingBrokerOrderId: "661748",
    },
    {
      symbol: "DOGEUSDT",
      clientOrderId: "h-DOGEUSDT-1",
      earlierBrokerOrderId: "doge-prior-order",
      incomingBrokerOrderId: "1193792",
    },
  ]
  for (const scenario of scenarios) {
    await persistReusedClientOrderScenario({
      persistence,
      scenario,
    })
  }
  await inspectSqlite({
    filename: context.filename,
    work: (database) => assertReusedClientOrderRows({
      database,
      scenarios,
    }),
  })
})

test("links fills to the correct exchange order when Binance reuses a clientOrderId", async (t) => {
  const context = await createTestContext({ t })
  const persistence = await preparePersistence({ context })
  await persistReusedClientIdFills({ persistence })
  await inspectSqlite({
    filename: context.filename,
    work: assertReusedClientIdFillLinks,
  })
})

test("backs up and rebuilds existing order/fill tables without breaking historical foreign keys", async (t) => {
  const context = await createTestContext({ t })
  const legacyRecord = createLegacyRecord()
  const fillRow = createV5MigrationFillRow({ legacyRecord })
  await seedV4RelationalHistory({
    filename: context.filename,
    legacyRecord,
    fillRow,
  })
  const persistence = await preparePersistence({ context })
  assert.ok(persistence.orderIdentityMigrationBackupFilename?.includes(".pre-relational-v5."))
  await inspectSqlite({
    filename: context.filename,
    work: (database) => assertMigratedV5History({
      database,
      legacyRecord,
      fillRow,
    }),
  })
  await inspectSqlite({
    filename: persistence.orderIdentityMigrationBackupFilename,
    work: (database) => assertV4HistoryBackup({
      database,
      legacyRecord,
      fillRow,
    }),
  })
})

test("rejects v5 migration when an existing fill points to a different exchange order", async (t) => {
  const context = await createTestContext({ t })
  const legacyRecord = createLegacyRecord()
  const fillRow = createV5MigrationFillRow({ legacyRecord })
  fillRow.exchange_order_id = "different-exchange-order"
  await seedV4RelationalHistory({
    filename: context.filename,
    legacyRecord,
    fillRow,
  })
  const database = createSqliteDatabase({ filename: context.filename })
  await database.connect()
  try {
    await assert.rejects(
      database.migrate(HARVESTER_RELATIONAL_MIGRATIONS),
      (error) => error.context?.field === "orderIdentityMigrationFillLink",
      "A valid foreign key must not hide a fill linked to the wrong exchange order.",
    )
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM orders").get().count, 1, "A rejected v5 migration must leave the original v4 order rows intact.")
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM fills").get().count, 1, "A rejected v5 migration must leave the original v4 fill rows intact.")
    assert.equal(database.prepare("SELECT order_id FROM fills WHERE id = ?").get(fillRow.id).order_id, legacyRecord.id, "A failed migration must preserve the original fill-to-order foreign-key value.")
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 5").get().count,
      0,
      "A rejected identity migration must leave the database at v4.",
    )
    assert.equal(database.prepare("PRAGMA integrity_check").get().integrity_check, "ok", "The v4 database must remain structurally valid after the failed migration.")
  } finally {
    await database.close()
  }
})

test("scopes provisional client identities by market", async (t) => {
  const context = await createTestContext({ t })
  const persistence = await preparePersistence({ context })
  const sharedClientOrderId = "h-reused-across-markets"
  for (const [symbol, baseAssetCode] of [["BTCUSDT", "BTC"], ["ETHUSDT", "ETH"]]) {
    await persistence.orderRepository.upsertHistorical(createExchangeHistoryOrder({
      status: "OPEN",
      executedQuantity: "0",
      remainingQuantity: "1.0000",
      eventId: `exchange-history-order:${symbol}:pending`,
      timestamp: "2026-11-20T04:00:00.000Z",
      clientOrderId: sharedClientOrderId,
      brokerOrderId: null,
      market: createHistoryMarket({
        symbol,
        baseAssetCode,
      }),
    }))
  }
  await inspectSqlite({
    filename: context.filename,
    work: (database) => {
      const rows = database.prepare(
        "SELECT market_id, client_order_id FROM orders WHERE client_order_id = ? ORDER BY market_id",
      ).all(sharedClientOrderId)
      assert.equal(rows.length, 2, "A provisional client ID on different markets must remain two market-scoped pending orders.")
      assert.deepEqual(rows.map(({ market_id }) => market_id), ["binance:BTCUSDT", "binance:ETHUSDT"], "The shared pending client ID must remain isolated into its two distinct market scopes.")
    },
  })
})

function assertDuplicateV4HistoryRemains(database) {
  const versions = database.prepare(
    "SELECT version FROM schema_migrations ORDER BY version",
  ).all().map(({ version }) => version)
  const orders = database.prepare(
    "SELECT exchange_order_id FROM orders ORDER BY id",
  ).all()
  assert.deepEqual(versions, [1, 2, 3, 4], "A duplicate exchange identity must leave the schema migration history at v4.")
  assert.equal(orders.length, 2, "Both conflicting v4 order rows must remain present after migration rollback.")
  assert.equal(orders[0].exchange_order_id, orders[1].exchange_order_id, "The v4 duplicate identity evidence must remain unchanged for operator recovery.")
  assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), [], "The original v4 database must retain valid foreign-key relationships after migration rollback.")
}

function assertDuplicateV4HistoryBackup(database) {
  assert.equal(database.prepare("PRAGMA integrity_check").get().integrity_check, "ok", "The retained pre-v5 backup must pass SQLite integrity validation.")
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM orders").get().count, 2, "The pre-v5 backup must preserve both conflicting order rows without repair.")
  assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), [], "The retained pre-v5 backup must preserve all existing foreign-key relationships.")
}

test("fails v5 migration closed and retains backup when exchange identity is duplicated", async (t) => {
  const context = await createTestContext({ t })
  const legacyRecord = createLegacyRecord()
  const duplicateRecord = createLegacyRecord({
    clientOrderId: "legacy-duplicate-client",
  })
  const fillRow = createV5MigrationFillRow({ legacyRecord })
  await seedV4RelationalHistory({
    filename: context.filename,
    legacyRecord,
    fillRow,
    additionalOrderRecords: [duplicateRecord],
  })
  const persistence = await preparePersistence({ context })
  assert.equal(persistence.relationalDatabase, null, "Relational persistence must remain unavailable when the v5 migration rejects duplicate exchange identities.")
  assert.ok(persistence.relationalError, "The failed v5 migration must remain observable as a relational preparation error.")
  assert.ok(persistence.orderIdentityMigrationBackupFilename?.includes(".pre-relational-v5."), "The verified pre-v5 backup path must be exposed when migration fails.")
  await inspectSqlite({
    filename: context.filename,
    work: assertDuplicateV4HistoryRemains,
  })
  await inspectSqlite({
    filename: persistence.orderIdentityMigrationBackupFilename,
    work: assertDuplicateV4HistoryBackup,
  })
})

test("updates a pending order when a later snapshot omits its known creation timestamp", async (t) => {
  const context = await createTestContext({ t })
  const persistence = await preparePersistence({ context })
  const clientOrderId = "h-BTCUSDT-optional-created-at"
  const initialRecord = createExchangeHistoryOrder({
    status: "OPEN",
    executedQuantity: "0",
    remainingQuantity: "1.0000",
    eventId: "exchange-history-order:optional-created-at-pending",
    clientOrderId,
    brokerOrderId: null,
    createdAt: 100,
  })
  await persistence.orderRepository.upsertHistorical(initialRecord)
  const updatedRecord = createExchangeHistoryOrder({
    status: "PARTIALLY_FILLED",
    executedQuantity: "0.2500",
    remainingQuantity: "0.7500",
    eventId: "exchange-history-order:optional-created-at-update",
    clientOrderId,
    brokerOrderId: null,
    createdAt: null,
  })
  await persistence.orderRepository.upsertHistorical(updatedRecord)
  await inspectSqlite({
    filename: context.filename,
    work: (database) => {
      const rows = database.prepare(
        "SELECT id, exchange_order_id, status, executed_quantity, remaining_quantity, exchange_created_at FROM orders WHERE client_order_id = ?",
      ).all(clientOrderId)
      assert.equal(rows.length, 1, "An update without optional creation time must reconcile into the existing pending order.")
      assert.equal(rows[0].id, initialRecord.id, "Omitting creation time must not replace the stable provisional order identity.")
      assert.equal(rows[0].exchange_order_id, null, "A still-pending order must not acquire an exchange order ID prematurely.")
      assert.equal(rows[0].status, "PARTIALLY_FILLED", "The pending order must accept the newer lifecycle status.")
      assert.equal(rows[0].executed_quantity, "0.2500", "The pending order must retain the newer cumulative executed quantity.")
      assert.equal(rows[0].remaining_quantity, "0.7500", "The pending order must retain the newer remaining quantity.")
      assert.equal(rows[0].exchange_created_at, new Date(100).toISOString(), "An omitted creation timestamp must preserve the previously verified value.")
    },
  })
})

test("promotes a pending order and links its earlier exchange-identified fill", async (t) => {
  const context = await createTestContext({ t })
  const persistence = await preparePersistence({ context })
  const clientOrderId = "h-BTCUSDT-pending"
  const tradeId = await persistPendingOrderAndFill({
    persistence,
    clientOrderId,
  })
  await inspectSqlite({
    filename: context.filename,
    work: (database) => assertPendingOrderPromotion({
      database,
      clientOrderId,
      tradeId,
    }),
  })
})

test("reports the original relational migration failure while retaining legacy persistence", async (t) => {
  const context = await createTestContext({ t })
  const firstLegacyRecord = createLegacyRecord({
    clientOrderId: "legacy-order-first",
  })
  const secondLegacyRecord = createLegacyRecord({
    clientOrderId: "legacy-order-second",
  })
  await seedLegacyRecord({
    filename: context.filename,
    record: firstLegacyRecord,
  })
  await seedLegacyRecord({
    filename: context.filename,
    record: secondLegacyRecord,
  })

  const logEntries = []
  const persistence = await prepareOrderHistoryPersistence({
    tradingMode: "testnet",
    env: {
      HARVESTER_DATABASE_DIRECTORY: context.directory,
      HARVESTER_LOCAL_TRADING_HISTORY_ENABLED: "true",
    },
    eventBus: context.eventBus,
    logger: {
      error: (entry) => logEntries.push(entry),
    },
  })
  context.setPersistence(persistence)

  assert.ok(persistence, "A relational migration failure must preserve the existing legacy order-history persistence.")
  assert.equal(persistence.relationalDatabase, null, "A failed relational migration must not expose a partially migrated database.")
  assert.ok(persistence.relationalError instanceof Error, "The degraded persistence result must retain the original migration error.")
  assert.equal(logEntries.length, 1, "The relational fallback decision must emit one actionable failure record.")
  assert.equal(logEntries[0].error, persistence.relationalError, "The structured log must preserve the original migration error object and cause chain.")
  assert.equal(logEntries[0].errorMessage, persistence.relationalError.message, "The log must expose the concrete migration failure message.")
  assert.equal(logEntries[0].errorCode, persistence.relationalError.code, "The log must preserve the stable migration error code.")
})


test("reopens an already migrated v6 database without treating its applied migrations as unknown", async (t) => {
  const context = await createTestContext({ t })
  const firstPersistence = await preparePersistence({ context })
  assert.equal(firstPersistence.relationalState, "connected", "The first startup must complete all relational migrations.")

  await closeHarvesterPersistence(firstPersistence)
  context.setPersistence(null)

  const reopenedPersistence = await preparePersistence({ context })
  assert.equal(reopenedPersistence.relationalState, "connected", "A later startup must accept the already applied v6 reconciliation migration.")
  assert.ok(reopenedPersistence.relationalDatabase, "The existing relational database must remain available after a clean reopen.")
  assert.equal(reopenedPersistence.relationalDatabase.state, "connected", "The relational provider must be connected after migration validation.")
})

test("reopens an already migrated v5 database without treating its applied migration as unknown", async (t) => {
  const context = await createTestContext({ t })
  const firstPersistence = await preparePersistence({ context })
  assert.equal(firstPersistence.relationalState, "connected", "The first startup must complete all relational migrations.")

  await closeHarvesterPersistence(firstPersistence)
  context.setPersistence(null)

  const reopenedPersistence = await preparePersistence({ context })
  assert.equal(reopenedPersistence.relationalState, "connected", "A later startup must accept the already applied v5 migration.")
  assert.ok(reopenedPersistence.relationalDatabase, "The existing relational database must remain available after a clean reopen.")
  assert.equal(reopenedPersistence.relationalDatabase.state, "connected", "The relational provider must be connected after migration validation.")
})
